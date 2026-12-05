import { CanActivate, ExecutionContext, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { Repository } from 'typeorm';
import { isUUID } from 'class-validator';
import type { AuthUser } from '../auth/auth.guard';
import { Membership } from '../entities';

/** Runs after AuthGuard. Non-members get 404 so workspace ids can't be probed. */
@Injectable()
export class WorkspaceMemberGuard implements CanActivate {
  constructor(@InjectRepository(Membership) private readonly memberships: Repository<Membership>) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { user: AuthUser }>();
    const workspaceId = req.params.workspaceId;
    if (
      typeof workspaceId !== 'string' ||
      !isUUID(workspaceId) ||
      !(await this.memberships.existsBy({ userId: req.user.id, workspaceId }))
    ) {
      throw new NotFoundException('Workspace not found');
    }
    return true;
  }
}
