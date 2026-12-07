CREATE TABLE "doc_chunks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"doc_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"heading_path" text NOT NULL,
	"text" text NOT NULL,
	"language" text,
	"search" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector(case "language" when 'en' then 'english'::regconfig when 'pt' then 'portuguese'::regconfig else 'simple'::regconfig end, "heading_path"), 'A') || setweight(to_tsvector(case "language" when 'en' then 'english'::regconfig when 'pt' then 'portuguese'::regconfig else 'simple'::regconfig end, "text"), 'B')) STORED NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doc_chunks_docId_ordinal_unique" UNIQUE("doc_id","ordinal"),
	CONSTRAINT "doc_chunks_language_check" CHECK ("doc_chunks"."language" ~ '^[a-z]{2,3}$')
);
--> statement-breakpoint
CREATE TABLE "doc_mentions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chunk_id" uuid NOT NULL,
	"ref_table" text NOT NULL,
	"ref_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doc_mentions_chunkId_refTable_refKey_unique" UNIQUE("chunk_id","ref_table","ref_key")
);
--> statement-breakpoint
CREATE TABLE "docs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"kind" text NOT NULL,
	"source" text NOT NULL,
	"source_key" text NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"author" text,
	"language" text,
	"game_version_id" uuid,
	"published_at" timestamp with time zone,
	"fetched_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'unreviewed' NOT NULL,
	"body" text,
	"summary" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector(case "language" when 'en' then 'english'::regconfig when 'pt' then 'portuguese'::regconfig else 'simple'::regconfig end, "title"), 'A') || setweight(to_tsvector(case "language" when 'en' then 'english'::regconfig when 'pt' then 'portuguese'::regconfig else 'simple'::regconfig end, coalesce("summary", '')), 'B')) STORED NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "docs_source_sourceKey_unique" UNIQUE("source","source_key"),
	CONSTRAINT "docs_kind_check" CHECK ("docs"."kind" in ('patch_note', 'note', 'video', 'guide_link')),
	CONSTRAINT "docs_status_check" CHECK ("docs"."status" in ('unreviewed', 'reviewed', 'stale')),
	CONSTRAINT "docs_language_check" CHECK ("docs"."language" ~ '^[a-z]{2,3}$'),
	CONSTRAINT "docs_guide_link_no_text" CHECK ("docs"."kind" <> 'guide_link' or ("docs"."body" is null and "docs"."summary" is null)),
	CONSTRAINT "docs_video_no_body" CHECK ("docs"."kind" <> 'video' or "docs"."body" is null)
);
--> statement-breakpoint
ALTER TABLE "doc_chunks" ADD CONSTRAINT "doc_chunks_doc_id_docs_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doc_mentions" ADD CONSTRAINT "doc_mentions_chunk_id_doc_chunks_id_fk" FOREIGN KEY ("chunk_id") REFERENCES "public"."doc_chunks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docs" ADD CONSTRAINT "docs_game_version_id_game_versions_id_fk" FOREIGN KEY ("game_version_id") REFERENCES "public"."game_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "doc_chunks_search_index" ON "doc_chunks" USING gin ("search");--> statement-breakpoint
CREATE INDEX "doc_mentions_ref_table_ref_key_index" ON "doc_mentions" USING btree ("ref_table","ref_key");--> statement-breakpoint
CREATE INDEX "docs_search_index" ON "docs" USING gin ("search");--> statement-breakpoint
CREATE INDEX "docs_game_version_id_index" ON "docs" USING btree ("game_version_id");