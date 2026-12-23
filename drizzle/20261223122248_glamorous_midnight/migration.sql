ALTER TABLE "orders" ADD COLUMN "courier_name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_mode" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_tracking_code" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "courier_note" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "dispatched_at" timestamp with time zone;