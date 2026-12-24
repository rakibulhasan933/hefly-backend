ALTER TYPE "security_event_type" ADD VALUE 'admin_password_reset';--> statement-breakpoint
ALTER TYPE "security_event_type" ADD VALUE 'admin_password_changed';--> statement-breakpoint
CREATE TABLE "admin_password_reset_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"admin_user_id" uuid NOT NULL,
	"token_hash" text NOT NULL UNIQUE,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "admin_password_reset_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_dismissed_addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"customer_key" text NOT NULL,
	"address_signature" text NOT NULL,
	"dismissed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customer_dismissed_addresses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_addresses" ADD COLUMN "customer_key" text;--> statement-breakpoint
ALTER TABLE "customer_addresses" ADD COLUMN "source" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_addresses" ADD COLUMN "order_signature" text;--> statement-breakpoint
ALTER TABLE "customer_addresses" ADD COLUMN "is_deleted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_addresses" ALTER COLUMN "customer_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_addresses" ALTER COLUMN "area" SET DEFAULT 'Dhaka';--> statement-breakpoint
CREATE INDEX "admin_pw_reset_tokens_user_idx" ON "admin_password_reset_tokens" ("admin_user_id");--> statement-breakpoint
CREATE INDEX "admin_pw_reset_tokens_expires_idx" ON "admin_password_reset_tokens" ("expires_at");--> statement-breakpoint
CREATE INDEX "customer_addresses_key_idx" ON "customer_addresses" ("customer_key","is_deleted");--> statement-breakpoint
CREATE INDEX "customer_dismissed_key_idx" ON "customer_dismissed_addresses" ("customer_key");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_dismissed_sig_uidx" ON "customer_dismissed_addresses" ("customer_key","address_signature");--> statement-breakpoint
ALTER TABLE "admin_password_reset_tokens" ADD CONSTRAINT "admin_password_reset_tokens_admin_user_id_admin_users_id_fkey" FOREIGN KEY ("admin_user_id") REFERENCES "admin_users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_dismissed_addresses" ADD CONSTRAINT "customer_dismissed_addresses_dismissed_by_admin_users_id_fkey" FOREIGN KEY ("dismissed_by") REFERENCES "admin_users"("id") ON DELETE SET NULL;