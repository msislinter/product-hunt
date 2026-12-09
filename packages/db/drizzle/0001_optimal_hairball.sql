ALTER TABLE "feedback_rules" ADD COLUMN "blocked_photo_hash" text;--> statement-breakpoint
ALTER TABLE "offers" ADD COLUMN "photo_hash" text;--> statement-breakpoint
ALTER TABLE "source_runs" ADD COLUMN "query_stats_json" jsonb;--> statement-breakpoint
CREATE INDEX "offers_hunt_photo_hash_idx" ON "offers" USING btree ("hunt_id","photo_hash");