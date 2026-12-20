import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Query,
} from '@nestjs/common';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { RETURN_STATUSES } from '../common/contracts.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  orders,
  productVariants,
  returnRequests,
  stockMovements,
} from '../db/schema/index.js';

const uuidSchema = z.string().uuid();

const listReturnsQuerySchema = z.object({
  status: z.enum(RETURN_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
type ListReturnsQueryDto = z.infer<typeof listReturnsQuerySchema>;

const updateReturnStatusSchema = z.object({
  status: z.enum(['approved', 'rejected', 'received', 'refunded', 'exchanged']),
  adminNote: z.string().trim().max(400).optional(),
});
type UpdateReturnStatusDto = z.infer<typeof updateReturnStatusSchema>;

@Injectable()
export class ReturnsService {
  constructor(@InjectDb() private readonly db: Database) {}

  async listAdminReturns(query: ListReturnsQueryDto) {
    const whereClause = query.status
      ? eq(returnRequests.status, query.status)
      : undefined;

    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(returnRequests)
      .where(whereClause);

    const items = await this.db
      .select({
        id: returnRequests.id,
        orderId: returnRequests.orderId,
        orderNumber: orders.orderNumber,
        customerId: returnRequests.customerId,
        type: returnRequests.type,
        reason: returnRequests.reason,
        items: returnRequests.items,
        status: returnRequests.status,
        adminNote: returnRequests.adminNote,
        createdAt: returnRequests.createdAt,
        updatedAt: returnRequests.updatedAt,
      })
      .from(returnRequests)
      .innerJoin(orders, eq(returnRequests.orderId, orders.id))
      .where(whereClause)
      .orderBy(desc(returnRequests.createdAt))
      .limit(query.limit)
      .offset((query.page - 1) * query.limit);

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  async updateReturnStatus(
    id: string,
    dto: UpdateReturnStatusDto,
    adminId: string,
  ) {
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(returnRequests)
        .where(eq(returnRequests.id, id))
        .limit(1);

      if (!existing) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Return request not found',
          code: 'RETURN_NOT_FOUND',
        });
      }

      if (existing.status === 'rejected') {
        throw new BadRequestException({
          statusCode: 400,
          message: 'Rejected return requests cannot be updated.',
          code: 'INVALID_STATUS_TRANSITION',
        });
      }

      const [updated] = await tx
        .update(returnRequests)
        .set({
          status: dto.status,
          adminNote: dto.adminNote ?? existing.adminNote,
          updatedAt: now,
        })
        .where(eq(returnRequests.id, existing.id))
        .returning();

      // Restock returned items when physically received
      if (dto.status === 'received' && existing.status !== 'received') {
        const [order] = await tx
          .select({ orderNumber: orders.orderNumber })
          .from(orders)
          .where(eq(orders.id, existing.orderId))
          .limit(1);

        for (const item of existing.items) {
          await tx
            .update(productVariants)
            .set({
              stockQty: sql`${productVariants.stockQty} + ${item.qty}`,
              updatedAt: now,
            })
            .where(eq(productVariants.id, item.variantId));

          await tx.insert(stockMovements).values({
            variantId: item.variantId,
            delta: item.qty,
            reason: 'return',
            refId: order?.orderNumber ?? existing.orderId,
            adminId,
            note: `Return ${existing.id} received`,
          });
        }
      }

      return updated;
    });
  }
}

@RequireUserType('admin')
@RequireAdminRoles('owner', 'manager')
@Controller('admin/returns')
export class ReturnsController {
  constructor(private readonly returnsService: ReturnsService) {}

  @Get()
  list(
    @Query(new ZodValidationPipe(listReturnsQuerySchema))
    query: ListReturnsQueryDto,
  ) {
    return this.returnsService.listAdminReturns(query);
  }

  @Patch(':id')
  update(
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(updateReturnStatusSchema))
    body: UpdateReturnStatusDto,
  ) {
    return this.returnsService.updateReturnStatus(id, body, user.id);
  }
}

@Module({
  controllers: [ReturnsController],
  providers: [ReturnsService],
})
export class ReturnsModule {}
