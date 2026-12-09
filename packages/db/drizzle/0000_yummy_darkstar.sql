CREATE TABLE "decision_evaluations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"offer_id" uuid,
	"hunt_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"plan_version" integer DEFAULT 1 NOT NULL,
	"model_id" text NOT NULL,
	"answers_json" jsonb NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exchange_rates" (
	"currency_pair" text PRIMARY KEY NOT NULL,
	"rate" numeric(16, 8) NOT NULL,
	"source" text NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feedback_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hunt_id" uuid NOT NULL,
	"source_offer_id" uuid,
	"scope" text NOT NULL,
	"reason_code" text,
	"user_note" text,
	"decision_question" text,
	"blocked_fingerprint" text,
	"blocked_seller" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hunt_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hunt_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"model_name" text NOT NULL,
	"role" text DEFAULT 'primary' NOT NULL,
	"origin" text DEFAULT 'prompt' NOT NULL,
	"official_url" text,
	"reference_price_eur" numeric(12, 2),
	"max_budget_eur" numeric(12, 2),
	"alert_threshold" integer DEFAULT 80 NOT NULL,
	"source_queries_json" jsonb,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hunts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"user_prompt" text NOT NULL,
	"official_url" text,
	"reference_price_eur" numeric(12, 2),
	"goal_profile" text DEFAULT 'best_new_deal' NOT NULL,
	"search_depth" text DEFAULT 'focused' NOT NULL,
	"watch_unpriced_leads" boolean DEFAULT false NOT NULL,
	"patience_level" integer DEFAULT 3 NOT NULL,
	"compiled_rubric_json" jsonb,
	"plan_version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offer_price_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"offer_id" uuid NOT NULL,
	"price_eur" numeric(12, 2),
	"price_raw" numeric(14, 2),
	"currency" text,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hunt_id" uuid NOT NULL,
	"matched_target_id" uuid,
	"source_id" text NOT NULL,
	"external_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"price_raw" numeric(14, 2),
	"currency" text,
	"price_eur" numeric(12, 2),
	"is_negotiable" boolean DEFAULT false NOT NULL,
	"condition_raw" text,
	"location" text,
	"seller_json" jsonb,
	"thumbnail_url" text,
	"image_urls_json" jsonb,
	"is_deep_fetched" boolean DEFAULT false NOT NULL,
	"is_hidden_gem" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'discovered' NOT NULL,
	"model_deal_score" numeric(6, 2),
	"hunt_utility_score" numeric(6, 2),
	"score_breakdown_json" jsonb,
	"verdict_summary" text,
	"verdict_pros_json" jsonb,
	"verdict_cons_json" jsonb,
	"last_alerted_at" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_cursors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" text NOT NULL,
	"hunt_id" uuid NOT NULL,
	"cursor_key" text NOT NULL,
	"last_seen_external_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" text NOT NULL,
	"hunt_id" uuid,
	"run_type" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"cards_found" integer DEFAULT 0 NOT NULL,
	"tier0_skipped" integer DEFAULT 0 NOT NULL,
	"stage2_triaged" integer DEFAULT 0 NOT NULL,
	"stage3_inspected" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "decision_evaluations" ADD CONSTRAINT "decision_evaluations_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decision_evaluations" ADD CONSTRAINT "decision_evaluations_hunt_id_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_rules" ADD CONSTRAINT "feedback_rules_hunt_id_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_rules" ADD CONSTRAINT "feedback_rules_source_offer_id_offers_id_fk" FOREIGN KEY ("source_offer_id") REFERENCES "public"."offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hunt_targets" ADD CONSTRAINT "hunt_targets_hunt_id_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_price_history" ADD CONSTRAINT "offer_price_history_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_hunt_id_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_matched_target_id_hunt_targets_id_fk" FOREIGN KEY ("matched_target_id") REFERENCES "public"."hunt_targets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_cursors" ADD CONSTRAINT "source_cursors_hunt_id_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."hunts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_runs" ADD CONSTRAINT "source_runs_hunt_id_hunts_id_fk" FOREIGN KEY ("hunt_id") REFERENCES "public"."hunts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "decision_evaluations_offer_stage_idx" ON "decision_evaluations" USING btree ("offer_id","stage");--> statement-breakpoint
CREATE INDEX "decision_evaluations_hunt_created_idx" ON "decision_evaluations" USING btree ("hunt_id","created_at");--> statement-breakpoint
CREATE INDEX "feedback_rules_hunt_active_idx" ON "feedback_rules" USING btree ("hunt_id","active");--> statement-breakpoint
CREATE INDEX "feedback_rules_hunt_fingerprint_idx" ON "feedback_rules" USING btree ("hunt_id","blocked_fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "hunt_targets_hunt_slug_uidx" ON "hunt_targets" USING btree ("hunt_id","slug");--> statement-breakpoint
CREATE INDEX "hunt_targets_hunt_enabled_idx" ON "hunt_targets" USING btree ("hunt_id","enabled");--> statement-breakpoint
CREATE INDEX "offer_price_history_offer_recorded_idx" ON "offer_price_history" USING btree ("offer_id","recorded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "offers_hunt_source_external_uidx" ON "offers" USING btree ("hunt_id","source_id","external_id");--> statement-breakpoint
CREATE INDEX "offers_hunt_fingerprint_idx" ON "offers" USING btree ("hunt_id","fingerprint");--> statement-breakpoint
CREATE INDEX "offers_hunt_status_utility_idx" ON "offers" USING btree ("hunt_id","status","hunt_utility_score");--> statement-breakpoint
CREATE INDEX "offers_matched_target_idx" ON "offers" USING btree ("matched_target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "source_cursors_source_hunt_key_uidx" ON "source_cursors" USING btree ("source_id","hunt_id","cursor_key");--> statement-breakpoint
CREATE INDEX "source_runs_source_started_idx" ON "source_runs" USING btree ("source_id","started_at");--> statement-breakpoint
CREATE INDEX "source_runs_hunt_started_idx" ON "source_runs" USING btree ("hunt_id","started_at");