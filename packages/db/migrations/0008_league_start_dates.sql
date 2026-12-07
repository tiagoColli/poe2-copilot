ALTER TABLE "leagues" ADD COLUMN "hardcore" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "leagues" ADD COLUMN "starts_at_estimated" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "leagues" ADD COLUMN "last_seen_at" timestamp with time zone;