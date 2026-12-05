import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { Repository } from 'typeorm';
import { AiClient } from '../ai/ai-client';
import { AuthGuard, AuthUser, CurrentUser } from '../auth/auth.guard';
import { Membership } from '../entities';
import { DocumentsService } from './documents.service';
import { WorkspaceMemberGuard } from './workspace-member.guard';

class CreateDocumentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  title!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200_000)
  content!: string;
}

class AskDto {
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  question!: string;
}

@Controller('workspaces')
@UseGuards(AuthGuard)
export class WorkspacesController {
  constructor(@InjectRepository(Membership) private readonly memberships: Repository<Membership>) {}

  @Get()
  async mine(@CurrentUser() user: AuthUser) {
    const rows = await this.memberships.find({
      where: { userId: user.id },
      relations: { workspace: true },
      order: { workspace: { name: 'ASC' } },
    });
    return rows.map((m) => ({ id: m.workspace.id, name: m.workspace.name }));
  }
}

@Controller('workspaces/:workspaceId')
@UseGuards(AuthGuard, WorkspaceMemberGuard)
export class WorkspaceContentController {
  constructor(
    private readonly documents: DocumentsService,
    private readonly ai: AiClient,
  ) {}

  @Get('documents')
  list(@Param('workspaceId') workspaceId: string) {
    return this.documents.list(workspaceId);
  }

  @Post('documents')
  create(
    @CurrentUser() user: AuthUser,
    @Param('workspaceId') workspaceId: string,
    @Body() dto: CreateDocumentDto,
  ) {
    return this.documents.create(user.id, workspaceId, dto.title, dto.content);
  }

  @Post('documents/:id/reindex')
  @HttpCode(200)
  reindex(
    @CurrentUser() user: AuthUser,
    @Param('workspaceId') workspaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.documents.reindex(user.id, workspaceId, id);
  }

  @Delete('documents/:id')
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('workspaceId') workspaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.documents.remove(user.id, workspaceId, id);
  }

  @Post('assistant/ask')
  @HttpCode(200)
  ask(
    @CurrentUser() user: AuthUser,
    @Param('workspaceId') workspaceId: string,
    @Body() dto: AskDto,
  ) {
    return this.ai.answer({ userId: user.id, workspaceId }, dto.question);
  }
}
