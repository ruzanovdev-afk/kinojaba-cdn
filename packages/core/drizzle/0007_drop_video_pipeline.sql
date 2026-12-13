ALTER TABLE "videos" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "videos" CASCADE;--> statement-breakpoint
DROP INDEX "tmdb_items_trailers_idx";--> statement-breakpoint
ALTER TABLE "tmdb_items" DROP COLUMN "trailers_checked_at";--> statement-breakpoint
DROP TYPE "public"."source_type";--> statement-breakpoint
DROP TYPE "public"."video_kind";--> statement-breakpoint
DROP TYPE "public"."video_status";DROP TABLE IF EXISTS "master_state";
