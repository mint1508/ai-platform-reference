import { HttpException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { AppConfig } from '../config';
import { AiClient } from './ai-client';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const INTERNAL_SECRET = 'internal-test-secret';
const ctx = { userId: 'u-1', workspaceId: 'w-1' };

async function startServer(handler: Handler): Promise<{ server: Server; url: string }> {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function client(url: string, timeoutMs = 2000): AiClient {
  const c = new AiClient({
    aiServiceUrl: url,
    aiTimeoutMs: timeoutMs,
    internalJwtSecret: INTERNAL_SECRET,
  } as AppConfig);
  c.retryDelaysMs = [5, 5];
  return c;
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function statusOf(p: Promise<unknown>): Promise<[number, string]> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) return [e.getStatus(), e.message];
    throw e;
  }
  throw new Error('expected an HttpException');
}

describe('AiClient', () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  it('sends a short-lived token scoped to the user and workspace', async () => {
    let auth = '';
    let url: string;
    ({ server, url } = await startServer((req, res) => {
      auth = req.headers.authorization ?? '';
      json(res, 200, { answer: 'a', sources: [], mode: 'offline' });
    }));

    await expect(client(url).answer(ctx, 'q')).resolves.toMatchObject({ answer: 'a' });

    const claims = new JwtService({ secret: INTERNAL_SECRET }).verify(auth.replace('Bearer ', ''), {
      audience: 'ai-service',
      issuer: 'platform-api',
    });
    expect(claims).toMatchObject({ sub: 'u-1', wid: 'w-1' });
    expect(claims.exp - claims.iat).toBe(60);
  });

  it('passes its remaining budget down, minus a margin', async () => {
    let budget = 0;
    let url: string;
    ({ server, url } = await startServer((req, res) => {
      budget = Number(req.headers['x-timeout-ms']);
      json(res, 200, { answer: 'a', sources: [], mode: 'offline' });
    }));

    await client(url, 5000).answer(ctx, 'q');
    expect(budget).toBeGreaterThan(3500);
    expect(budget).toBeLessThanOrEqual(4000);
  });

  it('maps provider outage (503) to 503 without retrying', async () => {
    let calls = 0;
    let url: string;
    ({ server, url } = await startServer((_req, res) => {
      calls++;
      json(res, 503, {
        error: 'provider_unavailable',
        detail: 'The model provider is unavailable.',
      });
    }));

    expect(await statusOf(client(url).answer(ctx, 'q'))).toEqual([
      503,
      'The model provider is unavailable.',
    ]);
    expect(calls).toBe(1);
  });

  it('maps provider rejection (502) to 502', async () => {
    let url: string;
    ({ server, url } = await startServer((_req, res) => json(res, 502, { detail: 'rejected' })));
    expect((await statusOf(client(url).answer(ctx, 'q')))[0]).toBe(502);
  });

  it('treats a 401 from the AI service as our own misconfiguration (500)', async () => {
    let url: string;
    ({ server, url } = await startServer((_req, res) => json(res, 401, { detail: 'invalid' })));
    expect((await statusOf(client(url).answer(ctx, 'q')))[0]).toBe(500);
  });

  it('times out slow responses with 504', async () => {
    let url: string;
    ({ server, url } = await startServer(() => undefined));
    const [status] = await statusOf(client(url, 100).answer(ctx, 'q'));
    server!.closeAllConnections();
    expect(status).toBe(504);
  });

  it('retries refused connections, then reports 503', async () => {
    let url: string;
    ({ server, url } = await startServer(() => undefined));
    await new Promise((r) => server!.close(r));
    server = undefined;

    expect(await statusOf(client(url).answer(ctx, 'q'))).toEqual([
      503,
      'The AI service is unreachable. Try again shortly.',
    ]);
  });

  it('reports a host that does not resolve as 503, not a raw error', async () => {
    expect((await statusOf(client('http://ai.invalid:8000').answer(ctx, 'q')))[0]).toBe(503);
  });

  it('does not retry a connection reset after the request was sent', async () => {
    let calls = 0;
    let url: string;
    ({ server, url } = await startServer((req) => {
      calls++;
      req.socket.destroy();
    }));

    expect((await statusOf(client(url).answer(ctx, 'q')))[0]).toBe(503);
    expect(calls).toBe(1);
  });

  it('recovers when the service comes back during retries', async () => {
    let url: string;
    ({ server, url } = await startServer(() => undefined));
    const port = (server!.address() as AddressInfo).port;
    await new Promise((r) => server!.close(r));

    const c = client(url);
    c.retryDelaysMs = [150, 150];
    const pending = c.indexDocument(ctx, 'd-1', 'Title', 'Body');
    server = createServer((_req, res) => json(res, 200, { chunks: 2 }));
    server.listen(port, '127.0.0.1');

    await expect(pending).resolves.toEqual({ chunks: 2 });
  });
});
