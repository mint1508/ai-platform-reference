import {
  BadGatewayException,
  GatewayTimeoutException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { APP_CONFIG, AppConfig } from '../config';

export interface CallerContext {
  userId: string;
  workspaceId: string;
}

export interface AiSource {
  /** The [n] the answer cites this source by. */
  citation: number;
  document_id: string;
  title: string;
  snippet: string;
  score: number;
}

export interface AiAnswer {
  answer: string;
  sources: AiSource[];
  mode: 'llm' | 'offline';
}

// Failures before the request was sent (DNS, refused or timed-out connect), so a retry can't
// run anything twice. Resets and closed sockets can happen after the service got the request;
// those are reported as unreachable without a retry.
const NOT_SENT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
]);

// Taken off the budget passed to the AI service, so its own error response arrives before the
// API's timeout fires.
const DEADLINE_MARGIN_MS = 1000;

@Injectable()
export class AiClient {
  private readonly log = new Logger(AiClient.name);
  private readonly signer: JwtService;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.signer = new JwtService({
      secret: config.internalJwtSecret,
      signOptions: {
        algorithm: 'HS256',
        audience: 'ai-service',
        issuer: 'platform-api',
        expiresIn: 60,
      },
    });
  }

  retryDelaysMs = [200, 600];

  indexDocument(ctx: CallerContext, id: string, title: string, content: string) {
    return this.call<{ chunks: number; embedder: string }>(ctx, 'PUT', `/v1/documents/${id}`, {
      title,
      content,
    });
  }

  deleteDocument(ctx: CallerContext, id: string) {
    return this.call<void>(ctx, 'DELETE', `/v1/documents/${id}`);
  }

  answer(ctx: CallerContext, question: string) {
    return this.call<AiAnswer>(ctx, 'POST', '/v1/answers', { question });
  }

  health(ctx: CallerContext) {
    return this.call<{ mode: string; embedder: string }>(ctx, 'GET', '/healthz');
  }

  private async call<T>(ctx: CallerContext, method: string, path: string, body?: unknown) {
    // Short-lived and scoped to this user + workspace: the AI service takes the workspace from
    // these claims, never from the request body.
    const token = this.signer.sign({ sub: ctx.userId, wid: ctx.workspaceId });
    // One budget for the whole call, connect retries included. The AI service gets what is
    // left of it and stops its own retries and provider fallback in time.
    const deadline = Date.now() + this.config.aiTimeoutMs;
    const signal = AbortSignal.timeout(this.config.aiTimeoutMs);
    const init = (): RequestInit => ({
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-timeout-ms': String(Math.max(1, deadline - Date.now() - DEADLINE_MARGIN_MS)),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });

    try {
      const res = await this.fetchWithRetry(`${this.config.aiServiceUrl}${path}`, init);
      return await this.handle<T>(res, method, path);
    } catch (e) {
      if (e instanceof HttpException) throw e;
      if (e instanceof DOMException && e.name === 'TimeoutError') {
        throw new GatewayTimeoutException('The AI service did not respond in time.');
      }
      const cause = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message;
      this.log.error(`AI service ${method} ${path} failed: ${cause}`);
      throw new ServiceUnavailableException('The AI service is unreachable. Try again shortly.');
    }
  }

  /**
   * Retries only failures where the request was never sent (service restarting, DNS blip).
   * Timeouts and 5xx responses are not retried here: the AI service already retries and falls
   * back between model providers, and retrying on top of that multiplies load during an outage.
   */
  private async fetchWithRetry(url: string, init: () => RequestInit): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fetch(url, init());
      } catch (e) {
        const code = (e as { cause?: { code?: string } }).cause?.code;
        if (!code || !NOT_SENT_CODES.has(code) || attempt >= this.retryDelaysMs.length) throw e;
        this.log.warn(`AI service ${code}, retry ${attempt + 1}`);
        await new Promise((r) => setTimeout(r, this.retryDelaysMs[attempt]));
      }
    }
  }

  private async handle<T>(res: Response, method: string, path: string): Promise<T> {
    if (res.ok) {
      return (res.status === 204 ? undefined : await res.json()) as T;
    }
    const payload = (await res.json().catch(() => ({}))) as { detail?: unknown };
    const detail = typeof payload.detail === 'string' ? payload.detail : undefined;
    this.log.error(`AI service ${method} ${path} -> ${res.status} ${JSON.stringify(payload)}`);

    switch (res.status) {
      case 503:
        throw new ServiceUnavailableException(detail ?? 'The AI model is temporarily unavailable.');
      case 502:
        throw new BadGatewayException(detail ?? 'The AI model rejected the request.');
      case 401:
      case 403:
        // Our own service-to-service auth is broken; not something the user can fix.
        throw new InternalServerErrorException();
      default:
        throw new BadGatewayException('Unexpected response from the AI service.');
    }
  }
}
