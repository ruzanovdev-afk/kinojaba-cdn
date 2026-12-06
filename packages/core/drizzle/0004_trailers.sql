CREATE TYPE "public"."video_kind" AS ENUM('main', 'trailer');--> statement-breakpoint
ALTER TABLE "tmdb_items" ADD COLUMN "trailers_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "kind" "video_kind" DEFAULT 'main' NOT NULL;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "language" text;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "external_key" text;--> statement-breakpoint
CREATE INDEX "tmdb_items_trailers_idx" ON "tmdb_items" USING btree ("popularity" DESC NULLS LAST) WHERE "tmdb_items"."kind" IN ('movie', 'tv') AND "tmdb_items"."state" = 'ok';--> statement-breakpoint
CREATE INDEX "videos_kind_status_idx" ON "videos" USING btree ("kind","status");--> statement-breakpoint
CREATE UNIQUE INDEX "videos_trailer_uniq" ON "videos" USING btree ("tmdb_kind","tmdb_id","language") WHERE "videos"."kind" = 'trailer';