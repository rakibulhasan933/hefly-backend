import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { CartService } from '../cart/cart.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { normalizeBdPhone } from '../common/contracts.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  customerAddresses,
  customers,
  orderItems,
  orders,
  orderStatusHistory,
  products,
  returnRequests,
  wishlists,
} from '../db/schema/index.js';
import type {
  AddWishlistDto,
  AdminCustomersQueryDto,
  CreateAddressDto,
  CreateReturnRequestDto,
  PaginationQueryDto,
  UpdateAddressDto,
  UpdateProfileDto,
} from './customers.schemas.js';

@Injectable()
export class CustomersService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly cartService: CartService,
    private readonly catalogService: CatalogService,
  ) {}

  async getProfile(customerId: string) {
    const [customer] = await this.db
      .select({
        id: customers.id,
        name: customers.name,
        email: customers.email,
        phone: customers.phone,
        preferredSize: customers.preferredSize,
        notificationPrefs: customers.notificationPrefs,
        createdAt: customers.createdAt,
      })
      .from(customers)
      .where(and(eq(customers.id, customerId), isNull(customers.deletedAt)))
      .limit(1);

    if (!customer) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Customer profile not found',
        code: 'CUSTOMER_NOT_FOUND',
      });
    }
    return customer;
  }

  async updateProfile(customerId: string, dto: UpdateProfileDto) {
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (dto.name !== undefined) patch.name = dto.name;
    if (dto.preferredSize !== undefined) patch.preferredSize = dto.preferredSize;
    if (dto.notificationPrefs !== undefined) {
      patch.notificationPrefs = dto.notificationPrefs;
    }
    if (dto.phone !== undefined) {
      if (dto.phone === null) {
        patch.phone = null;
      } else {
        try {
          patch.phone = normalizeBdPhone(dto.phone);
        } catch {
          throw new BadRequestException({
            statusCode: 400,
            message: 'Please enter a valid Bangladesh mobile number.',
            code: 'INVALID_PHONE',
          });
        }
      }
    }

    await this.db
      .update(customers)
      .set(patch)
      .where(and(eq(customers.id, customerId), isNull(customers.deletedAt)));

    return this.getProfile(customerId);
  }

  async listAddresses(customerId: string) {
    return this.db
      .select()
      .from(customerAddresses)
      .where(eq(customerAddresses.customerId, customerId))
      .orderBy(
        desc(customerAddresses.isDefault),
        desc(customerAddresses.createdAt),
      );
  }

  async createAddress(customerId: string, dto: CreateAddressDto) {
    let phoneNormalized: string;
    try {
      phoneNormalized = normalizeBdPhone(dto.phone);
    } catch {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Please enter a valid Bangladesh mobile number.',
        code: 'INVALID_PHONE',
      });
    }

    return this.db.transaction(async (tx) => {
      if (dto.isDefault) {
        await tx
          .update(customerAddresses)
          .set({ isDefault: false, updatedAt: new Date() })
          .where(eq(customerAddresses.customerId, customerId));
      }

      const [created] = await tx
        .insert(customerAddresses)
        .values({
          customerId,
          label: dto.label,
          recipientName: dto.recipientName,
          phone: phoneNormalized,
          addressLine: dto.addressLine,
          area: dto.area,
          district: dto.district,
          zone: dto.zone,
          isDefault: dto.isDefault,
        })
        .returning();
      return created;
    });
  }

  async updateAddress(
    customerId: string,
    addressId: string,
    dto: UpdateAddressDto,
  ) {
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (dto.label !== undefined) patch.label = dto.label;
    if (dto.recipientName !== undefined) patch.recipientName = dto.recipientName;
    if (dto.addressLine !== undefined) patch.addressLine = dto.addressLine;
    if (dto.area !== undefined) patch.area = dto.area;
    if (dto.district !== undefined) patch.district = dto.district;
    if (dto.zone !== undefined) patch.zone = dto.zone;
    if (dto.isDefault !== undefined) patch.isDefault = dto.isDefault;
    if (dto.phone !== undefined) {
      try {
        patch.phone = normalizeBdPhone(dto.phone);
      } catch {
        throw new BadRequestException({
          statusCode: 400,
          message: 'Please enter a valid Bangladesh mobile number.',
          code: 'INVALID_PHONE',
        });
      }
    }

    const updated = await this.db.transaction(async (tx) => {
      if (dto.isDefault) {
        await tx
          .update(customerAddresses)
          .set({ isDefault: false, updatedAt: new Date() })
          .where(eq(customerAddresses.customerId, customerId));
      }

      const [row] = await tx
        .update(customerAddresses)
        .set(patch)
        .where(
          and(
            eq(customerAddresses.id, addressId),
            eq(customerAddresses.customerId, customerId),
          ),
        )
        .returning();
      return row;
    });

    if (!updated) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Address not found',
        code: 'ADDRESS_NOT_FOUND',
      });
    }
    return updated;
  }

  async deleteAddress(customerId: string, addressId: string) {
    const [deleted] = await this.db
      .delete(customerAddresses)
      .where(
        and(
          eq(customerAddresses.id, addressId),
          eq(customerAddresses.customerId, customerId),
        ),
      )
      .returning({ id: customerAddresses.id });

    if (!deleted) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Address not found',
        code: 'ADDRESS_NOT_FOUND',
      });
    }
    return { deleted: true, id: deleted.id };
  }

  async listOrders(customerId: string, query: PaginationQueryDto) {
    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(orders)
      .where(eq(orders.customerId, customerId));

    const orderRows = await this.db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        status: orders.status,
        subtotal: orders.subtotal,
        deliveryCharge: orders.deliveryCharge,
        discountTotal: orders.discountTotal,
        grandTotal: orders.grandTotal,
        paymentMethod: orders.paymentMethod,
        paymentStatus: orders.paymentStatus,
        courierProvider: orders.courierProvider,
        trackingCode: orders.trackingCode,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(eq(orders.customerId, customerId))
      .orderBy(desc(orders.createdAt))
      .limit(query.limit)
      .offset((query.page - 1) * query.limit);

    const ids = orderRows.map((o) => o.id);
    const itemRows = ids.length
      ? await this.db
          .select()
          .from(orderItems)
          .where(inArray(orderItems.orderId, ids))
      : [];

    const itemsByOrder = new Map<string, typeof itemRows>();
    for (const item of itemRows) {
      const list = itemsByOrder.get(item.orderId) ?? [];
      list.push(item);
      itemsByOrder.set(item.orderId, list);
    }

    return {
      items: orderRows.map((o) => ({
        ...o,
        createdAt: o.createdAt.toISOString(),
        items: itemsByOrder.get(o.id) ?? [],
      })),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  async getOrderDetail(customerId: string, orderId: string) {
    const [order] = await this.db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        status: orders.status,
        subtotal: orders.subtotal,
        deliveryCharge: orders.deliveryCharge,
        discountTotal: orders.discountTotal,
        grandTotal: orders.grandTotal,
        paymentMethod: orders.paymentMethod,
        paymentStatus: orders.paymentStatus,
        deliveryZone: orders.deliveryZone,
        shippingSnapshot: orders.shippingSnapshot,
        courierProvider: orders.courierProvider,
        trackingCode: orders.trackingCode,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.customerId, customerId)))
      .limit(1);

    if (!order) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      });
    }

    const [items, history] = await Promise.all([
      this.db
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id)),
      this.db
        .select({
          fromStatus: orderStatusHistory.fromStatus,
          toStatus: orderStatusHistory.toStatus,
          actor: orderStatusHistory.actor,
          note: orderStatusHistory.note,
          createdAt: orderStatusHistory.createdAt,
        })
        .from(orderStatusHistory)
        .where(eq(orderStatusHistory.orderId, order.id))
        .orderBy(asc(orderStatusHistory.createdAt)),
    ]);

    return {
      ...order,
      createdAt: order.createdAt.toISOString(),
      items,
      statusHistory: history.map((h) => ({
        ...h,
        createdAt: h.createdAt.toISOString(),
      })),
    };
  }

  async reorder(customerId: string, orderId: string) {
    const order = await this.getOrderDetail(customerId, orderId);
    const cart = await this.cartService.mergeGuestCart(customerId, {
      items: order.items.map((i) => ({ variantId: i.variantId, qty: i.qty })),
    });
    return cart;
  }

  async listWishlist(customerId: string) {
    const rows = await this.db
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
      })
      .from(wishlists)
      .innerJoin(products, eq(wishlists.productId, products.id))
      .where(
        and(
          eq(wishlists.customerId, customerId),
          eq(products.status, 'active'),
          isNull(products.deletedAt),
        ),
      )
      .orderBy(desc(wishlists.createdAt));

    return this.catalogService.hydrateProductCards(rows);
  }

  async addToWishlist(customerId: string, dto: AddWishlistDto) {
    const [product] = await this.db
      .select({ id: products.id })
      .from(products)
      .where(
        and(
          eq(products.id, dto.productId),
          eq(products.status, 'active'),
          isNull(products.deletedAt),
        ),
      )
      .limit(1);

    if (!product) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Product not found',
        code: 'PRODUCT_NOT_FOUND',
      });
    }

    await this.db
      .insert(wishlists)
      .values({ customerId, productId: dto.productId })
      .onConflictDoNothing({
        target: [wishlists.customerId, wishlists.productId],
      });

    return this.listWishlist(customerId);
  }

  async removeFromWishlist(customerId: string, productId: string) {
    await this.db
      .delete(wishlists)
      .where(
        and(
          eq(wishlists.customerId, customerId),
          eq(wishlists.productId, productId),
        ),
      );
    return this.listWishlist(customerId);
  }

  async listCustomerReturns(customerId: string) {
    return this.db
      .select()
      .from(returnRequests)
      .where(eq(returnRequests.customerId, customerId))
      .orderBy(desc(returnRequests.createdAt));
  }

  async createReturnRequest(
    customerId: string,
    dto: CreateReturnRequestDto,
  ) {
    const [order] = await this.db
      .select()
      .from(orders)
      .where(
        and(eq(orders.id, dto.orderId), eq(orders.customerId, customerId)),
      )
      .limit(1);

    if (!order) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Order not found',
        code: 'ORDER_NOT_FOUND',
      });
    }
    if (order.status !== 'delivered') {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Only delivered orders are eligible for return or exchange.',
        code: 'RETURN_NOT_ELIGIBLE',
      });
    }

    const items = await this.db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id));
    const byId = new Map(items.map((i) => [i.id, i]));

    for (const reqItem of dto.items) {
      const owned = byId.get(reqItem.orderItemId);
      if (
        !owned ||
        owned.variantId !== reqItem.variantId ||
        reqItem.qty > owned.qty
      ) {
        throw new BadRequestException({
          statusCode: 400,
          message: 'Invalid item or quantity in return request.',
          code: 'INVALID_RETURN_ITEM',
        });
      }
    }

    const [created] = await this.db
      .insert(returnRequests)
      .values({
        orderId: order.id,
        customerId,
        type: dto.type,
        reason: dto.reason,
        items: dto.items,
        status: 'requested',
      })
      .returning();

    return created;
  }

  // ================= ADMIN CUSTOMERS =================

  async listAdminCustomers(query: AdminCustomersQueryDto) {
    const conditions = [isNull(customers.deletedAt)];
    if (query.q) {
      const term = `%${query.q}%`;
      conditions.push(
        or(
          ilike(customers.name, term),
          ilike(customers.email, term),
          ilike(customers.phone, term),
        )!,
      );
    }

    const whereClause = and(...conditions);
    const [{ total }] = await this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(customers)
      .where(whereClause);

    const rows = await this.db
      .select({
        id: customers.id,
        name: customers.name,
        email: customers.email,
        phone: customers.phone,
        emailVerifiedAt: customers.emailVerifiedAt,
        preferredSize: customers.preferredSize,
        createdAt: customers.createdAt,
        orderCount: sql<number>`(select count(*)::int from ${orders} where ${orders.customerId} = ${customers.id})`,
        totalSpentPaisa: sql<number>`coalesce((select sum(${orders.grandTotal})::int from ${orders} where ${orders.customerId} = ${customers.id} and ${ne(orders.status, 'cancelled')}), 0)`,
      })
      .from(customers)
      .where(whereClause)
      .orderBy(desc(customers.createdAt))
      .limit(query.limit)
      .offset((query.page - 1) * query.limit);

    return {
      items: rows,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  async getAdminCustomerById(id: string) {
    const [customer] = await this.db
      .select({
        id: customers.id,
        name: customers.name,
        email: customers.email,
        phone: customers.phone,
        emailVerifiedAt: customers.emailVerifiedAt,
        preferredSize: customers.preferredSize,
        notificationPrefs: customers.notificationPrefs,
        createdAt: customers.createdAt,
      })
      .from(customers)
      .where(and(eq(customers.id, id), isNull(customers.deletedAt)))
      .limit(1);

    if (!customer) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Customer not found',
        code: 'CUSTOMER_NOT_FOUND',
      });
    }

    const [addresses, orderRows] = await Promise.all([
      this.db
        .select()
        .from(customerAddresses)
        .where(eq(customerAddresses.customerId, id))
        .orderBy(desc(customerAddresses.isDefault)),
      this.db
        .select()
        .from(orders)
        .where(eq(orders.customerId, id))
        .orderBy(desc(orders.createdAt)),
    ]);

    return {
      ...customer,
      addresses,
      orders: orderRows,
    };
  }
}
