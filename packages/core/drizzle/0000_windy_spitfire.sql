CREATE TYPE "public"."source_type" AS ENUM('upload', 'youtube', 'url');--> statement-breakpoint
CREATE TYPE "public"."video_status" AS ENUM('awaiting_upload', 'downloading', 'queued', 'transcoding', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "videos" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"source_type" "source_type" NOT NULL,
	"source_url" text,
	"status" "video_status" NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"error" text,
	"duration_sec" real,
	"width" integer,
	"height" integer,
	"fps" real,
	"size_bytes" bigint,
	"original_key" text,
	"upload_id" text,
	"hls_prefix" text,
	"poster_key" text,
	"renditions" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "videos_status_idx" ON "videos" USING btree ("status");--> statement-breakpoint
CREATE INDEX "videos_created_at_idx" ON "videos" USING btree ("created_at");