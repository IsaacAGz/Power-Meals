import type { NextRequest } from "next/server";
import { readCheckoutInput } from "@/lib/orders/checkout-input";
import { resolveFulfillment } from "@/lib/orders/fulfillment";
import { kitchenPickupOptions } from "@/lib/orders/pickup";
import { hitRateLimit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/request";

const noStore = { "Cache-Control": "no-store" };

/**
 * The pickup choices for an order of `platos` plates at pickup point `punto`, as of now. The checkout asks
 * whenever the point or the cart changes; placing the order checks the choice again with the real cart.
 */
export async function GET(request: NextRequest) {
  const limit = await hitRateLimit(`pickup-windows:ip:${clientIp(request)}`, 60, 60);
  if (!limit.allowed) {
    return Response.json(
      { message: "Demasiadas solicitudes." },
      { status: 429, headers: { ...noStore, "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  const params = request.nextUrl.searchParams;
  const plates = Number(params.get("platos"));
  if (!Number.isInteger(plates) || plates < 1 || plates > 1000) {
    return Response.json({ message: "Cantidad inválida." }, { status: 400, headers: noStore });
  }
  const target = await resolveFulfillment(readCheckoutInput({ metodo: "recoleccion", punto: params.get("punto") }));
  if (!target) return Response.json({ message: "Elige un punto disponible." }, { status: 404, headers: noStore });

  return Response.json(kitchenPickupOptions(target.kitchenSlug, plates), { headers: noStore });
}
