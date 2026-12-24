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
  inArray,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import { CartService } from '../cart/cart.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import {
  normalizeBdPhone,
  normalizeDeliveryZone,
  type AdminCustomerAddressDto,
  type AdminCustomerDetailDto,
  type AdminCustomerRowDto,
} from '../common/contracts.js';
import { sha256Hex } from '../common/utils/security.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import {
  customerAddresses,
  customerDismissedAddresses,
  customers,
  orderItems,
  orders,
  orderStatusHistory,
  products,
  returnRequests,
  wishlists,
} from '../db/schema/index.js';
import type { ShippingSnapshot } from '../db/schema/orders.js';
import type {
  AddWishlistDto,
  AdminCreateCustomerAddressDto,
  AdminCustomersQueryDto,
  AdminUpdateCustomerAddressDto,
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
      .where(
        and(
          eq(customerAddresses.customerId, customerId),
          eq(customerAddresses.isDeleted, false),
        ),
      )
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
          customerKey: customerId,
          label: dto.label,
          recipientName: dto.recipientName,
          phone: phoneNormalized,
          addressLine: dto.addressLine,
          area: dto.area,
          district: dto.district,
          zone: dto.zone,
          isDefault: dto.isDefault,
          source: 'manual',
          isDeleted: false,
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
      .update(customerAddresses)
      .set({ isDeleted: true, isDefault: false, updatedAt: new Date() })
      .where(
        and(
          eq(customerAddresses.id, addressId),
          eq(customerAddresses.customerId, customerId),
          eq(customerAddresses.isDeleted, false),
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

  // ================= ADMIN CUSTOMERS & ADDRESSES =================

  private safeNormalizePhone(raw?: string | null): string | null {
    if (!raw) return null;
    try {
      return normalizeBdPhone(raw);
    } catch {
      return null;
    }
  }

  private buildSnapshotSignature(snap: ShippingSnapshot): string {
    const phone =
      this.safeNormalizePhone(snap.phone) || snap.phone.trim().toLowerCase();
    return sha256Hex(
      [
        phone,
        (snap.addressLine || '').trim().toLowerCase(),
        (snap.area || '').trim().toLowerCase(),
        (snap.district || '').trim().toLowerCase(),
        snap.zone,
      ].join('|'),
    );
  }

  private formatAddressText(
    addressLine: string,
    area?: string | null,
    district?: string | null,
  ): string {
    const parts = [addressLine?.trim() || ''];
    const cleanArea = (area || '').trim();
    const cleanDistrict = (district || '').trim();
    const lowerLine = parts[0].toLowerCase();
    if (
      cleanArea &&
      cleanArea !== 'Dhaka' &&
      cleanArea !== 'Outside Dhaka' &&
      !lowerLine.includes(cleanArea.toLowerCase())
    ) {
      parts.push(cleanArea);
    }
    if (
      cleanDistrict &&
      cleanDistrict !== 'Bangladesh' &&
      cleanDistrict !== 'Outside Dhaka' &&
      !parts.join(', ').toLowerCase().includes(cleanDistrict.toLowerCase())
    ) {
      parts.push(cleanDistrict);
    }
    return parts.filter(Boolean).join(', ');
  }

  private formatDbAddressDto(
    row: typeof customerAddresses.$inferSelect,
  ): AdminCustomerAddressDto {
    const address = this.formatAddressText(
      row.addressLine,
      row.area,
      row.district,
    );
    return {
      id: row.id,
      label: row.label,
      recipientName: row.recipientName,
      recipientPhone: row.phone,
      phone: row.phone,
      address,
      addressLine: row.addressLine,
      area: row.area,
      district: row.district,
      zone: row.zone,
      zoneLabel: normalizeDeliveryZone(row.zone, row.district),
      isDefault: row.isDefault,
      source: row.source === 'order' ? 'order' : 'manual',
      createdAt: row.createdAt.toISOString(),
    };
  }

  private mergeCustomerAddresses(params: {
    dbRows: Array<typeof customerAddresses.$inferSelect>;
    orderRows: Array<typeof orders.$inferSelect>;
    dismissedSignatures: Set<string>;
  }): Array<
    AdminCustomerAddressDto & { _fullSignature?: string; _snapshot?: ShippingSnapshot }
  > {
    const list: Array<
      AdminCustomerAddressDto & { _fullSignature?: string; _snapshot?: ShippingSnapshot }
    > = [];
    const seenOrderSigs = new Set<string>();
    const seenTextKeys = new Set<string>();

    for (const row of params.dbRows) {
      if (row.isDeleted) continue;
      if (row.orderSignature) seenOrderSigs.add(row.orderSignature);
      const formatted = this.formatDbAddressDto(row);
      seenTextKeys.add(
        `${formatted.phone}|${formatted.addressLine.trim().toLowerCase()}|${formatted.zone}`,
      );
      list.push(formatted);
    }

    for (const ord of params.orderRows) {
      const snap = ord.shippingSnapshot;
      if (!snap || !snap.addressLine) continue;
      const sig = this.buildSnapshotSignature(snap);
      if (seenOrderSigs.has(sig) || params.dismissedSignatures.has(sig)) {
        continue;
      }
      const normPhone = this.safeNormalizePhone(snap.phone) || snap.phone;
      const textKey = `${normPhone}|${snap.addressLine.trim().toLowerCase()}|${snap.zone}`;
      if (seenTextKeys.has(textKey)) continue;

      seenOrderSigs.add(sig);
      seenTextKeys.add(textKey);
      const address = this.formatAddressText(
        snap.addressLine,
        snap.area,
        snap.district,
      );
      list.push({
        id: `order_${sig.slice(0, 24)}`,
        label: 'Order',
        recipientName: snap.recipientName,
        recipientPhone: normPhone,
        phone: normPhone,
        address,
        addressLine: snap.addressLine,
        area: snap.area || (snap.zone === 'inside_dhaka' ? 'Dhaka' : 'Outside Dhaka'),
        district:
          snap.district || (snap.zone === 'inside_dhaka' ? 'Dhaka' : 'Bangladesh'),
        zone: snap.zone,
        zoneLabel: normalizeDeliveryZone(snap.zone, snap.district),
        isDefault: false,
        source: 'order',
        createdAt: ord.createdAt.toISOString(),
        _fullSignature: sig,
        _snapshot: snap,
      });
    }

    list.sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      if (a.source !== b.source) return a.source === 'manual' ? -1 : 1;
      return b.createdAt.localeCompare(a.createdAt);
    });

    return list;
  }

  private async resolveCustomerContext(rawKey: string): Promise<{
    canonicalKey: string;
    customerId: string | null;
    isGuest: boolean;
    customer: typeof customers.$inferSelect | null;
    guestPhone: string | null;
    orderRows: Array<typeof orders.$inferSelect>;
    dbAddrs: Array<typeof customerAddresses.$inferSelect>;
    dismissedSignatures: Set<string>;
  }> {
    const key = decodeURIComponent(rawKey).trim();
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        key,
      );

    if (isUuid) {
      const [customer] = await this.db
        .select()
        .from(customers)
        .where(and(eq(customers.id, key), isNull(customers.deletedAt)))
        .limit(1);
      if (!customer) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Customer not found',
          code: 'CUSTOMER_NOT_FOUND',
        });
      }
      const normPhone = this.safeNormalizePhone(customer.phone);
      const orderCondition = normPhone
        ? or(
            eq(orders.customerId, customer.id),
            and(
              isNull(orders.customerId),
              eq(orders.phoneNormalized, normPhone),
            ),
          )!
        : eq(orders.customerId, customer.id);

      const [orderRows, dbAddrs, dismissed] = await Promise.all([
        this.db
          .select()
          .from(orders)
          .where(orderCondition)
          .orderBy(desc(orders.createdAt)),
        this.db
          .select()
          .from(customerAddresses)
          .where(
            and(
              eq(customerAddresses.isDeleted, false),
              or(
                eq(customerAddresses.customerId, customer.id),
                eq(customerAddresses.customerKey, customer.id),
              )!,
            ),
          )
          .orderBy(
            desc(customerAddresses.isDefault),
            desc(customerAddresses.createdAt),
          ),
        this.db
          .select({ sig: customerDismissedAddresses.addressSignature })
          .from(customerDismissedAddresses)
          .where(eq(customerDismissedAddresses.customerKey, customer.id)),
      ]);

      return {
        canonicalKey: customer.id,
        customerId: customer.id,
        isGuest: false,
        customer,
        guestPhone: normPhone,
        orderRows,
        dbAddrs,
        dismissedSignatures: new Set(dismissed.map((d) => d.sig)),
      };
    }

    const normPhone = this.safeNormalizePhone(key);
    if (!normPhone) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Customer not found',
        code: 'CUSTOMER_NOT_FOUND',
      });
    }

    const [matchingCustomer] = await this.db
      .select()
      .from(customers)
      .where(
        and(eq(customers.phone, normPhone), isNull(customers.deletedAt)),
      )
      .limit(1);

    if (matchingCustomer) {
      return this.resolveCustomerContext(matchingCustomer.id);
    }

    const [orderRows, dbAddrs, dismissed] = await Promise.all([
      this.db
        .select()
        .from(orders)
        .where(eq(orders.phoneNormalized, normPhone))
        .orderBy(desc(orders.createdAt)),
      this.db
        .select()
        .from(customerAddresses)
        .where(
          and(
            eq(customerAddresses.isDeleted, false),
            eq(customerAddresses.customerKey, normPhone),
          ),
        )
        .orderBy(
          desc(customerAddresses.isDefault),
          desc(customerAddresses.createdAt),
        ),
      this.db
        .select({ sig: customerDismissedAddresses.addressSignature })
        .from(customerDismissedAddresses)
        .where(eq(customerDismissedAddresses.customerKey, normPhone)),
    ]);

    if (orderRows.length === 0 && dbAddrs.length === 0) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Customer not found',
        code: 'CUSTOMER_NOT_FOUND',
      });
    }

    return {
      canonicalKey: normPhone,
      customerId: null as string | null,
      isGuest: true,
      customer: null as typeof customers.$inferSelect | null,
      guestPhone: normPhone,
      orderRows,
      dbAddrs,
      dismissedSignatures: new Set(dismissed.map((d) => d.sig)),
    };
  }

  async listAdminCustomers(query: AdminCustomersQueryDto) {
    const [customerRows, allOrders, allAddresses, allDismissed] =
      await Promise.all([
        this.db
          .select()
          .from(customers)
          .where(isNull(customers.deletedAt))
          .orderBy(desc(customers.createdAt)),
        this.db.select().from(orders).orderBy(desc(orders.createdAt)),
        this.db
          .select()
          .from(customerAddresses)
          .where(eq(customerAddresses.isDeleted, false))
          .orderBy(
            desc(customerAddresses.isDefault),
            desc(customerAddresses.createdAt),
          ),
        this.db.select().from(customerDismissedAddresses),
      ]);

    const registeredPhoneToId = new Map<string, string>();
    for (const c of customerRows) {
      const p = this.safeNormalizePhone(c.phone);
      if (p && !registeredPhoneToId.has(p)) {
        registeredPhoneToId.set(p, c.id);
      }
    }

    const ordersByKey = new Map<string, Array<typeof orders.$inferSelect>>();
    const guestPhonesSeen = new Map<
      string,
      {
        name: string;
        phone: string;
        firstOrderAt: Date;
        latestOrderAt: Date;
      }
    >();

    for (const ord of allOrders) {
      const ownerKey =
        ord.customerId ||
        registeredPhoneToId.get(ord.phoneNormalized) ||
        ord.phoneNormalized;
      const list = ordersByKey.get(ownerKey) ?? [];
      list.push(ord);
      ordersByKey.set(ownerKey, list);

      if (!ord.customerId && !registeredPhoneToId.has(ord.phoneNormalized)) {
        const existing = guestPhonesSeen.get(ord.phoneNormalized);
        if (!existing) {
          guestPhonesSeen.set(ord.phoneNormalized, {
            name: ord.shippingSnapshot?.recipientName || 'Guest Customer',
            phone: ord.phoneNormalized,
            firstOrderAt: ord.createdAt,
            latestOrderAt: ord.createdAt,
          });
        } else {
          if (ord.createdAt < existing.firstOrderAt) {
            existing.firstOrderAt = ord.createdAt;
          }
          if (ord.createdAt > existing.latestOrderAt) {
            existing.latestOrderAt = ord.createdAt;
            if (ord.shippingSnapshot?.recipientName) {
              existing.name = ord.shippingSnapshot.recipientName;
            }
          }
        }
      }
    }

    const addressesByKey = new Map<
      string,
      Array<typeof customerAddresses.$inferSelect>
    >();
    for (const addr of allAddresses) {
      const key = addr.customerId || addr.customerKey;
      if (!key) continue;
      const list = addressesByKey.get(key) ?? [];
      list.push(addr);
      addressesByKey.set(key, list);
    }

    const dismissedByKey = new Map<string, Set<string>>();
    for (const d of allDismissed) {
      const set = dismissedByKey.get(d.customerKey) ?? new Set<string>();
      set.add(d.addressSignature);
      dismissedByKey.set(d.customerKey, set);
    }

    const combined: AdminCustomerRowDto[] = [];

    for (const c of customerRows) {
      const cOrders = ordersByKey.get(c.id) ?? [];
      const merged = this.mergeCustomerAddresses({
        dbRows: addressesByKey.get(c.id) ?? [],
        orderRows: cOrders,
        dismissedSignatures: dismissedByKey.get(c.id) ?? new Set<string>(),
      }).map(({ _fullSignature: _s, _snapshot: _sn, ...rest }) => rest);

      const deliveredCount = cOrders.filter(
        (o) => o.status === 'delivered',
      ).length;
      const returnedCount = cOrders.filter(
        (o) => o.status === 'returned' || o.status === 'delivery_failed',
      ).length;
      const totalSpentPaisa = cOrders
        .filter((o) => o.status !== 'cancelled' && o.status !== 'returned')
        .reduce((sum, o) => sum + o.grandTotal, 0);

      combined.push({
        id: c.id,
        customerKey: c.id,
        isGuest: false,
        name: c.name,
        email: c.email,
        phone: c.phone || cOrders[0]?.phoneNormalized || null,
        emailVerifiedAt: c.emailVerifiedAt
          ? c.emailVerifiedAt.toISOString()
          : null,
        preferredSize: c.preferredSize,
        createdAt: c.createdAt.toISOString(),
        orderCount: cOrders.length,
        deliveredCount,
        returnedCount,
        totalSpentPaisa,
        addressCount: merged.length,
        defaultAddress: merged[0] ?? null,
        addresses: merged,
      });
    }

    for (const [phone, guest] of guestPhonesSeen.entries()) {
      const gOrders = ordersByKey.get(phone) ?? [];
      const merged = this.mergeCustomerAddresses({
        dbRows: addressesByKey.get(phone) ?? [],
        orderRows: gOrders,
        dismissedSignatures: dismissedByKey.get(phone) ?? new Set<string>(),
      }).map(({ _fullSignature: _s, _snapshot: _sn, ...rest }) => rest);

      const deliveredCount = gOrders.filter(
        (o) => o.status === 'delivered',
      ).length;
      const returnedCount = gOrders.filter(
        (o) => o.status === 'returned' || o.status === 'delivery_failed',
      ).length;
      const totalSpentPaisa = gOrders
        .filter((o) => o.status !== 'cancelled' && o.status !== 'returned')
        .reduce((sum, o) => sum + o.grandTotal, 0);

      combined.push({
        id: phone,
        customerKey: phone,
        isGuest: true,
        name: guest.name,
        email: '',
        phone: guest.phone,
        emailVerifiedAt: null,
        preferredSize: null,
        createdAt: guest.firstOrderAt.toISOString(),
        orderCount: gOrders.length,
        deliveredCount,
        returnedCount,
        totalSpentPaisa,
        addressCount: merged.length,
        defaultAddress: merged[0] ?? null,
        addresses: merged,
      });
    }

    const qLower = query.q?.trim().toLowerCase() || '';
    const filtered = qLower
      ? combined.filter(
          (row) =>
            row.name.toLowerCase().includes(qLower) ||
            row.email.toLowerCase().includes(qLower) ||
            (row.phone || '').toLowerCase().includes(qLower) ||
            row.addresses.some((a) =>
              `${a.address} ${a.label} ${a.recipientName} ${a.phone}`
                .toLowerCase()
                .includes(qLower),
            ),
        )
      : combined;

    filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const total = filtered.length;
    const start = (query.page - 1) * query.limit;
    const items = filtered.slice(start, start + query.limit);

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

  async getAdminCustomerById(rawKey: string): Promise<AdminCustomerDetailDto> {
    const ctx = await this.resolveCustomerContext(rawKey);
    const merged = this.mergeCustomerAddresses({
      dbRows: ctx.dbAddrs,
      orderRows: ctx.orderRows,
      dismissedSignatures: ctx.dismissedSignatures,
    }).map(({ _fullSignature: _s, _snapshot: _sn, ...rest }) => rest);

    if (ctx.customer) {
      return {
        id: ctx.customer.id,
        customerKey: ctx.canonicalKey,
        isGuest: false,
        name: ctx.customer.name,
        email: ctx.customer.email,
        phone: ctx.customer.phone || ctx.orderRows[0]?.phoneNormalized || null,
        emailVerifiedAt: ctx.customer.emailVerifiedAt
          ? ctx.customer.emailVerifiedAt.toISOString()
          : null,
        preferredSize: ctx.customer.preferredSize,
        notificationPrefs: ctx.customer.notificationPrefs,
        createdAt: ctx.customer.createdAt.toISOString(),
        addressCount: merged.length,
        addresses: merged,
        orders: ctx.orderRows,
      };
    }

    const latestOrder = ctx.orderRows[0];
    const earliestOrder = ctx.orderRows[ctx.orderRows.length - 1];
    return {
      id: ctx.canonicalKey,
      customerKey: ctx.canonicalKey,
      isGuest: true,
      name:
        latestOrder?.shippingSnapshot?.recipientName || 'Guest Customer',
      email: '',
      phone: ctx.guestPhone,
      emailVerifiedAt: null,
      preferredSize: null,
      notificationPrefs: {
        orderEmail: false,
        promoEmail: false,
        smsUpdates: false,
      },
      createdAt: (earliestOrder?.createdAt ?? new Date()).toISOString(),
      addressCount: merged.length,
      addresses: merged,
      orders: ctx.orderRows,
    };
  }

  async createAdminCustomerAddress(
    rawKey: string,
    dto: AdminCreateCustomerAddressDto,
  ): Promise<AdminCustomerAddressDto> {
    const ctx = await this.resolveCustomerContext(rawKey);
    const rawPhone = dto.recipientPhone || dto.phone || '';
    let phoneNormalized: string;
    try {
      phoneNormalized = normalizeBdPhone(rawPhone);
    } catch {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Please enter a valid Bangladesh mobile number (01XXXXXXXXX).',
        code: 'INVALID_PHONE',
      });
    }

    const line = (dto.address || dto.addressLine || '').trim();
    const zone = dto.zone;
    const area =
      dto.area?.trim() ||
      (zone === 'inside_dhaka' ? 'Dhaka' : 'Outside Dhaka');
    const district =
      dto.district?.trim() ||
      (zone === 'inside_dhaka' ? 'Dhaka' : 'Bangladesh');

    const created = await this.db.transaction(async (tx) => {
      if (dto.isDefault) {
        const keyFilter = ctx.customerId
          ? or(
              eq(customerAddresses.customerId, ctx.customerId),
              eq(customerAddresses.customerKey, ctx.canonicalKey),
            )!
          : eq(customerAddresses.customerKey, ctx.canonicalKey);
        await tx
          .update(customerAddresses)
          .set({ isDefault: false, updatedAt: new Date() })
          .where(and(keyFilter, eq(customerAddresses.isDeleted, false)));
      }

      const [row] = await tx
        .insert(customerAddresses)
        .values({
          customerId: ctx.customerId,
          customerKey: ctx.canonicalKey,
          label: dto.label,
          recipientName: dto.recipientName,
          phone: phoneNormalized,
          addressLine: line,
          area,
          district,
          zone,
          isDefault: dto.isDefault,
          source: 'manual',
          isDeleted: false,
        })
        .returning();
      return row;
    });

    return this.formatDbAddressDto(created);
  }

  async updateAdminCustomerAddress(
    rawKey: string,
    addressId: string,
    dto: AdminUpdateCustomerAddressDto,
  ): Promise<AdminCustomerAddressDto> {
    const ctx = await this.resolveCustomerContext(rawKey);
    const keyFilter = ctx.customerId
      ? or(
          eq(customerAddresses.customerId, ctx.customerId),
          eq(customerAddresses.customerKey, ctx.canonicalKey),
        )!
      : eq(customerAddresses.customerKey, ctx.canonicalKey);

    let normalizedPhone: string | undefined;
    const rawPhone = dto.recipientPhone ?? dto.phone;
    if (rawPhone !== undefined) {
      try {
        normalizedPhone = normalizeBdPhone(rawPhone);
      } catch {
        throw new BadRequestException({
          statusCode: 400,
          message:
            'Please enter a valid Bangladesh mobile number (01XXXXXXXXX).',
          code: 'INVALID_PHONE',
        });
      }
    }

    if (addressId.startsWith('order_')) {
      const merged = this.mergeCustomerAddresses({
        dbRows: ctx.dbAddrs,
        orderRows: ctx.orderRows,
        dismissedSignatures: ctx.dismissedSignatures,
      });
      const target = merged.find((a) => a.id === addressId);
      if (!target || !target._fullSignature) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Address not found',
          code: 'ADDRESS_NOT_FOUND',
        });
      }

      const zone = dto.zone ?? target.zone;
      const inserted = await this.db.transaction(async (tx) => {
        if (dto.isDefault) {
          await tx
            .update(customerAddresses)
            .set({ isDefault: false, updatedAt: new Date() })
            .where(and(keyFilter, eq(customerAddresses.isDeleted, false)));
        }

        const [row] = await tx
          .insert(customerAddresses)
          .values({
            customerId: ctx.customerId,
            customerKey: ctx.canonicalKey,
            label: dto.label ?? 'Saved',
            recipientName: dto.recipientName ?? target.recipientName,
            phone: normalizedPhone ?? target.phone,
            addressLine:
              dto.address?.trim() ??
              dto.addressLine?.trim() ??
              target.addressLine,
            area:
              dto.area?.trim() ??
              (dto.zone
                ? zone === 'inside_dhaka'
                  ? 'Dhaka'
                  : 'Outside Dhaka'
                : target.area),
            district:
              dto.district?.trim() ??
              (dto.zone
                ? zone === 'inside_dhaka'
                  ? 'Dhaka'
                  : 'Bangladesh'
                : target.district),
            zone,
            isDefault: Boolean(dto.isDefault),
            source: 'order',
            orderSignature: target._fullSignature,
            isDeleted: false,
          })
          .returning();
        return row;
      });

      return this.formatDbAddressDto(inserted);
    }

    const updated = await this.db.transaction(async (tx) => {
      if (dto.isDefault) {
        await tx
          .update(customerAddresses)
          .set({ isDefault: false, updatedAt: new Date() })
          .where(and(keyFilter, eq(customerAddresses.isDeleted, false)));
      }

      const patch: Partial<typeof customerAddresses.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (dto.label !== undefined) patch.label = dto.label;
      if (dto.recipientName !== undefined) {
        patch.recipientName = dto.recipientName;
      }
      if (normalizedPhone !== undefined) patch.phone = normalizedPhone;
      if (dto.address !== undefined || dto.addressLine !== undefined) {
        patch.addressLine = (dto.address ?? dto.addressLine ?? '').trim();
      }
      if (dto.zone !== undefined) {
        patch.zone = dto.zone;
        if (dto.area === undefined) {
          patch.area = dto.zone === 'inside_dhaka' ? 'Dhaka' : 'Outside Dhaka';
        }
        if (dto.district === undefined) {
          patch.district =
            dto.zone === 'inside_dhaka' ? 'Dhaka' : 'Bangladesh';
        }
      }
      if (dto.area !== undefined) patch.area = dto.area;
      if (dto.district !== undefined) patch.district = dto.district;
      if (dto.isDefault !== undefined) patch.isDefault = dto.isDefault;

      const [row] = await tx
        .update(customerAddresses)
        .set(patch)
        .where(
          and(
            eq(customerAddresses.id, addressId),
            keyFilter,
            eq(customerAddresses.isDeleted, false),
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
    return this.formatDbAddressDto(updated);
  }

  async deleteAdminCustomerAddress(
    rawKey: string,
    addressId: string,
    adminId: string,
  ): Promise<{ deleted: true; id: string }> {
    const ctx = await this.resolveCustomerContext(rawKey);
    const keyFilter = ctx.customerId
      ? or(
          eq(customerAddresses.customerId, ctx.customerId),
          eq(customerAddresses.customerKey, ctx.canonicalKey),
        )!
      : eq(customerAddresses.customerKey, ctx.canonicalKey);

    if (addressId.startsWith('order_')) {
      const merged = this.mergeCustomerAddresses({
        dbRows: ctx.dbAddrs,
        orderRows: ctx.orderRows,
        dismissedSignatures: ctx.dismissedSignatures,
      });
      const target = merged.find((a) => a.id === addressId);
      if (!target || !target._fullSignature) {
        throw new NotFoundException({
          statusCode: 404,
          message: 'Address not found',
          code: 'ADDRESS_NOT_FOUND',
        });
      }

      await this.db
        .insert(customerDismissedAddresses)
        .values({
          customerKey: ctx.canonicalKey,
          addressSignature: target._fullSignature,
          dismissedBy: adminId,
        })
        .onConflictDoNothing();

      return { deleted: true, id: addressId };
    }

    const removed = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(customerAddresses)
        .set({ isDeleted: true, isDefault: false, updatedAt: new Date() })
        .where(
          and(
            eq(customerAddresses.id, addressId),
            keyFilter,
            eq(customerAddresses.isDeleted, false),
          ),
        )
        .returning();

      if (!row) return null;

      if (row.orderSignature) {
        await tx
          .insert(customerDismissedAddresses)
          .values({
            customerKey: ctx.canonicalKey,
            addressSignature: row.orderSignature,
            dismissedBy: adminId,
          })
          .onConflictDoNothing();
      }

      if (row.isDefault) {
        const [replacement] = await tx
          .select({ id: customerAddresses.id })
          .from(customerAddresses)
          .where(and(keyFilter, eq(customerAddresses.isDeleted, false)))
          .orderBy(desc(customerAddresses.createdAt))
          .limit(1);

        if (replacement) {
          await tx
            .update(customerAddresses)
            .set({ isDefault: true, updatedAt: new Date() })
            .where(eq(customerAddresses.id, replacement.id));
        }
      }

      return row;
    });

    if (!removed) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Address not found',
        code: 'ADDRESS_NOT_FOUND',
      });
    }

    return { deleted: true, id: removed.id };
  }
}
