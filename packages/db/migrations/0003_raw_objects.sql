CREATE TABLE "raw_objects" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"hash" text NOT NULL,
	"source" text NOT NULL,
	"dataset" text NOT NULL,
	"label" text,
	"size" integer NOT NULL,
	"content_type" text NOT NULL,
	"stored_at" timestamp with time zone NOT NULL,
	"last_put_at" timestamp with time zone NOT NULL,
	"location" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "raw_objects_hash_source_dataset_label_unique" UNIQUE NULLS NOT DISTINCT("hash","source","dataset","label")
);
--> statement-breakpoint
CREATE INDEX "raw_objects_source_dataset_last_put_at_index" ON "raw_objects" USING btree ("source","dataset","last_put_at");