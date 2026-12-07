CREATE TABLE "ref_ascendancies" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"ascendancy_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_ascendancies_ascendancyId_unique" UNIQUE("ascendancy_id")
);
--> statement-breakpoint
CREATE TABLE "ref_augments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"augment_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_augments_augmentId_unique" UNIQUE("augment_id")
);
--> statement-breakpoint
CREATE TABLE "ref_base_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"base_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_base_items_baseId_unique" UNIQUE("base_id")
);
--> statement-breakpoint
CREATE TABLE "ref_flavour" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"flavour_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_flavour_flavourId_unique" UNIQUE("flavour_id")
);
--> statement-breakpoint
CREATE TABLE "ref_item_classes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"item_class_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_item_classes_itemClassId_unique" UNIQUE("item_class_id")
);
--> statement-breakpoint
CREATE TABLE "ref_keywords" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"keyword_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_keywords_keywordId_unique" UNIQUE("keyword_id")
);
--> statement-breakpoint
CREATE TABLE "ref_mods_by_base" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"item_class_name" text NOT NULL,
	"tag_set" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_mods_by_base_itemClassName_tagSet_unique" UNIQUE("item_class_name","tag_set")
);
--> statement-breakpoint
CREATE TABLE "ref_skill_gems" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"gem_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_skill_gems_gemId_unique" UNIQUE("gem_id")
);
--> statement-breakpoint
CREATE TABLE "ref_stat_translations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"stat_ids" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_stat_translations_statIds_unique" UNIQUE("stat_ids")
);
--> statement-breakpoint
CREATE TABLE "ref_stat_value_handlers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"handler" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_stat_value_handlers_handler_unique" UNIQUE("handler")
);
--> statement-breakpoint
CREATE TABLE "ref_stats_by_file" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"template" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_stats_by_file_template_unique" UNIQUE("template")
);
--> statement-breakpoint
CREATE TABLE "ref_tag_details" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tag" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_tag_details_tag_unique" UNIQUE("tag")
);
--> statement-breakpoint
CREATE TABLE "ref_uniques" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"visual_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_uniques_name_visualId_unique" UNIQUE("name","visual_id")
);
--> statement-breakpoint
ALTER TABLE "ref_mods" DROP CONSTRAINT "ref_mods_gameVersionId_modId_unique";--> statement-breakpoint
ALTER TABLE "ref_mods" DROP CONSTRAINT "ref_mods_game_version_id_game_versions_id_fk";
--> statement-breakpoint
ALTER TABLE "ref_mods" DROP COLUMN "game_version_id";--> statement-breakpoint
ALTER TABLE "ref_mods" ADD CONSTRAINT "ref_mods_modId_unique" UNIQUE("mod_id");