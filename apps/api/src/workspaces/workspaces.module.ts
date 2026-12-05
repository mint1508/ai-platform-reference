import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiModule } from '../ai/ai.module';
import { Document, Membership } from '../entities';
import { DocumentsService } from './documents.service';
import { WorkspaceMemberGuard } from './workspace-member.guard';
import { WorkspaceContentController, WorkspacesController } from './workspaces.controller';

@Module({
  imports: [TypeOrmModule.forFeature([Membership, Document]), AiModule],
  controllers: [WorkspacesController, WorkspaceContentController],
  providers: [DocumentsService, WorkspaceMemberGuard],
  exports: [DocumentsService],
})
export class WorkspacesModule {}
