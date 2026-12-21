import { Controller, Get, Param, Query } from '@nestjs/common';
import { Throttle } from '../common/guards/hefly-throttler.guard.js';
import { z } from 'zod';
import { Public } from '../common/decorators/public.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  publicProductsQuerySchema,
  searchSuggestQuerySchema,
  type PublicProductsQueryDto,
  type SearchSuggestQueryDto,
} from './catalog.schemas.js';
import { CatalogService } from './catalog.service.js';

const slugSchema = z.string().trim().min(1).max(180);

@Public()
@Controller()
export class CatalogController {
  constructor(private readonly catalogService: CatalogService) {}

  @Get('categories')
  listCategories() {
    return this.catalogService.listPublicCategories();
  }

  @Get('products')
  listProducts(
    @Query(new ZodValidationPipe(publicProductsQuerySchema))
    query: PublicProductsQueryDto,
  ) {
    return this.catalogService.listPublicProducts(query);
  }

  @Get('products/:slug')
  getProductBySlug(
    @Param('slug', new ZodValidationPipe(slugSchema)) slug: string,
  ) {
    return this.catalogService.getPublicProductBySlug(slug);
  }

  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @Get('search/suggest')
  suggest(
    @Query(new ZodValidationPipe(searchSuggestQuerySchema))
    query: SearchSuggestQueryDto,
  ) {
    return this.catalogService.searchSuggest(query);
  }
}
