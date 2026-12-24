CREATE TYPE "exchange_note_status" AS ENUM('open', 'in_transit', 'completed', 'cancelled');--> statement-breakpoint
CREATE TYPE "order_source" AS ENUM('website', 'facebook', 'whatsapp', 'instagram', 'phone', 'walkin');--> statement-breakpoint
CREATE TYPE "purchase_order_status" AS ENUM('draft', 'sent', 'received', 'cancelled');--> statement-breakpoint
CREATE TYPE "refund_voucher_method" AS ENUM('bkash', 'nagad', 'rocket', 'bank', 'cash');--> statement-breakpoint
CREATE TYPE "refund_voucher_status" AS ENUM('issued', 'void');--> statement-breakpoint
CREATE TYPE "review_source" AS ENUM('website', 'facebook', 'instagram', 'whatsapp', 'store');--> statement-breakpoint
ALTER TYPE "review_status" ADD VALUE 'published';--> statement-breakpoint
ALTER TYPE "review_status" ADD VALUE 'hidden';--> statement-breakpoint
CREATE SEQUENCE "public"."exchange_note_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1001 CACHE 1;--> statement-breakpoint
CREATE SEQUENCE "public"."purchase_order_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1001 CACHE 1;--> statement-breakpoint
CREATE SEQUENCE "public"."refund_voucher_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1001 CACHE 1;--> statement-breakpoint
CREATE TABLE "exchange_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"note_number" text DEFAULT 'EX-' || to_char(now() AT TIME ZONE 'Asia/Dhaka', 'YYYY') || '-' || lpad(nextval('exchange_note_seq')::text, 4, '0') NOT NULL UNIQUE,
	"order_id" uuid NOT NULL,
	"type" "return_type" DEFAULT 'exchange'::"return_type" NOT NULL,
	"reason" text NOT NULL,
	"returned_items" jsonb NOT NULL,
	"replacement_items" jsonb DEFAULT '[]' NOT NULL,
	"extra_delivery_fee" integer DEFAULT 0 NOT NULL,
	"adjustment_amount" integer DEFAULT 0 NOT NULL,
	"net_difference" integer DEFAULT 0 NOT NULL,
	"status" "exchange_note_status" DEFAULT 'open'::"exchange_note_status" NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "exchange_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "purchase_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"po_number" text DEFAULT 'PO-' || to_char(now() AT TIME ZONE 'Asia/Dhaka', 'YYYY') || '-' || lpad(nextval('purchase_order_seq')::text, 4, '0') NOT NULL UNIQUE,
	"supplier_name" text NOT NULL,
	"supplier_phone" text,
	"supplier_address" text,
	"expected_date" timestamp with time zone,
	"items" jsonb NOT NULL,
	"subtotal" integer DEFAULT 0 NOT NULL,
	"shipping_cost" integer DEFAULT 0 NOT NULL,
	"grand_total" integer DEFAULT 0 NOT NULL,
	"terms" text,
	"note" text,
	"status" "purchase_order_status" DEFAULT 'draft'::"purchase_order_status" NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "purchase_orders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "refund_vouchers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"voucher_number" text DEFAULT 'RV-' || to_char(now() AT TIME ZONE 'Asia/Dhaka', 'YYYY') || '-' || lpad(nextval('refund_voucher_seq')::text, 4, '0') NOT NULL UNIQUE,
	"order_id" uuid NOT NULL,
	"method" "refund_voucher_method" NOT NULL,
	"account_ref" text NOT NULL,
	"transaction_id" text,
	"amount" integer NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"issued_by" uuid,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "refund_voucher_status" DEFAULT 'issued'::"refund_voucher_status" NOT NULL
);
--> statement-breakpoint
ALTER TABLE "refund_vouchers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "order_source" "order_source" DEFAULT 'website'::"order_source" NOT NULL;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN "source" "review_source" DEFAULT 'website'::"review_source" NOT NULL;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN "customer_city" text;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN "image_urls" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN "is_pinned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN "reviewed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "reviews" ALTER COLUMN "customer_id" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "exchange_notes_order_idx" ON "exchange_notes" ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "purchase_orders_status_created_idx" ON "purchase_orders" ("status","created_at");--> statement-breakpoint
CREATE INDEX "refund_vouchers_order_idx" ON "refund_vouchers" ("order_id","issued_at");--> statement-breakpoint
CREATE INDEX "refund_vouchers_issued_at_idx" ON "refund_vouchers" ("issued_at");--> statement-breakpoint
CREATE INDEX "reviews_pinned_idx" ON "reviews" ("is_pinned","status","reviewed_at");--> statement-breakpoint
ALTER TABLE "exchange_notes" ADD CONSTRAINT "exchange_notes_order_id_orders_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "exchange_notes" ADD CONSTRAINT "exchange_notes_created_by_admin_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "admin_users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_created_by_admin_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "admin_users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "refund_vouchers" ADD CONSTRAINT "refund_vouchers_order_id_orders_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "refund_vouchers" ADD CONSTRAINT "refund_vouchers_issued_by_admin_users_id_fkey" FOREIGN KEY ("issued_by") REFERENCES "admin_users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "reviews" DROP CONSTRAINT "reviews_customer_id_customers_id_fkey", ADD CONSTRAINT "reviews_customer_id_customers_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL;