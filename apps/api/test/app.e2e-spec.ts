/**
 * Full HTTP tests against a real Postgres (TEST_DATABASE_URL) and a fake AI service.
 * The schema in that database is dropped and recreated: point it at a throwaway database.
 */
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { randomBytes, scryptSync } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { hashPassword } from '../src/auth/password';
import { loadConfig } from '../src/config';
import { Membership, User, Workspace } from '../src/entities';
import { configureApp } from '../src/main';
import { DEMO_EMAIL, SeedService } from '../src/seed';

const DATABASE_URL = process.env.TEST_DATABASE_URL;
const INTERNAL_SECRET = 'e2e-internal-secret';

/** Minimal stand-in for services/ai: verifies the internal token, keeps docs per workspace. */
class FakeAiService {
  server!: Server;
  url = '';
  mode: 'ok' | 'provider_down' = 'ok';
  embedder = 'hash:1536';
  puts = 0;
  /** Behaviour of the next PUTs, in order; later PUTs answer at once. */
  nextPuts: { delayMs?: number; fail?: boolean }[] = [];
  docs = new Map<string, Map<string, string>>();
  private verifier = new JwtService({ secret: INTERNAL_SECRET });

  async start() {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, body?: unknown) =>
      res
        .writeHead(status, { 'content-type': 'application/json' })
        .end(body && JSON.stringify(body));
    let wid: string;
    try {
      ({ wid } = this.verifier.verify((req.headers.authorization ?? '').slice(7), {
        audience: 'ai-service',
      }));
    } catch {
      return send(401, { detail: 'invalid internal token' });
    }
    if (req.url === '/healthz') return send(200, { status: 'ok', embedder: this.embedder });
    const down = () =>
      send(503, { error: 'provider_unavailable', detail: 'The model provider is unavailable.' });
    if (this.mode === 'provider_down') return down();
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const ws = this.docs.get(wid) ?? new Map<string, string>();
    this.docs.set(wid, ws);
    const docId = req.url!.split('/').pop()!;

    if (req.method === 'PUT') {
      this.puts++;
      const { delayMs = 0, fail = false } = this.nextPuts.shift() ?? {};
      await new Promise((r) => setTimeout(r, delayMs));
      if (fail) return down();
      ws.set(docId, body.title);
      return send(200, { document_id: docId, chunks: 1, embedder: this.embedder });
    }
    if (req.method === 'DELETE') {
      ws.delete(docId);
      return send(204);
    }
    const sources = [...ws].map(([id, title], i) => ({
      citation: i + 1,
      document_id: id,
      title,
      snippet: '',
      score: 0.9,
    }));
    return send(200, { answer: `answer for: ${body.question}`, sources, mode: 'offline' });
  }
}

const suite = DATABASE_URL ? describe : describe.skip;

