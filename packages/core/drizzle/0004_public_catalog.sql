ALTER TABLE "tmdb_items" ADD COLUMN "genre_ids" smallint[];--> statement-breakpoint
ALTER TABLE "tmdb_items" ADD COLUMN "director_ids" integer[];--> statement-breakpoint
ALTER TABLE "tmdb_items" ADD COLUMN "cast_ids" integer[];--> statement-breakpoint
-- Заполнение для уже скачанных фильмов и сериалов (до индексов — так быстрее). Новые пишет воркер.
UPDATE "tmdb_items" SET
  "genre_ids" = (SELECT array_agg((g->>'id')::smallint) FROM jsonb_array_elements(COALESCE("data"->'genres', '[]')) g),
  "director_ids" = CASE "kind"
    WHEN 'movie' THEN (SELECT array_agg(DISTINCT (c->>'id')::int) FROM jsonb_array_elements(COALESCE("data"->'credits'->'crew', '[]')) c WHERE c->>'job' = 'Director')
    ELSE (SELECT array_agg(DISTINCT (c->>'id')::int) FROM jsonb_array_elements(COALESCE("data"->'created_by', '[]')) c)
  END,
  "cast_ids" = (SELECT array_agg((c->>'id')::int) FROM jsonb_array_elements(COALESCE("data"->'aggregate_credits'->'cast', "data"->'credits'->'cast', '[]')) c WHERE (c->>'order')::int < 10)
WHERE "kind" IN ('movie', 'tv') AND "state" = 'ok' AND "data" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "tmdb_items_genre_ids_idx" ON "tmdb_items" USING gin ("genre_ids");--> statement-breakpoint
CREATE INDEX "tmdb_items_director_ids_idx" ON "tmdb_items" USING gin ("director_ids");--> statement-breakpoint
CREATE INDEX "tmdb_items_cast_ids_idx" ON "tmdb_items" USING gin ("cast_ids");--> statement-breakpoint
CREATE INDEX "tmdb_items_year_idx" ON "tmdb_items" USING btree ("kind","year","popularity" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "tmdb_items_indexable_idx" ON "tmdb_items" USING btree ("kind","id") WHERE "tmdb_items"."state" = 'ok' AND "tmdb_items"."image_path" IS NOT NULL AND "tmdb_items"."overview" IS NOT NULL AND "tmdb_items"."vote_count" >= 20 AND "tmdb_items"."adult" IS NOT TRUE;