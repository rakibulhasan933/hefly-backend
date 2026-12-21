import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { CatalogService, type ProductCardDto } from '../catalog/catalog.service.js';
import { formatBdtPaisa } from '../common/contracts.js';
import type { AppEnv } from '../config/env.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  categories,
  customers,
  orderItems,
  orders,
  products,
  productVariants,
  reviews,
} from '../db/schema/index.js';
import { SettingsService } from '../settings/settings.service.js';
import type {
  AiChatBodyDto,
  AiRecommendationsQueryDto,
} from './ai.schemas.js';

type GroundedProduct = {
  card: ProductCardDto;
  categoryName: string;
  categorySlug: string;
  fabricGsm: string | null;
  description: string;
  sizesInStock: string[];
  coloursInStock: string[];
  avgRating: number;
  reviewCount: number;
  sizeChart: Array<{ size: string; chest?: string; length?: string; shoulder?: string; waist?: string }> | null;
};

type GatewayChoice = {
  message?: {
    content?: string;
  };
};

type GatewayResponse = {
  choices?: GatewayChoice[];
};

const FORBIDDEN_PROMO_REGEX = /up\s+to\s+30%\s+off/gi;
const NON_TAKA_BANGLA_REGEX = /[\u0980-\u09F2\u09F4-\u09FF]+/g;

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly hourlyChatWindows = new Map<
    string,
    { count: number; resetAt: number }
  >();

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly config: ConfigService<AppEnv, true>,
    private readonly catalogService: CatalogService,
    private readonly settingsService: SettingsService,
  ) {}

  enforceHourlyChatLimit(ipHash: string): number | null {
    const now = Date.now();
    const current = this.hourlyChatWindows.get(ipHash);
    if (!current || current.resetAt <= now) {
      this.hourlyChatWindows.set(ipHash, {
        count: 1,
        resetAt: now + 3_600_000,
      });
      if (this.hourlyChatWindows.size > 2000) {
        for (const [k, v] of this.hourlyChatWindows.entries()) {
          if (v.resetAt <= now) this.hourlyChatWindows.delete(k);
        }
      }
      return null;
    }

    if (current.count >= 60) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((current.resetAt - now) / 1000),
      );
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many attempts. Please try again in a few minutes.',
          code: 'RATE_LIMITED',
          retryAfterSec,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    current.count += 1;
    return null;
  }

  private sanitizeReply(raw: string): string {
    const cleaned = raw
      .replace(FORBIDDEN_PROMO_REGEX, 'current discounts')
      .replace(NON_TAKA_BANGLA_REGEX, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (!cleaned) {
      return 'Here are the matching Hefly items currently available.';
    }
    return cleaned.slice(0, 900);
  }

  private async loadGroundedCatalog(): Promise<GroundedProduct[]> {
    const productRows = await this.db
      .select({
        id: products.id,
        name: products.name,
        slug: products.slug,
        basePrice: products.basePrice,
        compareAtPrice: products.compareAtPrice,
        isNewArrival: products.isNewArrival,
        isBestSeller: products.isBestSeller,
        isHotDeal: products.isHotDeal,
        hotDealEndsAt: products.hotDealEndsAt,
        categoryId: products.categoryId,
        fabricGsm: products.fabricGsm,
        description: products.description,
        sizeChart: products.sizeChart,
        categoryName: categories.name,
        categorySlug: categories.slug,
      })
      .from(products)
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .where(and(eq(products.status, 'active'), isNull(products.deletedAt)))
      .orderBy(
        desc(products.isBestSeller),
        desc(products.isNewArrival),
        desc(products.createdAt),
      )
      .limit(40);

    if (productRows.length === 0) return [];

    const ids = productRows.map((p) => p.id);
    const [cards, variantRows, ratingRows] = await Promise.all([
      this.catalogService.hydrateProductCards(productRows),
      this.db
        .select({
          productId: productVariants.productId,
          size: productVariants.size,
          colour: productVariants.colour,
          stockQty: productVariants.stockQty,
        })
        .from(productVariants)
        .where(inArray(productVariants.productId, ids)),
      this.db
        .select({
          productId: reviews.productId,
          avgRating: sql<number>`coalesce(avg(${reviews.rating}), 0)::float`,
          reviewCount: sql<number>`count(*)::int`,
        })
        .from(reviews)
        .where(
          and(
            inArray(reviews.productId, ids),
            eq(reviews.status, 'approved'),
          ),
        )
        .groupBy(reviews.productId),
    ]);

    const cardMap = new Map(cards.map((c) => [c.id, c]));
    const sizesMap = new Map<string, Set<string>>();
    const coloursMap = new Map<string, Set<string>>();

    for (const v of variantRows) {
      if (v.stockQty > 0) {
        const sSet = sizesMap.get(v.productId) ?? new Set<string>();
        sSet.add(v.size);
        sizesMap.set(v.productId, sSet);

        const cSet = coloursMap.get(v.productId) ?? new Set<string>();
        cSet.add(v.colour);
        coloursMap.set(v.productId, cSet);
      }
    }

    const ratingMap = new Map(
      ratingRows.map((r) => [
        r.productId,
        { avgRating: Number(r.avgRating || 0), reviewCount: r.reviewCount },
      ]),
    );

    return productRows.flatMap((row) => {
      const card = cardMap.get(row.id);
      if (!card) return [];
      const rating = ratingMap.get(row.id) ?? { avgRating: 0, reviewCount: 0 };
      return [
        {
          card,
          categoryName: row.categoryName ?? 'Clothing',
          categorySlug: row.categorySlug ?? '',
          fabricGsm: row.fabricGsm,
          description: row.description,
          sizesInStock: Array.from(sizesMap.get(row.id) ?? []),
          coloursInStock: Array.from(coloursMap.get(row.id) ?? []),
          avgRating: rating.avgRating,
          reviewCount: rating.reviewCount,
          sizeChart: row.sizeChart ?? null,
        },
      ];
    });
  }

  private async loadCustomerSignals(customerId?: string): Promise<{
    preferredSize: string | null;
    orderedProductIds: Set<string>;
    orderedCategorySlugs: Set<string>;
  }> {
    if (!customerId) {
      return {
        preferredSize: null,
        orderedProductIds: new Set(),
        orderedCategorySlugs: new Set(),
      };
    }

    const [customer] = await this.db
      .select({ preferredSize: customers.preferredSize })
      .from(customers)
      .where(and(eq(customers.id, customerId), isNull(customers.deletedAt)))
      .limit(1);

    const pastItems = await this.db
      .select({
        productId: orderItems.productId,
        categorySlug: categories.slug,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .innerJoin(products, eq(orderItems.productId, products.id))
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .where(eq(orders.customerId, customerId))
      .orderBy(desc(orders.createdAt))
      .limit(20);

    return {
      preferredSize: customer?.preferredSize ?? null,
      orderedProductIds: new Set(pastItems.map((i) => i.productId)),
      orderedCategorySlugs: new Set(pastItems.map((i) => i.categorySlug)),
    };
  }

  async getRecommendations(
    query: AiRecommendationsQueryDto,
    customerId?: string,
  ): Promise<{
    items: ProductCardDto[];
    strategy: 'personalized' | 'similar' | 'trending';
  }> {
    const [catalog, signals] = await Promise.all([
      this.loadGroundedCatalog(),
      this.loadCustomerSignals(customerId),
    ]);

    const current = query.productSlug
      ? catalog.find((item) => item.card.slug === query.productSlug)
      : undefined;

    const candidates = catalog.filter(
      (item) =>
        item.card.inStock &&
        (!query.productSlug || item.card.slug !== query.productSlug),
    );

    const preferredSizeUpper = signals.preferredSize?.trim().toUpperCase();

    const scored = candidates
      .map((item) => {
        let score = 0;
        if (current && item.categorySlug === current.categorySlug) score += 45;
        if (
          preferredSizeUpper &&
          item.sizesInStock.some((s) => s.toUpperCase() === preferredSizeUpper)
        ) {
          score += 25;
        }
        if (signals.orderedCategorySlugs.has(item.categorySlug)) score += 20;
        if (signals.orderedProductIds.has(item.card.id)) score -= 10;
        if (item.card.isBestSeller) score += 18;
        if (item.card.isHotDeal) score += 12;
        if (item.card.isNewArrival) score += 10;
        if (item.card.discountPercent > 0) score += 8;
        score += Math.min(15, item.avgRating * 3);
        return { item, score };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, query.limit)
      .map((entry) => entry.item.card);

    let strategy: 'personalized' | 'similar' | 'trending' = 'trending';
    if (current) {
      strategy = 'similar';
    } else if (
      preferredSizeUpper ||
      signals.orderedCategorySlugs.size > 0
    ) {
      strategy = 'personalized';
    }

    return { items: scored, strategy };
  }

  private buildFallbackReply(
    dto: AiChatBodyDto,
    catalog: GroundedProduct[],
    publicSettings: Awaited<ReturnType<SettingsService['getPublicSettings']>>,
    preferredSize: string | null,
  ): { reply: string; products: ProductCardDto[] } {
    const q = dto.message.toLowerCase();
    const inStockCatalog = catalog.filter((c) => c.card.inStock);
    const currentItem = dto.currentProductSlug
      ? catalog.find((c) => c.card.slug === dto.currentProductSlug)
      : undefined;

    if (/(deliver|shipping|charge|dhaka|courier|time|cod|bkash|pay)/.test(q)) {
      const inside = formatBdtPaisa(publicSettings.deliveryCharges.insideDhakaPaisa);
      const outside = formatBdtPaisa(publicSettings.deliveryCharges.outsideDhakaPaisa);
      const freeNote = publicSettings.deliveryCharges.freeDeliveryThresholdPaisa
        ? ` Free delivery applies on orders from ${formatBdtPaisa(
            publicSettings.deliveryCharges.freeDeliveryThresholdPaisa,
          )}.`
        : '';
      const methods: string[] = [];
      if (publicSettings.paymentMethods.codEnabled) methods.push('Cash on Delivery');
      if (publicSettings.paymentMethods.bkashManualEnabled) methods.push('bKash Manual');

      return {
        reply: `Delivery across Bangladesh is ${inside} inside Dhaka and ${outside} outside Dhaka.${freeNote} Accepted payments: ${methods.join(' and ')}. Delivery typically takes 1-3 days inside Dhaka and 2-5 days outside Dhaka after confirmation call.`,
        products: currentItem ? [currentItem.card] : inStockCatalog.slice(0, 2).map((x) => x.card),
      };
    }

    if (/(return|exchange|refund|contact|hotline|whatsapp|help|support)/.test(q)) {
      return {
        reply: `Hefly supports easy exchange or return requests from your Account Orders page once delivered. Need direct assistance? Call ${publicSettings.shopContact.hotline} or tap the WhatsApp button.`,
        products: [],
      };
    }

    if (/(size|chart|fit|chest|length|measure)/.test(q)) {
      if (currentItem && currentItem.sizeChart && currentItem.sizeChart.length > 0) {
        const rows = currentItem.sizeChart
          .map(
            (r) =>
              `${r.size}${r.chest ? ` (Chest ${r.chest}` : ''}${r.length ? `, Length ${r.length})` : r.chest ? ')' : ''}`,
          )
          .join('; ');
        const avail = currentItem.sizesInStock.join(', ') || 'currently out of stock';
        return {
          reply: `${currentItem.card.name} sizing: ${rows}. In stock right now: ${avail}.`,
          products: [currentItem.card],
        };
      }
      const sizes = Array.from(
        new Set(inStockCatalog.flatMap((c) => c.sizesInStock)),
      );
      const sizeHint = preferredSize
        ? ` Your saved preferred size is ${preferredSize}.`
        : '';
      return {
        reply: `Available sizes across in-stock pieces include ${sizes.join(', ') || 'standard M-XL'}.${sizeHint} Open any product page to inspect its exact chest and length size chart.`,
        products: inStockCatalog.slice(0, 3).map((x) => x.card),
      };
    }

    const tokens = q
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !['show', 'what', 'with', 'have', 'this', 'that', 'for', 'the', 'and', 'any', 'are', 'you'].includes(t));

    const scored = inStockCatalog
      .map((item) => {
        let score = 0;
        const hay = `${item.card.name} ${item.categoryName} ${item.fabricGsm ?? ''} ${item.coloursInStock.join(' ')} ${item.sizesInStock.join(' ')} ${item.description}`.toLowerCase();
        for (const tok of tokens) {
          if (hay.includes(tok)) score += 15;
        }
        if (/(best|popular|top)/.test(q) && item.card.isBestSeller) score += 20;
        if (/(new|latest|arrival)/.test(q) && item.card.isNewArrival) score += 20;
        if (/(deal|sale|discount|offer|hot)/.test(q) && (item.card.isHotDeal || item.card.discountPercent > 0)) {
          score += 20;
        }
        if (preferredSize && item.sizesInStock.some((s) => s.toUpperCase() === preferredSize.toUpperCase())) {
          score += 8;
        }
        if (item.card.isBestSeller) score += 3;
        return { item, score };
      })
      .sort((a, b) => b.score - a.score);

    const matched = scored
      .filter((s) => s.score > 3)
      .slice(0, 3)
      .map((s) => s.item);

    const picks = matched.length > 0 ? matched : inStockCatalog.slice(0, 3);
    if (picks.length === 0) {
      return {
        reply: `No in-stock items are currently available. Please contact ${publicSettings.shopContact.hotline} for upcoming restocks.`,
        products: [],
      };
    }

    const summaryList = picks
      .map(
        (p) =>
          `${p.card.name} (${formatBdtPaisa(p.card.basePrice)}, sizes: ${p.sizesInStock.join('/') || 'N/A'})`,
      )
      .join('; ');

    return {
      reply: `Here are in-stock Hefly options matching your request: ${summaryList}. Tap any item below for full photos and size chart.`,
      products: picks.map((p) => p.card),
    };
  }

  private extractGatewayJson(content: string): {
    reply: string;
    productSlugs: string[];
  } | null {
    const trimmed = content.trim();
    const jsonBlockMatch = trimmed.match(/\{[\s\S]*\}/);
    if (!jsonBlockMatch) {
      return trimmed ? { reply: trimmed, productSlugs: [] } : null;
    }

    try {
      const parsed = JSON.parse(jsonBlockMatch[0]) as {
        reply?: unknown;
        productSlugs?: unknown;
      };
      if (typeof parsed.reply !== 'string' || !parsed.reply.trim()) {
        return null;
      }
      const slugs = Array.isArray(parsed.productSlugs)
        ? parsed.productSlugs
            .filter((s): s is string => typeof s === 'string')
            .slice(0, 3)
        : [];
      return { reply: parsed.reply, productSlugs: slugs };
    } catch {
      return { reply: trimmed, productSlugs: [] };
    }
  }

  async chat(
    dto: AiChatBodyDto,
    customerId?: string,
  ): Promise<{
    reply: string;
    products: ProductCardDto[];
    provider: 'gateway' | 'fallback';
  }> {
    const publicSettings = await this.settingsService.getPublicSettings();
    if (!publicSettings.aiAssistantEnabled) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        message: 'The AI shopping assistant is currently unavailable.',
        code: 'AI_DISABLED',
      });
    }

    const [catalog, signals] = await Promise.all([
      this.loadGroundedCatalog(),
      this.loadCustomerSignals(customerId),
    ]);

    const apiKey = this.config.get('AI_GATEWAY_API_KEY', { infer: true });
    if (!apiKey) {
      const fallback = this.buildFallbackReply(
        dto,
        catalog,
        publicSettings,
        signals.preferredSize,
      );
      return {
        reply: this.sanitizeReply(fallback.reply),
        products: fallback.products,
        provider: 'fallback',
      };
    }

    const model = this.config.get('AI_MODEL', { infer: true });
    const baseUrl = (
      this.config.get('AI_GATEWAY_BASE_URL', { infer: true }) ||
      'https://ai-gateway.vercel.sh/v1'
    ).replace(/\/+$/, '');

    const catalogPayload = catalog.slice(0, 25).map((item) => ({
      slug: item.card.slug,
      name: item.card.name,
      category: item.categoryName,
      priceBdt: formatBdtPaisa(item.card.basePrice),
      compareAtBdt: item.card.compareAtPrice
        ? formatBdtPaisa(item.card.compareAtPrice)
        : null,
      discountPercent: item.card.discountPercent,
      inStock: item.card.inStock,
      sizesInStock: item.sizesInStock,
      coloursInStock: item.coloursInStock,
      fabricGsm: item.fabricGsm,
      isBestSeller: item.card.isBestSeller,
      isNewArrival: item.card.isNewArrival,
      isHotDeal: item.card.isHotDeal,
      sizeChart: item.sizeChart,
    }));

    const policyPayload = {
      insideDhakaDelivery: formatBdtPaisa(
        publicSettings.deliveryCharges.insideDhakaPaisa,
      ),
      outsideDhakaDelivery: formatBdtPaisa(
        publicSettings.deliveryCharges.outsideDhakaPaisa,
      ),
      freeDeliveryThreshold: publicSettings.deliveryCharges
        .freeDeliveryThresholdPaisa
        ? formatBdtPaisa(
            publicSettings.deliveryCharges.freeDeliveryThresholdPaisa,
          )
        : null,
      paymentMethods: {
        cod: publicSettings.paymentMethods.codEnabled,
        bkashManual: publicSettings.paymentMethods.bkashManualEnabled,
      },
      hotline: publicSettings.shopContact.hotline,
      returnPolicy:
        'Returns and size exchanges can be requested from Customer Account after delivery.',
      customerPreferredSize: signals.preferredSize,
      currentProductSlug: dto.currentProductSlug ?? null,
    };

    const systemPrompt = [
      'You are the Hefly clothing store shopping assistant in Bangladesh.',
      'STRICT RULES:',
      '1. Reply in concise, friendly English ONLY. Never output Bangla or any non-English words (except the ৳ taka symbol in prices).',
      '2. NEVER invent products, prices, discounts, stock, or policies. Use ONLY facts from HEFLY_LIVE_CATALOG and HEFLY_STORE_POLICIES below.',
      '3. NEVER write the phrase "UP TO 30% OFF".',
      '4. Keep replies brief (2-4 short sentences max) and tailored for mobile shoppers.',
      '5. Return valid JSON ONLY with keys: {"reply": string, "productSlugs": string[]} (up to 3 slugs from HEFLY_LIVE_CATALOG; empty array if none apply).',
      `HEFLY_STORE_POLICIES: ${JSON.stringify(policyPayload)}`,
      `HEFLY_LIVE_CATALOG: ${JSON.stringify(catalogPayload)}`,
    ].join('\n');

    const recentHistory = (dto.history ?? []).slice(-6).map((h) => ({
      role: h.role,
      content: h.content,
    }));

    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: 900,
          messages: [
            { role: 'system', content: systemPrompt },
            ...recentHistory,
            { role: 'user', content: dto.message },
          ],
        }),
        signal: AbortSignal.timeout(8_000),
      });

      if (!response.ok) {
        throw new Error(`AI Gateway HTTP ${response.status}`);
      }

      const data = (await response.json()) as GatewayResponse;
      const content = data.choices?.[0]?.message?.content;
      if (!content) {
        throw new Error('Empty AI Gateway response');
      }

      const parsed = this.extractGatewayJson(content);
      if (!parsed) {
        throw new Error('Unparseable AI Gateway response');
      }

      const cardBySlug = new Map(catalog.map((c) => [c.card.slug, c.card]));
      const resolvedProducts = parsed.productSlugs
        .map((slug) => cardBySlug.get(slug))
        .filter((card): card is ProductCardDto => Boolean(card));

      return {
        reply: this.sanitizeReply(parsed.reply),
        products: resolvedProducts,
        provider: 'gateway',
      };
    } catch (err) {
      this.logger.warn(
        `AI Gateway unavailable (${err instanceof Error ? err.message : 'unknown'}); serving grounded catalog fallback`,
      );
      const fallback = this.buildFallbackReply(
        dto,
        catalog,
        publicSettings,
        signals.preferredSize,
      );
      return {
        reply: this.sanitizeReply(fallback.reply),
        products: fallback.products,
        provider: 'fallback',
      };
    }
  }
}
