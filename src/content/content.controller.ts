import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../common/decorators/public.decorator.js';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  createBannerSchema,
  updateBannerSchema,
  updateHomepageSectionsSchema,
  type CreateBannerDto,
  type UpdateBannerDto,
  type UpdateHomepageSectionsDto,
} from './content.schemas.js';
import { ContentService } from './content.service.js';

const uuidSchema = z.string().uuid();

@Controller()
export class ContentController {
  constructor(private readonly contentService: ContentService) {}

  @Public()
  @Get('content/home')
  @Header('Cache-Control', 'public, max-age=30, stale-while-revalidate=60')
  getHomeContent() {
    return this.contentService.getHomeContent();
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Get('admin/banners')
  listBanners() {
    return this.contentService.listAdminBanners();
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Post('admin/banners')
  createBanner(
    @Body(new ZodValidationPipe(createBannerSchema)) body: CreateBannerDto,
  ) {
    return this.contentService.createBanner(body);
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Patch('admin/banners/:id')
  updateBanner(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateBannerSchema)) body: UpdateBannerDto,
  ) {
    return this.contentService.updateBanner(id, body);
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Delete('admin/banners/:id')
  deleteBanner(@Param('id', new ZodValidationPipe(uuidSchema)) id: string) {
    return this.contentService.deleteBanner(id);
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Get('admin/homepage-sections')
  listHomepageSections() {
    return this.contentService.listHomepageSections();
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Patch('admin/homepage-sections')
  updateHomepageSections(
    @Body(new ZodValidationPipe(updateHomepageSectionsSchema))
    body: UpdateHomepageSectionsDto,
  ) {
    return this.contentService.updateHomepageSections(body);
  }
}
