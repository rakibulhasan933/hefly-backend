import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  adminCreateReviewSchema,
  adminUpdateReviewSchema,
  createReviewSchema,
  listAdminReviewsQuerySchema,
  type AdminCreateReviewDto,
  type AdminUpdateReviewDto,
  type CreateReviewDto,
  type ListAdminReviewsQueryDto,
} from './reviews.service.js';
import { ReviewsService } from './reviews.service.js';

const slugSchema = z.string().trim().min(1).max(180);
const uuidSchema = z.string().uuid();
const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

@Controller()
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Public()
  @Get('products/:slug/reviews')
  listProductReviews(
    @Param('slug', new ZodValidationPipe(slugSchema)) slug: string,
    @Query(new ZodValidationPipe(pageQuerySchema))
    query: z.infer<typeof pageQuerySchema>,
  ) {
    return this.reviewsService.listProductReviews(
      slug,
      query.page,
      query.limit,
    );
  }

  @RequireUserType('customer')
  @Post('products/:slug/reviews')
  submitProductReview(
    @Param('slug', new ZodValidationPipe(slugSchema)) slug: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createReviewSchema)) body: CreateReviewDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.reviewsService.submitProductReview({
      slug,
      customerId: user.id,
      customerName: user.name,
      dto: body,
      res,
    });
  }

  @Public()
  @Get('reviews/voices')
  listVoices() {
    return this.reviewsService.listVoices();
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Get('admin/reviews')
  listAdminReviews(
    @Query(new ZodValidationPipe(listAdminReviewsQuerySchema))
    query: ListAdminReviewsQueryDto,
  ) {
    return this.reviewsService.listAdminReviews(query);
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Post('admin/reviews')
  createAdminReview(
    @Body(new ZodValidationPipe(adminCreateReviewSchema))
    body: AdminCreateReviewDto,
  ) {
    return this.reviewsService.createAdminReview(body);
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Patch('admin/reviews/:id')
  updateAdminReview(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(adminUpdateReviewSchema))
    body: AdminUpdateReviewDto,
  ) {
    return this.reviewsService.updateAdminReview(id, body);
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Delete('admin/reviews/:id')
  @HttpCode(200)
  deleteAdminReview(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    return this.reviewsService.deleteAdminReview(id);
  }
}
