"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { CheckCircle, CircleNotch, CreditCard, WarningCircle, WhatsappLogo } from "@phosphor-icons/react";
import { TurnstileField, turnstileSiteKey } from "@/components/auth/TurnstileField";
import type { CartView } from "@/lib/cart/view";
import { formatCents, groupNames } from "@/lib/format";
import {
  validateCheckout,
  type CheckoutErrors,
  type CheckoutField,
  type CheckoutInput,
  type WhatsAppOrderResponse,
} from "@/lib/orders/checkout-input";
import { ASAP, formatPickup, type PickupOptions } from "@/lib/orders/pickup-window";
import { buttonPrimary, inputBase, inputClass, textLink } from "@/lib/ui";
import { buildOrderMessage, buildWhatsAppUrl } from "@/lib/whatsapp";
import { FormField } from "../FormField";
import { PickupPicker } from "./PickupPicker";
import { SelectShell } from "./SelectShell";
export type ZoneOption = { slug: string; name: string; days: string };
export type PointOption = { slug: string; name: string; address: string };

type Pending = "openpay" | "whatsapp" | null;

export type SentOrder = { orderNumber: number; receiptPath: string };

export function CheckoutForm({
  cart,
  zones,
  points,
  prefill,
  initialZone,
  initialPoint,
  openpayEnabled,
  signedIn,
  onWhatsApp,
}: {
  cart: CartView;
  zones: ZoneOption[];
  points: PointOption[];
  prefill: { name: string; email: string; phone: string };
  initialZone?: string;
  initialPoint?: string;
  openpayEnabled: boolean;
  signedIn: boolean;
  onWhatsApp?: (order: SentOrder) => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [input, setInput] = useState<CheckoutInput>({
    nombre: prefill.name,
    telefono: prefill.phone,
    correo: prefill.email,
    metodo: "recoleccion",
    zona: initialZone ?? "",
    direccion: "",
    punto: initialPoint ?? "",
    notas: "",
    recoger: ASAP,
  });
  const [pickupOptions, setPickupOptions] = useState<PickupOptions | null>(null);
  const [sent, setSent] = useState<SentOrder | null>(null);
  // Guests pass Turnstile before a WhatsApp order is stored. A token works once, so the widget renews after each send.
  const needsTurnstile = !signedIn;
  const siteKey = turnstileSiteKey();
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileKey, setTurnstileKey] = useState(0);
  const whatsAppBlocked = needsTurnstile && !turnstileToken;
  const [errors, setErrors] = useState<CheckoutErrors>({});
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<Pending>(null);
  const [whatsAppUrl, setWhatsAppUrl] = useState("");

  const empty = cart.lines.length === 0;
  const set = (patch: Partial<CheckoutInput>) => setInput((current) => ({ ...current, ...patch }));

  function check(requireEmail: boolean) {
    const found = validateCheckout(
      { ...input, nombre: input.nombre.trim(), correo: input.correo.trim().toLowerCase(), direccion: input.direccion.trim() },
      { requireEmail },
    );
    setErrors(found);
    const first = (Object.keys(found) as CheckoutField[])[0];
    if (first) formRef.current?.querySelector<HTMLElement>(`[data-field="${first}"]`)?.focus();
    if (empty) setMessage("Agrega al menos un platillo a tu pedido.");
    return !first && !empty;
  }

  async function payWithOpenpay() {
    setMessage("");
    if (!check(true)) return;

    setPending("openpay");
    try {
      const response = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = (await response.json()) as { ok: boolean; redirectUrl?: string; message?: string; errors?: CheckoutErrors };
      if (data.ok && data.redirectUrl) {
        window.location.assign(data.redirectUrl);
        return;
      }
      setErrors(data.errors ?? {});
      setMessage(data.message ?? "");
    } catch {
      setMessage("No pudimos conectar. Revisa tu conexión e intenta de nuevo.");
    }
    setPending(null);
  }

  async function sendWhatsApp() {
    setMessage("");
    if (!check(false)) return;

    // Open the tab during the click, then point it at WhatsApp once the order is stored.
    const popup = window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    setWhatsAppUrl("");
    setPending("whatsapp");

    try {
      const response = await fetch("/api/orders/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(needsTurnstile ? { ...input, turnstileToken } : input),
      });
      if (needsTurnstile) {
        setTurnstileToken("");
        setTurnstileKey((key) => key + 1);
      }
      const data = (await response.json()) as WhatsAppOrderResponse;
      if (!data.ok) {
        popup?.close();
        setErrors(data.errors ?? {});
        setMessage(data.message ?? "No pudimos guardar el pedido.");
        setPending(null);
        return;
      }

      const order = { orderNumber: data.orderNumber, receiptPath: data.receiptPath };
      setSent(order);
      onWhatsApp?.(order);
      const zone = zones.find((row) => row.slug === input.zona);
      const point = points.find((row) => row.slug === input.punto);
      const text = buildOrderMessage({
        pedido: data.orderNumber,
        nombre: input.nombre.trim(),
        telefono: input.telefono.trim(),
        metodo: input.metodo,
        zona: zone?.name,
        direccion: input.direccion.trim(),
        punto: point ? (point.address ? `${point.name}, ${point.address}` : point.name) : undefined,
        recoger: pickupLabel(input.recoger, pickupOptions),
        lineas: cart.lines.map((line) => ({
          name: line.slotNames.length > 0 ? `${line.displayName} (${groupNames(line.slotNames).join("; ")})` : line.displayName,
          price: line.unitPriceCents / 100,
          quantity: line.quantity,
        })),
        notas: input.notas.trim() || undefined,
      });
      const url = buildWhatsAppUrl(text);
      if (popup) {
        popup.location.href = url;
        setPending(null);
        return;
      }
      setWhatsAppUrl(url);
    } catch {
      popup?.close();
      setMessage("No pudimos conectar. Revisa tu conexión e intenta de nuevo.");
      setPending(null);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (openpayEnabled) void payWithOpenpay();
    else void sendWhatsApp();
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-10">
      <fieldset className="grid gap-5 sm:grid-cols-2">
        <legend className="mb-5 font-display text-2xl font-extrabold tracking-tight">Tus datos</legend>
        <FormField label="Nombre" error={errors.nombre}>
          {(props) => (
            <input
              {...props}
              data-field="nombre"
              type="text"
              autoComplete="name"
              value={input.nombre}
              onChange={(event) => set({ nombre: event.target.value })}
              className={inputClass(!!errors.nombre)}
              placeholder="Mariana López"
            />
          )}
        </FormField>
        <FormField label="Teléfono" error={errors.telefono}>
          {(props) => (
            <input
              {...props}
              data-field="telefono"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={input.telefono}
              onChange={(event) => set({ telefono: event.target.value })}
              className={inputClass(!!errors.telefono)}
              placeholder="664 123 4567"
            />
          )}
        </FormField>
        <div className="sm:col-span-2">
          <FormField
            label="Correo"
            error={errors.correo}
            hint={
              openpayEnabled
                ? "Con este correo puedes guardar el pedido en una cuenta después de pagar."
                : signedIn
                  ? "Este pedido se guarda en tu cuenta al enviarlo."
                  : "Si inicias sesión en este navegador, el pedido pasa a tu cuenta. Con correo te avisamos cuando confirmemos tu pago."
            }
          >
            {(props) => (
              <input
                {...props}
                data-field="correo"
                type="email"
                inputMode="email"
                autoComplete="email"
                value={input.correo}
                onChange={(event) => set({ correo: event.target.value })}
                className={inputClass(!!errors.correo)}
                placeholder="tu@correo.com"
              />
            )}
          </FormField>
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-5">
        <legend className="mb-5 font-display text-2xl font-extrabold tracking-tight">Entrega o recolección</legend>
        <div role="radiogroup" aria-label="Método" className="grid grid-cols-2 gap-2">
          {(
            [
              { id: "entrega", label: "Entrega a domicilio", disabled: true },
              { id: "recoleccion", label: "Recolección", disabled: false },
            ] as const
          ).map((option) => (
            <label
              key={option.id}
              className={`flex h-12 items-center justify-center rounded-control border px-3 text-center text-[15px] font-semibold transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink ${
                option.disabled
                  ? "cursor-not-allowed border-line-strong bg-paper text-muted"
                  : input.metodo === option.id
                    ? "border-ink bg-ink text-cream"
                    : "cursor-pointer border-line-strong bg-paper text-ink hover:border-ink"
              }`}
            >
              <input
                type="radio"
                name="metodo"
                value={option.id}
                checked={input.metodo === option.id}
                disabled={option.disabled}
                onChange={() => set({ metodo: option.id })}
                className="sr-only"
              />
              {option.label}
            </label>
          ))}
        </div>
        <p className="text-[13px] text-muted">La entrega a domicilio no está disponible por ahora.</p>

        {input.metodo === "entrega" ? (
          <div className="grid gap-5 sm:grid-cols-[1fr_1.4fr]">
            <FormField
              label="Zona"
              error={errors.zona}
              hint={zones.find((zone) => zone.slug === input.zona)?.days ?? "¿No ves tu colonia? Pregúntanos por WhatsApp."}
            >
              {(props) => (
                <SelectShell>
                  <select
                    {...props}
                    data-field="zona"
                    value={input.zona}
                    onChange={(event) => set({ zona: event.target.value })}
                    className={`${inputClass(!!errors.zona)} appearance-none pr-10`}
                  >
                    <option value="">Elige una zona</option>
                    {zones.map((zone) => (
                      <option key={zone.slug} value={zone.slug}>
                        {zone.name}
                      </option>
                    ))}
                  </select>
                </SelectShell>
              )}
            </FormField>
            <FormField label="Dirección" error={errors.direccion}>
              {(props) => (
                <input
                  {...props}
                  data-field="direccion"
                  type="text"
                  autoComplete="street-address"
                  value={input.direccion}
                  onChange={(event) => set({ direccion: event.target.value })}
                  className={inputClass(!!errors.direccion)}
                  placeholder="Calle, número y colonia"
                />
              )}
            </FormField>
          </div>
        ) : (
          <FormField
            label="Punto de recolección"
            error={errors.punto}
            hint={points.find((point) => point.slug === input.punto)?.address || undefined}
          >
            {(props) => (
              <SelectShell>
                <select
                  {...props}
                  data-field="punto"
                  value={input.punto}
                  onChange={(event) => set({ punto: event.target.value })}
                  className={`${inputClass(!!errors.punto)} appearance-none pr-10`}
                >
                  <option value="">Elige un punto</option>
                  {points.map((point) => (
                    <option key={point.slug} value={point.slug}>
                      {point.name}
                    </option>
                  ))}
                </select>
              </SelectShell>
            )}
          </FormField>
        )}
      </fieldset>

      {input.metodo === "recoleccion" && (
        <PickupPicker
          punto={input.punto}
          plates={cart.mealCount}
          value={input.recoger}
          error={errors.recoger}
          onChange={(recoger) => set({ recoger })}
          onOptions={setPickupOptions}
        />
      )}

      <FormField label="Notas (opcional)" hint="Alergias, sin cebolla, etc.">
        {(props) => (
          <textarea
            {...props}
            rows={3}
            value={input.notas}
            onChange={(event) => set({ notas: event.target.value })}
            className={`${inputBase} border-line-strong py-3 leading-relaxed`}
          />
        )}
      </FormField>

      {needsTurnstile &&
        (siteKey ? (
          <TurnstileField key={turnstileKey} onToken={setTurnstileToken} />
        ) : (
          <p className="text-sm font-medium text-danger">
            No podemos recibir pedidos sin cuenta en este momento. Inicia sesión para enviar tu pedido.
          </p>
        ))}

      {sent && (
        <div role="status" className="flex items-start gap-3 rounded-frame border border-ink bg-paper p-5 text-[15px]">
          <CheckCircle weight="bold" className="mt-0.5 size-5 shrink-0" aria-hidden />
          <p>
            <span className="font-semibold">Guardamos tu pedido #{sent.orderNumber}.</span> Envía el mensaje en WhatsApp
            para recibir los datos de pago.{" "}
            <Link href={sent.receiptPath} className={textLink}>
              Ver el estado de tu pedido
            </Link>
          </p>
        </div>
      )}

      <div className="flex flex-col gap-4 rounded-frame border border-line-strong bg-paper p-5 sm:p-6">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm text-muted">Total a pagar</p>
            <p className="mt-1 font-mono text-2xl font-medium tabular-nums">
              {formatCents(cart.totalCents)} <span className="text-sm text-muted">MXN</span>
            </p>
          </div>
          {openpayEnabled ? (
            <button type="submit" disabled={pending === "openpay"} className={`${buttonPrimary} sm:min-w-[260px]`}>
              {pending === "openpay" ? (
                <CircleNotch weight="bold" className="size-5 motion-safe:animate-spin" aria-hidden />
              ) : (
                <CreditCard weight="bold" className="size-5" aria-hidden />
              )}
              {pending === "openpay" ? "Abriendo Openpay" : "Pagar con Openpay"}
            </button>
          ) : (
            <button
              type="submit"
              disabled={(pending === "whatsapp" && !whatsAppUrl) || whatsAppBlocked}
              className={`${buttonPrimary} sm:min-w-[260px]`}
            >
              {pending === "whatsapp" && !whatsAppUrl ? (
                <CircleNotch weight="bold" className="size-5 motion-safe:animate-spin" aria-hidden />
              ) : (
                <WhatsappLogo weight="bold" className="size-5" aria-hidden />
              )}
              {pending === "whatsapp" && !whatsAppUrl ? "Abriendo WhatsApp" : "Enviar pedido por WhatsApp"}
            </button>
          )}
        </div>
        <p className="text-[13px] text-muted">
          Usamos tus datos solo para preparar y entregar tu pedido, como explica nuestro{" "}
          <Link href="/aviso-de-privacidad" target="_blank" className={textLink}>
            Aviso de privacidad
          </Link>
          . Si escribes alergias o datos de salud en las notas, nos autorizas a usarlos solo para preparar tu pedido.
        </p>
        {message && (
          <p role="alert" className="flex items-start gap-2 text-sm font-medium text-danger">
            <WarningCircle weight="bold" className="mt-0.5 size-4 shrink-0" aria-hidden />
            {message}
          </p>
        )}
        <div className="border-t border-line pt-4 text-[15px]">
          {openpayEnabled && (
            <button
              type="button"
              onClick={() => void sendWhatsApp()}
              disabled={whatsAppBlocked}
              className={`${textLink} inline-flex items-center gap-1.5 disabled:opacity-60`}
            >
              <WhatsappLogo weight="bold" className="size-4" aria-hidden />
              ¿Prefieres pagar por WhatsApp?
            </button>
          )}
          <p className={openpayEnabled ? "mt-1 text-[13px] text-muted" : "text-[13px] text-muted"}>
            Te enviamos los datos para pagar por transferencia bancaria.
          </p>
          {pending === "whatsapp" && whatsAppUrl && (
            <p role="status" className="mt-3 text-sm">
              Tu navegador bloqueó la ventana nueva.{" "}
              <a href={whatsAppUrl} target="_blank" rel="noopener noreferrer" className={textLink}>
                Abrir WhatsApp
              </a>
            </p>
          )}
        </div>
      </div>
    </form>
  );
}

/** The Recoger line of the WhatsApp message, from the window the customer picked. */
function pickupLabel(choice: string, options: PickupOptions | null): string {
  if (choice === ASAP) return formatPickup(null);
  return formatPickup(options?.windows.find((window) => window.start === choice));
}
