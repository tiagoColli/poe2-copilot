ALTER TABLE "conversations" ADD COLUMN "compaction_summary" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "compacted_through_message_id" uuid;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "compacted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_compacted_through_message_id_messages_id_fk" FOREIGN KEY ("compacted_through_message_id") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;