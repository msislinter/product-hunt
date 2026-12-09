ALTER TABLE "hunts" ADD COLUMN "seller_preference" text DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "seller_type" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "has_stale_price_warning" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "clone_group_id" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "is_clone_representative" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "last_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "expired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "expired_reason" text;--> statement-breakpoint
CREATE INDEX "offers_hunt_clone_group_idx" ON "offers" USING btree ("hunt_id","clone_group_id");