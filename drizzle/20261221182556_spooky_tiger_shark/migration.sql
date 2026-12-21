ALTER TYPE "homepage_section_key" ADD VALUE 'collection_banner' BEFORE 'story';--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "lead_name" text;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "lead_email" text;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "lead_phone" text;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "marketing_consent" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "converted_order_id" uuid;