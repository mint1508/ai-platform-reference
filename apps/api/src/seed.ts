import { Inject, Injectable, Logger } from '@nestjs/common';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DataSource, In } from 'typeorm';
import { AiClient } from './ai/ai-client';
import { hashPassword } from './auth/password';
import { APP_CONFIG, AppConfig } from './config';
import { Document, Membership, User, Workspace } from './entities';
import { DocumentsService } from './workspaces/documents.service';

export const DEMO_EMAIL = 'demo@example.com';
const DEMO_WORKSPACE = 'Kestrel Robotics: Platform team';
const SEED_DIR = join(__dirname, '..', 'seed-data');

/**
 * Demo data for local runs and Codespaces. Idempotent: creates what's missing and re-indexes
 * any seeded document that isn't indexed yet or was embedded by a different embedder than the
 * AI service now uses. So restarting the API fixes a seed that ran while the AI service was
 * still starting, and picks up an API key added after the first run.
 */
@Injectable()
export class SeedService {
  private readonly log = new Logger(SeedService.name);

  constructor(
    private readonly db: DataSource,
    private readonly documents: DocumentsService,
    private readonly ai: AiClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async run(): Promise<void> {
    const users = this.db.getRepository(User);
    let user = await users.findOneBy({ email: DEMO_EMAIL });
    if (!user) {
      user = await users.save(
        users.create({
          email: DEMO_EMAIL,
          displayName: 'Demo User',
          passwordHash: await hashPassword(this.config.seedDemoPassword),
        }),
      );
    }

    const membership = await this.db
      .getRepository(Membership)
      .findOne({ where: { userId: user.id }, relations: { workspace: true } });
    const workspace =
      membership?.workspace ??
      (await this.db.getRepository(Workspace).save({ name: DEMO_WORKSPACE }));
    if (!membership) {
      await this.db.getRepository(Membership).save({ userId: user.id, workspaceId: workspace.id });
    }

    const docs = this.db.getRepository(Document);
    const files = (await readdir(SEED_DIR)).filter((f) => f.endsWith('.md')).sort();
    const titles = await Promise.all(
      files.map(async (f) => {
        const text = await readFile(join(SEED_DIR, f), 'utf8');
        const [first, ...rest] = text.split('\n');
        return { title: first.replace(/^#\s*/, '').trim(), content: rest.join('\n').trim() };
      }),
    );
    const existing = await docs.findBy({
      workspaceId: workspace.id,
      title: In(titles.map((t) => t.title)),
    });

    const embedder = await this.ai.health({ userId: user.id, workspaceId: workspace.id }).then(
      (h) => h.embedder,
      () => null,
    );

    for (const { title, content } of titles) {
      const doc = existing.find((d) => d.title === title);
      try {
        if (!doc) await this.documents.create(user.id, workspace.id, title, content);
        // Vectors from another embedder (e.g. before an API key was added) aren't searchable.
        else if (doc.status !== 'indexed' || (embedder && doc.embedder !== embedder))
          await this.documents.reindex(user.id, workspace.id, doc.id);
      } catch (e) {
        this.log.warn(`could not index "${title}" yet: ${(e as Error).message}`);
      }
    }
    this.log.log(`demo data ready: ${DEMO_EMAIL} / workspace "${workspace.name}"`);
  }
}
