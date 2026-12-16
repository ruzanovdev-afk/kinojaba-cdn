CREATE TYPE "public"."trailer_status" AS ENUM('queued', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "trailers" (
	"id" serial PRIMARY KEY NOT NULL,
	"tmdb_kind" "tmdb_kind" NOT NULL,
	"tmdb_id" integer NOT NULL,
	"language" text NOT NULL,
	"youtube_key" text NOT NULL,
	"status" "trailer_status" DEFAULT 'queued' NOT NULL,
	"task_id" text,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "tmdb_items" ADD COLUMN "trailers_checked_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "trailers_item_lang_uniq" ON "trailers" USING btree ("tmdb_kind","tmdb_id","language");--> statement-breakpoint
CREATE INDEX "trailers_status_idx" ON "trailers" USING btree ("status");--> statement-breakpoint
CREATE INDEX "tmdb_items_trailers_idx" ON "tmdb_items" USING btree ("popularity" DESC NULLS LAST) WHERE "tmdb_items"."kind" IN ('movie', 'tv') AND "tmdb_items"."state" = 'ok';