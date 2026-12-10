CREATE TABLE "memory_reviews" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"covered_until" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'retry' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reviewed_at" timestamp with time zone,
	"told_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_reviews_conversationId_coveredUntil_unique" UNIQUE("conversation_id","covered_until"),
	CONSTRAINT "memory_reviews_status_check" CHECK ("memory_reviews"."status" in ('retry', 'done', 'failed')),
	CONSTRAINT "memory_reviews_changes_check" CHECK (jsonb_typeof("memory_reviews"."changes") = 'array')
);
--> statement-breakpoint
ALTER TABLE "memory_reviews" ADD CONSTRAINT "memory_reviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_reviews" ADD CONSTRAINT "memory_reviews_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;