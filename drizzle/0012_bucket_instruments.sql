CREATE TABLE "bucket_instruments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bucket_id" uuid NOT NULL,
	"instrument_id" uuid NOT NULL,
	"added_by" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bucket_instruments_bucket_instrument_uq" UNIQUE("bucket_id","instrument_id")
);
--> statement-breakpoint
ALTER TABLE "bucket_instruments" ADD CONSTRAINT "bucket_instruments_bucket_id_buckets_id_fk" FOREIGN KEY ("bucket_id") REFERENCES "public"."buckets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bucket_instruments" ADD CONSTRAINT "bucket_instruments_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bucket_instruments_instrument_idx" ON "bucket_instruments" USING btree ("instrument_id");