CREATE TABLE "message_reports" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"comment" text,
	"snapshot" jsonb NOT NULL,
	"eval_case_id" text,
	"eval_marked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_reports_userId_messageId_unique" UNIQUE("user_id","message_id"),
	CONSTRAINT "message_reports_snapshot_check" CHECK (jsonb_typeof("message_reports"."snapshot") = 'object'),
	CONSTRAINT "message_reports_eval_case_id_check" CHECK ("message_reports"."eval_case_id" is null or "message_reports"."eval_case_id" ~ '^[a-z0-9][a-z0-9._:-]{0,63}$')
);
--> statement-breakpoint
ALTER TABLE "message_reports" ADD CONSTRAINT "message_reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_reports_created_at_index" ON "message_reports" USING btree ("created_at");