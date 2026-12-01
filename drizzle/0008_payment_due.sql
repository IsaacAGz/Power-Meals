ALTER TABLE "orders" ADD COLUMN "payment_due_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "orders_facility_pickup_idx" ON "orders" USING btree ("kitchen_facility_id","pickup_window_start");--> statement-breakpoint
-- Orders still unpaid when this ships get the same deadline new ones do.
UPDATE "orders" SET "payment_due_at" = LEAST("created_at" + interval '2 hours', COALESCE("pickup_window_start" - interval '1 hour', 'infinity'))
WHERE "status" IN ('pending_payment', 'ordered_whatsapp');
