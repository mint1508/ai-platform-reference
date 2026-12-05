import { MigrationInterface, QueryRunner } from 'typeorm';

export class DocumentIndexing1796400000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE documents
        ADD COLUMN embedder varchar,
        ADD COLUMN version int NOT NULL DEFAULT 0;
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE documents DROP COLUMN embedder, DROP COLUMN version');
  }
}
