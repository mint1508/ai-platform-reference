import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AiClient } from '../ai/ai-client';
import { Document } from '../entities';

@Injectable()
export class DocumentsService {
  private readonly log = new Logger(DocumentsService.name);

  constructor(
    @InjectRepository(Document) private readonly documents: Repository<Document>,
    private readonly ai: AiClient,
  ) {}

  list(workspaceId: string) {
    return this.documents.find({
      where: { workspaceId },
      order: { createdAt: 'DESC' },
      select: [
        'id',
        'title',
        'status',
        'chunkCount',
        'lastError',
        'embedder',
        'createdAt',
        'updatedAt',
      ],
    });
  }

  async create(userId: string, workspaceId: string, title: string, content: string) {
    const doc = await this.documents.save(
      this.documents.create({ workspaceId, createdBy: userId, title, content }),
    );
    return this.index(userId, doc);
  }

  async reindex(userId: string, workspaceId: string, id: string) {
    return this.index(userId, await this.get(workspaceId, id));
  }

  async remove(userId: string, workspaceId: string, id: string) {
    // Marked (and versioned) first, so an indexing run still in flight can't record its result
    // and cleans up after itself. Chunks go before the row: if the AI service is down the row
    // stays `deleting` and can be deleted again, rather than leaving orphaned chunks that would
    // still show up in answers.
    const { affected } = await this.documents.update(
      { id, workspaceId },
      { status: 'deleting', version: () => 'version + 1' },
    );
    if (!affected) throw new NotFoundException('Document not found');
    await this.ai.deleteDocument({ userId, workspaceId }, id);
    await this.documents.delete({ id, workspaceId });
  }

  /**
   * Indexing is synchronous: documents here are small and the user wants to ask about them
   * right away. The row is saved first, so a failed indexing call leaves a `failed` document
   * that can be retried, and the mapped error still reaches the client.
   *
   * Each run claims a new version and records its outcome only if the version is unchanged, so
   * a delete or a newer run that started in the meantime wins.
   */
  private async index(userId: string, doc: Document) {
    const ctx = { userId, workspaceId: doc.workspaceId };
    const where = { id: doc.id, workspaceId: doc.workspaceId };
    const claim = await this.documents
      .createQueryBuilder()
      .update()
      .set({ status: 'pending', version: () => 'version + 1' })
      .where('id = :id AND workspace_id = :workspaceId AND status <> :deleting', {
        ...where,
        deleting: 'deleting',
      })
      .returning('version')
      .execute();
    if (!claim.affected) throw new NotFoundException('Document not found');
    const version = (claim.raw as { version: number }[])[0].version;

    let outcome: Partial<Document>;
    let failure: unknown;
    try {
      const { chunks, embedder } = await this.ai.indexDocument(ctx, doc.id, doc.title, doc.content);
      outcome = { status: 'indexed', chunkCount: chunks, embedder, lastError: null };
    } catch (e) {
      failure = e;
      outcome = { status: 'failed', lastError: (e as Error).message };
      this.log.warn(`indexing ${doc.id} failed: ${(e as Error).message}`);
    }

    const { affected } = await this.documents.update({ ...where, version }, outcome);
    const current = await this.documents.findOneBy(where);
    if (!affected && (!current || current.status === 'deleting')) {
      // Deleted while this run was in flight: its chunks may have been written after the
      // delete removed them, so remove them again.
      await this.ai
        .deleteDocument(ctx, doc.id)
        .catch((e: Error) => this.log.warn(`cleanup of ${doc.id} failed: ${e.message}`));
      throw new NotFoundException('Document not found');
    }
    if (failure) throw failure;
    return this.toView(current!);
  }

  private async get(workspaceId: string, id: string) {
    const doc = await this.documents.findOneBy({ id, workspaceId });
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }

  private toView({ content: _content, version: _version, ...rest }: Document) {
    return rest;
  }
}
