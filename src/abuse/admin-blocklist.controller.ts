import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  createBlocklistSchema,
  listBlocklistQuerySchema,
  type CreateBlocklistDto,
  type ListBlocklistQueryDto,
} from './abuse.schemas.js';
import { AbuseService } from './abuse.service.js';

const uuidSchema = z.string().uuid();

@RequireUserType('admin')
@RequireAdminRoles('owner', 'manager')
@Controller('admin/blocklist')
export class AdminBlocklistController {
  constructor(private readonly abuseService: AbuseService) {}

  @Get()
  list(
    @Query(new ZodValidationPipe(listBlocklistQuerySchema))
    query: ListBlocklistQueryDto,
  ) {
    return this.abuseService.listBlocklist(query);
  }

  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createBlocklistSchema)) body: CreateBlocklistDto,
  ) {
    return this.abuseService.addBlocklistEntry(body, user.id);
  }

  @Delete(':id')
  remove(@Param('id', new ZodValidationPipe(uuidSchema)) id: string) {
    return this.abuseService.removeBlocklistEntry(id);
  }
}
