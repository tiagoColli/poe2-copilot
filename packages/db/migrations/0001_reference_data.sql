CREATE TABLE "game_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"version" text NOT NULL,
	"released_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "game_versions_version_unique" UNIQUE("version"),
	CONSTRAINT "game_versions_releasedAt_unique" UNIQUE("released_at")
);
--> statement-breakpoint
CREATE TABLE "leagues" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"realm" text NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"active" boolean NOT NULL,
	"game_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leagues_name_realm_unique" UNIQUE("name","realm")
);
--> statement-breakpoint
CREATE TABLE "ref_mods" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"game_version_id" uuid NOT NULL,
	"mod_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ref_mods_gameVersionId_modId_unique" UNIQUE("game_version_id","mod_id")
);
--> statement-breakpoint
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_game_version_id_game_versions_id_fk" FOREIGN KEY ("game_version_id") REFERENCES "public"."game_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ref_mods" ADD CONSTRAINT "ref_mods_game_version_id_game_versions_id_fk" FOREIGN KEY ("game_version_id") REFERENCES "public"."game_versions"("id") ON DELETE no action ON UPDATE no action;