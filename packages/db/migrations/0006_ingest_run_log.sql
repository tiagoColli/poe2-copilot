CREATE TABLE "ingest_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"run_id" uuid NOT NULL,
	"time" timestamp with time zone NOT NULL,
	"level" text NOT NULL,
	"step" text NOT NULL,
	"message" text NOT NULL,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ingest_events_level_check" CHECK ("ingest_events"."level" in ('debug', 'info', 'warn', 'error'))
);
--> statement-breakpoint
CREATE TABLE "ingest_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"parent_run_id" uuid,
	"job_id" uuid,
	"job" text NOT NULL,
	"source" text,
	"dataset" text,
	"trigger" text NOT NULL,
	"started_by" text,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text NOT NULL,
	"attempt" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"fetched" integer DEFAULT 0 NOT NULL,
	"upserted" integer DEFAULT 0 NOT NULL,
	"deleted" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"source_version" text,
	"raw_hash" text,
	"cost" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ingest_runs_jobId_unique" UNIQUE("job_id"),
	CONSTRAINT "ingest_runs_parentRunId_dataset_unique" UNIQUE("parent_run_id","dataset"),
	CONSTRAINT "ingest_runs_trigger_check" CHECK ("ingest_runs"."trigger" in ('cron', 'admin', 'cli', 'tool')),
	CONSTRAINT "ingest_runs_status_check" CHECK ("ingest_runs"."status" in ('running', 'succeeded', 'failed', 'expired')),
	CONSTRAINT "ingest_runs_source_check" CHECK ("ingest_runs"."source" <> ''),
	CONSTRAINT "ingest_runs_dataset_check" CHECK ("ingest_runs"."dataset" <> ''),
	CONSTRAINT "ingest_runs_child_dataset_check" CHECK ("ingest_runs"."parent_run_id" is null or "ingest_runs"."dataset" is not null),
	CONSTRAINT "ingest_runs_top_job_id_check" CHECK ("ingest_runs"."parent_run_id" is not null or "ingest_runs"."job_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "ingest_events" ADD CONSTRAINT "ingest_events_run_id_ingest_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ingest_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingest_runs" ADD CONSTRAINT "ingest_runs_parent_run_id_ingest_runs_id_fk" FOREIGN KEY ("parent_run_id") REFERENCES "public"."ingest_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingest_events_run_id_time_id_index" ON "ingest_events" USING btree ("run_id","time","id");--> statement-breakpoint
CREATE INDEX "ingest_events_time_index" ON "ingest_events" USING btree ("time");--> statement-breakpoint
CREATE INDEX "ingest_runs_key_index" ON "ingest_runs" USING btree ("job",coalesce("source", ''),coalesce("dataset", ''),"started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ingest_runs_started_at_index" ON "ingest_runs" USING btree ("started_at");