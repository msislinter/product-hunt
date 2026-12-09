ALTER TABLE "hunt_targets" ADD COLUMN "eu_benchmark_json" jsonb DEFAULT 'null'::jsonb;--> statement-breakpoint
ALTER TABLE "hunts" ADD COLUMN "eu_benchmark_json" jsonb DEFAULT 'null'::jsonb;