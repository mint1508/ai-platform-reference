import {
  BadGatewayException,
  GatewayTimeoutException,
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

// Connection-level failures where the request never reached the service; safe to retry.
const RETRYABLE_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN', 'UND_ERR_SOCKET']);

class Unreachable extends Error {}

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
    return this.call<{ chunks: number }>(ctx, 'PUT', `/v1/documents/${id}`, { title, content });
  }

  deleteDocument(ctx: CallerContext, id: string) {
    return this.call<void>(ctx, 'DELETE', `/v1/documents/${id}`);
  }

  answer(ctx: CallerContext, question: string) {
    return this.call<AiAnswer>(ctx, 'POST', '/v1/answers', { question });
  }

  private async call<T>(ctx: CallerContext, method: string, path: string, body?: unknown) {
    // Short-lived and scoped to this user + workspace: the AI service takes the workspace
    // from these claims, never from the request body.
    const token = this.signer.sign({ sub: ctx.userId, wid: ctx.workspaceId });
    const init = (): RequestInit => ({
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.config.aiTimeoutMs),
    });

    let res: Response;
    try {
      res = await this.fetchWithRetry(`${this.config.aiServiceUrl}${path}`, init);
    } catch (e) {
      if (e instanceof Unreachable) {
        throw new ServiceUnavailableException('The AI service is unreachable. Try again shortly.');
      }
      if (e instanceof DOMException && e.name === 'TimeoutError') {
        throw new GatewayTimeoutException('The AI service did not respond in time.');
      }
      throw e;
    }
    return this.handle<T>(res, method, path);
  }

  /**
   * Retries only when the connection itself failed (service restarting, DNS blip). Timeouts
   * and 5xx responses are not retried here: the AI service already retries and falls back
   * between model providers, and retrying on top of that multiplies load during an outage.
   */
  private async fetchWithRetry(url: string, init: () => RequestInit): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fetch(url, init());
      } catch (e) {
        const code = (e as { cause?: { code?: string } }).cause?.code;
        if (!code || !RETRYABLE_CODES.has(code)) throw e;
        if (attempt >= this.retryDelaysMs.length) throw new Unreachable(code);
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
