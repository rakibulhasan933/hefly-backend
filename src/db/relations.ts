import { defineRelations } from 'drizzle-orm';
import * as schema from './schema/index.js';

export const relations = defineRelations(schema, (r) => ({
  categories: {
    products: r.many.products(),
  },
  products: {
    category: r.one.categories({
      from: r.products.categoryId,
      to: r.categories.id,
    }),
    images: r.many.productImages(),
    variants: r.many.productVariants(),
    reviews: r.many.reviews(),
  },
  productImages: {
    product: r.one.products({
      from: r.productImages.productId,
      to: r.products.id,
    }),
  },
  productVariants: {
    product: r.one.products({
      from: r.productVariants.productId,
      to: r.products.id,
    }),
    stockMovements: r.many.stockMovements(),
  },
  stockMovements: {
    variant: r.one.productVariants({
      from: r.stockMovements.variantId,
      to: r.productVariants.id,
    }),
  },
  customers: {
    addresses: r.many.customerAddresses(),
    orders: r.many.orders(),
    wishlists: r.many.wishlists(),
    reviews: r.many.reviews(),
    returnRequests: r.many.returnRequests(),
  },
  customerAddresses: {
    customer: r.one.customers({
      from: r.customerAddresses.customerId,
      to: r.customers.id,
    }),
  },
  carts: {
    customer: r.one.customers({
      from: r.carts.customerId,
      to: r.customers.id,
    }),
    items: r.many.cartItems(),
  },
  cartItems: {
    cart: r.one.carts({
      from: r.cartItems.cartId,
      to: r.carts.id,
    }),
    variant: r.one.productVariants({
      from: r.cartItems.variantId,
      to: r.productVariants.id,
    }),
  },
  orders: {
    customer: r.one.customers({
      from: r.orders.customerId,
      to: r.customers.id,
    }),
    coupon: r.one.coupons({
      from: r.orders.couponId,
      to: r.coupons.id,
    }),
    items: r.many.orderItems(),
    statusHistory: r.many.orderStatusHistory(),
    payments: r.many.payments(),
    returnRequests: r.many.returnRequests(),
    exchangeNotes: r.many.exchangeNotes(),
    refundVouchers: r.many.refundVouchers(),
  },
  exchangeNotes: {
    order: r.one.orders({
      from: r.exchangeNotes.orderId,
      to: r.orders.id,
    }),
  },
  refundVouchers: {
    order: r.one.orders({
      from: r.refundVouchers.orderId,
      to: r.orders.id,
    }),
  },
  orderItems: {
    order: r.one.orders({
      from: r.orderItems.orderId,
      to: r.orders.id,
    }),
    product: r.one.products({
      from: r.orderItems.productId,
      to: r.products.id,
    }),
    variant: r.one.productVariants({
      from: r.orderItems.variantId,
      to: r.productVariants.id,
    }),
  },
  orderStatusHistory: {
    order: r.one.orders({
      from: r.orderStatusHistory.orderId,
      to: r.orders.id,
    }),
  },
  payments: {
    order: r.one.orders({
      from: r.payments.orderId,
      to: r.orders.id,
    }),
  },
  reviews: {
    product: r.one.products({
      from: r.reviews.productId,
      to: r.products.id,
    }),
    customer: r.one.customers({
      from: r.reviews.customerId,
      to: r.customers.id,
    }),
    order: r.one.orders({
      from: r.reviews.orderId,
      to: r.orders.id,
    }),
  },
  returnRequests: {
    order: r.one.orders({
      from: r.returnRequests.orderId,
      to: r.orders.id,
    }),
    customer: r.one.customers({
      from: r.returnRequests.customerId,
      to: r.customers.id,
    }),
  },
  wishlists: {
    customer: r.one.customers({
      from: r.wishlists.customerId,
      to: r.customers.id,
    }),
    product: r.one.products({
      from: r.wishlists.productId,
      to: r.products.id,
    }),
  },
}));
