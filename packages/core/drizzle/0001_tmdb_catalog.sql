CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE TYPE "public"."tmdb_kind" AS ENUM('movie', 'tv', 'season', 'episode', 'person', 'collection', 'company', 'network', 'keyword');--> statement-breakpoint
CREATE TYPE "public"."tmdb_state" AS ENUM('pending', 'ok', 'not_found', 'error');--> statement-breakpoint
CREATE TABLE "tmdb_items" (
	"kind" "tmdb_kind" NOT NULL,
	"id" integer NOT NULL,
	"parent_id" integer,
	"season_number" integer,
	"episode_number" integer,
	"title" text,
	"original_title" text,
	"overview" text,
	"date" date,
	"year" smallint,
	"popularity" real,
	"vote_average" real,
	"vote_count" integer,
	"image_path" text,
	"backdrop_path" text,
	"adult" boolean,
	"imdb_id" text,
	"status" text,
	"data" jsonb,
	"state" "tmdb_state" DEFAULT 'pending' NOT NULL,
	"priority" smallint NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"error" text,
	"locked_until" timestamp with time zone,
	"source_hash" text,
	"fetched_at" timestamp with time zone,
	"export_seen_at" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tmdb_items_kind_id_pk" PRIMARY KEY("kind","id")
);
--> statement-breakpoint
CREATE TABLE "tmdb_reference" (
	"key" text PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tmdb_sync_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"stats" jsonb,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "tmdb_kind" "tmdb_kind";--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "tmdb_id" integer;--> statement-breakpoint
CREATE INDEX "tmdb_items_queue_idx" ON "tmdb_items" USING btree ("priority","popularity" DESC NULLS LAST) WHERE "tmdb_items"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "tmdb_items_list_idx" ON "tmdb_items" USING btree ("kind","popularity" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "tmdb_items_parent_idx" ON "tmdb_items" USING btree ("parent_id","season_number","episode_number");--> statement-breakpoint
CREATE INDEX "tmdb_items_state_idx" ON "tmdb_items" USING btree ("kind","state");--> statement-breakpoint
CREATE INDEX "tmdb_items_title_trgm_idx" ON "tmdb_items" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "tmdb_items_original_title_trgm_idx" ON "tmdb_items" USING gin ("original_title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "tmdb_sync_runs_started_idx" ON "tmdb_sync_runs" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "videos_tmdb_idx" ON "videos" USING btree ("tmdb_kind","tmdb_id");