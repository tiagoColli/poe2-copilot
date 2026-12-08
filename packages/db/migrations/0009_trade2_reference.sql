CREATE TABLE "ref_trade_filters" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"filter_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_trade_filters_filterId_unique" UNIQUE("filter_id")
);
--> statement-breakpoint
CREATE TABLE "ref_trade_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"disc" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_trade_items_type_name_disc_unique" UNIQUE("type","name","disc")
);
--> statement-breakpoint
CREATE TABLE "ref_trade_static" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"static_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_trade_static_staticId_unique" UNIQUE("static_id")
);
--> statement-breakpoint
CREATE TABLE "ref_trade_stats" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"stat_id" text NOT NULL,
	"text" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_trade_stats_statId_text_unique" UNIQUE("stat_id","text")
);
