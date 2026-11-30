ALTER TABLE "orders" ADD COLUMN "pickup_window_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "pickup_window_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_pickup_window" CHECK (("orders"."pickup_window_start" IS NULL AND "orders"."pickup_window_end" IS NULL)
        OR ("orders"."pickup_window_start" IS NOT NULL AND "orders"."pickup_window_end" > "orders"."pickup_window_start"));