suite('API (e2e)', () => {
  let app: NestExpressApplication;
  let ai: FakeAiService;
  let db: DataSource;
  let token: string;
  let workspaceId: string;

  beforeAll(async () => {
    ai = new FakeAiService();
    await ai.start();

    const reset = new DataSource({ type: 'postgres', url: DATABASE_URL });
    await reset.initialize();
    await reset.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await reset.destroy();

    const config = loadConfig({
      DATABASE_URL,
      JWT_SECRET: 'e2e-user-secret',
      INTERNAL_JWT_SECRET: INTERNAL_SECRET,
      AI_SERVICE_URL: ai.url,
      SEED_DEMO_PASSWORD: 'demo1234',
    });
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(config)],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureApp(app);
    // Listening up front so concurrent supertest requests share one server.
    await app.listen(0, '127.0.0.1');
    db = app.get(DataSource);
    await app.get(SeedService).run();

    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: DEMO_EMAIL, password: 'demo1234' })
      .expect(200);
    token = login.body.accessToken;
    const ws = await request(app.getHttpServer())
      .get('/workspaces')
      .auth(token, { type: 'bearer' })
      .expect(200);
    workspaceId = ws.body[0].id;
  });

  afterAll(async () => {
    await app?.close();
    ai?.server.close();
  });

  const http = () => request(app.getHttpServer());
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const listDocs = async () =>
    (await http().get(`/workspaces/${workspaceId}/documents`).auth(token, { type: 'bearer' }))
      .body as { id: string; title: string; status: string; embedder: string }[];
  const addDoc = async (title: string, content = 'Some content.') =>
    (
      await http()
        .post(`/workspaces/${workspaceId}/documents`)
        .auth(token, { type: 'bearer' })
        .send({ title, content })
        .expect(201)
    ).body as { id: string };
  const reindex = (id: string) =>
    http()
      .post(`/workspaces/${workspaceId}/documents/${id}/reindex`)
      .auth(token, { type: 'bearer' });

  it('rejects bad credentials and missing tokens', async () => {
    await http().post('/auth/login').send({ email: DEMO_EMAIL, password: 'nope' }).expect(401);
    await http()
      .post('/auth/login')
      .send({ email: 'nobody@example.com', password: 'x' })
      .expect(401);
    await http().get('/workspaces').expect(401);
    await http().get('/workspaces').auth('not-a-jwt', { type: 'bearer' }).expect(401);
  });

  it('seeds and indexes the demo documents, scoped to the workspace', async () => {
    const res = await http()
      .get(`/workspaces/${workspaceId}/documents`)
      .auth(token, { type: 'bearer' })
      .expect(200);
    expect(res.body.length).toBe(5);
    expect(res.body.every((d: { status: string }) => d.status === 'indexed')).toBe(true);
    expect(res.body[0]).not.toHaveProperty('content');
    expect(ai.docs.get(workspaceId)?.size).toBe(5);
  });

  it('seed is idempotent', async () => {
    const puts = ai.puts;
    await app.get(SeedService).run();
    expect(await listDocs()).toHaveLength(5);
    expect(ai.puts).toBe(puts);
  });

  it('seed re-indexes documents embedded by a different embedder', async () => {
    ai.embedder = 'openai:text-embedding-3-small';
    await app.get(SeedService).run();
    const docs = await listDocs();
    expect(docs.every((d) => d.embedder === 'openai:text-embedding-3-small')).toBe(true);
    ai.embedder = 'hash:1536';
  });

  it('creates, answers over, and deletes a document', async () => {
    const created = await http()
      .post(`/workspaces/${workspaceId}/documents`)
      .auth(token, { type: 'bearer' })
      .send({ title: 'Parking', content: 'Visitor parking is on level -2.' })
      .expect(201);
    expect(created.body).toMatchObject({ title: 'Parking', status: 'indexed', chunkCount: 1 });

    const answer = await http()
      .post(`/workspaces/${workspaceId}/assistant/ask`)
      .auth(token, { type: 'bearer' })
      .send({ question: 'Where do visitors park?' })
      .expect(200);
    expect(answer.body.answer).toBe('answer for: Where do visitors park?');
    expect(answer.body.sources.map((s: { title: string }) => s.title)).toContain('Parking');

    await http()
      .delete(`/workspaces/${workspaceId}/documents/${created.body.id}`)
      .auth(token, { type: 'bearer' })
      .expect(204);
    expect(ai.docs.get(workspaceId)?.has(created.body.id)).toBe(false);
  });

  it('accepts a document at the 200k character limit and rejects one over it', async () => {
    const content = 'é'.repeat(200_000);
    const ok = await addDoc('Long', content);
    await http()
      .post(`/workspaces/${workspaceId}/documents`)
      .auth(token, { type: 'bearer' })
      .send({ title: 'Too long', content: content + 'x' })
      .expect(400);
    await http()
      .delete(`/workspaces/${workspaceId}/documents/${ok.id}`)
      .auth(token, { type: 'bearer' })
      .expect(204);
  });

  it('deleting a document while it is re-indexed leaves neither the row nor chunks', async () => {
    const doc = await addDoc('Race');
    ai.nextPuts.push({ delayMs: 300 });
    const pending = reindex(doc.id).then((r) => r);
    await sleep(100);

    await http()
      .delete(`/workspaces/${workspaceId}/documents/${doc.id}`)
      .auth(token, { type: 'bearer' })
      .expect(204);
    expect((await pending).status).toBe(404);
    expect((await listDocs()).some((d) => d.id === doc.id)).toBe(false);
    expect(ai.docs.get(workspaceId)?.has(doc.id)).toBe(false);
  });

  it('a slow indexing failure does not overwrite a newer success', async () => {
    const doc = await addDoc('Flaky');
    ai.nextPuts.push({ delayMs: 300, fail: true });
    const slow = reindex(doc.id).then((r) => r);
    await sleep(100);

    await reindex(doc.id).expect(200);
    expect((await slow).status).toBe(503);
    expect((await listDocs()).find((d) => d.id === doc.id)?.status).toBe('indexed');
  });

  it('upgrades a password hash stored with an older cost on login', async () => {
    const salt = randomBytes(16);
    const key = scryptSync('old-pass', salt, 32);
    const user = await db.getRepository(User).save({
      email: 'legacy@example.com',
      displayName: 'Legacy',
      passwordHash: ['scrypt', salt.toString('base64'), key.toString('base64')].join('$'),
    });

    await http()
      .post('/auth/login')
      .send({ email: 'legacy@example.com', password: 'old-pass' })
      .expect(200);
    const { passwordHash } = await db.getRepository(User).findOneByOrFail({ id: user.id });
    expect(passwordHash).toMatch(/^scrypt\$131072\$8\$1\$/);
  });

  it('validates input', async () => {
    await http()
      .post(`/workspaces/${workspaceId}/assistant/ask`)
      .auth(token, { type: 'bearer' })
      .send({ question: '' })
      .expect(400);
    await http()
      .post(`/workspaces/${workspaceId}/documents`)
      .auth(token, { type: 'bearer' })
      .send({ title: 'x', content: 'y', workspaceId: 'someone-else' })
      .expect(400);
  });

  it('hides workspaces the user is not a member of', async () => {
    const other = await db.getRepository(User).save({
      email: 'other@example.com',
      displayName: 'Other',
      passwordHash: await hashPassword('other-pass'),
    });
    const otherWs = await db.getRepository(Workspace).save({ name: 'Other team' });
    await db.getRepository(Membership).save({ userId: other.id, workspaceId: otherWs.id });

    await http()
      .get(`/workspaces/${otherWs.id}/documents`)
      .auth(token, { type: 'bearer' })
      .expect(404);
    await http()
      .get(`/workspaces/not-a-uuid/documents`)
      .auth(token, { type: 'bearer' })
      .expect(404);
    await http()
      .post(`/workspaces/${otherWs.id}/assistant/ask`)
      .auth(token, { type: 'bearer' })
      .send({ question: 'anything' })
      .expect(404);
  });

  it('keeps a failed document and surfaces the AI outage as 503', async () => {
    ai.mode = 'provider_down';
    const res = await http()
      .post(`/workspaces/${workspaceId}/documents`)
      .auth(token, { type: 'bearer' })
      .send({ title: 'Outage doc', content: 'Written while the model was down.' })
      .expect(503);
    expect(res.body.message).toBe('The model provider is unavailable.');

    const list = await http()
      .get(`/workspaces/${workspaceId}/documents`)
      .auth(token, { type: 'bearer' });
    const failed = list.body.find((d: { title: string }) => d.title === 'Outage doc');
    expect(failed).toMatchObject({ status: 'failed' });

    ai.mode = 'ok';
    await http()
      .post(`/workspaces/${workspaceId}/documents/${failed.id}/reindex`)
      .auth(token, { type: 'bearer' })
      .expect(200)
      .expect((r) => expect(r.body.status).toBe('indexed'));
  });
});
