CREATE TABLE "stat_bridge" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"trade_stat_id" text,
	"trade_group" text,
	"repoe_stat_ids" text,
	"method" text,
	"reason" text,
	"trade_texts" text[],
	"repoe_text" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stat_bridge_sides_unique" UNIQUE NULLS NOT DISTINCT("trade_stat_id","repoe_stat_ids"),
	CONSTRAINT "stat_bridge_side_check" CHECK ("stat_bridge"."trade_stat_id" is not null or "stat_bridge"."repoe_stat_ids" is not null),
	CONSTRAINT "stat_bridge_group_check" CHECK (("stat_bridge"."trade_stat_id" is null) = ("stat_bridge"."trade_group" is null)),
	CONSTRAINT "stat_bridge_method_check" CHECK (("stat_bridge"."method" is null) = ("stat_bridge"."trade_stat_id" is null or "stat_bridge"."repoe_stat_ids" is null)),
	CONSTRAINT "stat_bridge_reason_check" CHECK (("stat_bridge"."reason" is null) = ("stat_bridge"."method" is not null)),
	CONSTRAINT "stat_bridge_method_value_check" CHECK ("stat_bridge"."method" in ('listed', 'hash', 'text')),
	CONSTRAINT "stat_bridge_reason_value_check" CHECK ("stat_bridge"."reason" in ('no-match', 'ambiguous-text'))
);
--> statement-breakpoint
CREATE INDEX "stat_bridge_repoe_stat_ids_index" ON "stat_bridge" USING btree ("repoe_stat_ids");