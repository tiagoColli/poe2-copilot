ALTER TABLE "ingest_runs" DROP CONSTRAINT "ingest_runs_status_check";--> statement-breakpoint
ALTER TABLE "ingest_runs" ADD COLUMN "run_key" text;--> statement-breakpoint
CREATE INDEX "ingest_runs_open_index" ON "ingest_runs" USING btree (coalesce("source", ''),coalesce("dataset", ''),"job",coalesce("run_key", '')) WHERE "ingest_runs"."parent_run_id" is null and "ingest_runs"."status" <> 'succeeded';--> statement-breakpoint
ALTER TABLE "ingest_runs" ADD CONSTRAINT "ingest_runs_run_key_check" CHECK ("ingest_runs"."run_key" <> '');--> statement-breakpoint
ALTER TABLE "ingest_runs" ADD CONSTRAINT "ingest_runs_status_check" CHECK ("ingest_runs"."status" in ('queued', 'running', 'succeeded', 'failed', 'expired'));