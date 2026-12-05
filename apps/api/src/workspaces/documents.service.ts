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
      select: ['id', 'title', 'status', 'chunkCount', 'lastError', 'createdAt', 'updatedAt'],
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
    const doc = await this.get(workspaceId, id);
    // Chunks go first: if the AI service is down we keep the row rather than leave
    // orphaned chunks that would still show up in answers.
    await this.ai.deleteDocument({ userId, workspaceId }, doc.id);
    await this.documents.delete({ id: doc.id });
  }

  /**
   * Indexing is synchronous: documents here are small and the user wants to ask about them
   * right away. The row is saved first, so a failed indexing call leaves a `failed` document
   * that can be retried, and the mapped error still reaches the client.
   */
  private async index(userId: string, doc: Document) {
    try {
      const { chunks } = await this.ai.indexDocument(
        { userId, workspaceId: doc.workspaceId },
        doc.id,
        doc.title,
        doc.content,
      );
      Object.assign(doc, { status: 'indexed', chunkCount: chunks, lastError: null });
      await this.documents.save(doc);
      return this.toView(doc);
    } catch (e) {
      Object.assign(doc, { status: 'failed', lastError: (e as Error).message });
      await this.documents.save(doc);
      this.log.warn(`indexing ${doc.id} failed: ${(e as Error).message}`);
      throw e;
    }
  }

  private async get(workspaceId: string, id: string) {
    const doc = await this.documents.findOneBy({ id, workspaceId });
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }

  private toView({ content: _content, ...rest }: Document) {
    return rest;
  }
}
