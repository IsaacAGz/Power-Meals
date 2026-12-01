import { getCurrentUser } from "@/lib/auth/dal";
import { verifyTurnstile } from "@/lib/auth/turnstile";
import { clearGuestCart, ensureCartOwner, getPricedCart } from "@/lib/cart";
import { readCheckoutInput, validateCheckout, type WhatsAppOrderResponse } from "@/lib/orders/checkout-input";
import { createWhatsAppOrder, PickupUnavailableError } from "@/lib/orders/create";
import { resolveFulfillment } from "@/lib/orders/fulfillment";
import { rememberGuestOrder } from "@/lib/orders/guest";
import { checkOrderPickup } from "@/lib/orders/pickup";
import { receiptPath } from "@/lib/orders/ref";
import { log } from "@/lib/log";
import { hitRateLimit } from "@/lib/rate-limit";
import { clientIp, isSameOrigin, readJsonBody, requestId } from "@/lib/request";

const fail = (status: number, body: Record<string, unknown>) => Response.json({ ok: false, ...body }, { status });

/** The window filled up between the check above and the order's own check under the kitchen lock. */
function pickupRefused(error: unknown): Response {
  if (error instanceof PickupUnavailableError) return fail(400, { errors: { recoger: error.message } });
  throw error;
}

/** Guest orders hold kitchen time before anyone pays, so each IP and each phone gets a few per hour. */
const GUEST_ORDERS_PER_HOUR = 3;
const HOUR = 60 * 60;

/**
 * Places a WhatsApp order (ordered_whatsapp, unpaid) and returns its number and receipt link, which go into the
 * customer's WhatsApp message. Signed-in customers order on their account. Guests pass Turnstile and a per-IP and
 * per-phone limit; their order is remembered on the session and attached to the account if that browser signs in.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) return fail(403, { message: "Solicitud no permitida." });

  const ip = clientIp(request);
  const limit = await hitRateLimit(`whatsapp:ip:${ip}`, 10, 10 * 60);
  if (!limit.allowed) return fail(429, { message: "Demasiados intentos. Espera unos minutos e intenta de nuevo." });

  const body = await readJsonBody(request);
  if (!body) return fail(400, { message: "Solicitud inválida." });
  const input = readCheckoutInput(body);
  const errors = validateCheckout(input, { requireEmail: false });
  if (Object.keys(errors).length > 0) return fail(400, { errors });

  const owner = await ensureCartOwner();
  const lines = await getPricedCart(owner);
  if (lines.length === 0) return fail(400, { message: "Tu pedido está vacío. Agrega al menos un platillo." });

  const target = await resolveFulfillment(input);
  if (!target) {
    return fail(400, {
      errors: input.metodo === "entrega" ? { zona: "Elige una zona disponible." } : { punto: "Elige un punto disponible." },
    });
  }

  const pickup = await checkOrderPickup(target, lines, input.recoger);
  if (!pickup.ok) return fail(400, { errors: { recoger: pickup.message } });

  const user = await getCurrentUser();
  if (!user) {
    // Last, after every cheap check: a Turnstile token works once, and only verified sends count toward the limits.
    const token = typeof body.turnstileToken === "string" ? body.turnstileToken : "";
    if (!(await verifyTurnstile(token, ip))) {
      return fail(400, { message: "Confirma que no eres un robot e intenta de nuevo." });
    }
    const phone = input.telefono.replace(/\D/g, "");
    for (const key of [`whatsapp:guest:ip:${ip}`, `whatsapp:guest:phone:${phone}`]) {
      if (!(await hitRateLimit(key, GUEST_ORDERS_PER_HOUR, HOUR)).allowed) {
        return fail(429, { message: "Ya enviaste varios pedidos. Espera un rato o inicia sesión para enviar más." });
      }
    }
  }

  const order = await createWhatsAppOrder({
    userId: user?.id ?? null,
    customer: { name: input.nombre, email: input.correo || user?.email || "", phone: input.telefono },
    fulfillment: target.fulfillment,
    kitchenFacilityId: target.kitchenFacilityId,
    notes: input.notas || null,
    lines,
    pickup: { choice: input.recoger, kitchenSlug: target.kitchenSlug },
  }).catch(pickupRefused);
  if (order instanceof Response) return order;
  if (!user) {
    await clearGuestCart(owner.sessionId);
    await rememberGuestOrder(owner.sessionId, order.id);
  }
  log.info("whatsapp.order_created", { requestId: requestId(request), orderId: order.id, userId: user?.id ?? null });

  return Response.json({
    ok: true,
    saved: true,
    orderNumber: order.orderNumber,
    receiptPath: receiptPath(order.publicOrderRef),
  } satisfies WhatsAppOrderResponse);
}
