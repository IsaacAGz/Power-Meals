// Pickup windows: which times a customer may choose, and the labels shown for them. Pure and shared by the
// checkout (labels only) and the server, which builds the options and checks the choice. Times are
// America/Tijuana; instants are UTC Date objects or ISO strings.

import type { WeekHours } from "@/lib/kitchens";

export const PICKUP_TIME_ZONE = "America/Tijuana";

export const PICKUP_RULES = {
  /** Orders up to this many plates may be ASAP and need SMALL_NOTICE; bigger ones need LARGE_NOTICE. */
  smallOrderMaxPlates: 6,
  /** Bigger orders are arranged over WhatsApp. */
  maxPlates: 30,
  smallNoticeMinutes: 2 * 60,
  largeNoticeMinutes: 24 * 60,
  /** Windows are offered from today through this many days after today. */
  daysAhead: 7,
  windowMinutes: 60,
  /** Plates one kitchen takes per window, counting ASAP orders against the window they were sent in. */
  windowCapacity: 30,
} as const;

export const ASAP = "asap";

export type PickupWindow = { start: string; end: string };

export type PickupOptions = {
  plates: number;
  /** Lo antes posible is allowed right now. */
  asap: boolean;
  /** Lo antes posible would be allowed, but the current window has no room for this order. */
  asapFull: boolean;
  windows: PickupWindow[];
  /** More than PICKUP_RULES.maxPlates: no option, contact by WhatsApp. */
  tooLarge: boolean;
  /** Tijuana dates ("2026-12-01") of today and tomorrow when the options were built, for "Hoy" and "Mañana". */
  today: string;
  tomorrow: string;
};

export type PickupCheck =
  | { ok: true; window: { start: Date; end: Date } | null }
  | { ok: false; message: string };

type LocalDate = { year: number; month: number; day: number };

const partsFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: PICKUP_TIME_ZONE,
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  hourCycle: "h23",
});

function localParts(date: Date) {
  const parts = Object.fromEntries(partsFormat.formatToParts(date).map((part) => [part.type, part.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** Tijuana's offset from UTC at that instant, in milliseconds (negative). */
function offsetAt(time: number): number {
  const local = localParts(new Date(time));
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, 0, local.minutes);
  return asUtc - Math.floor(time / 60_000) * 60_000;
}

/** The instant of a Tijuana wall-clock time. Correct on both sides of a daylight-saving change. */
export function tijuanaInstant(date: LocalDate, minutes: number): Date {
  const guess = Date.UTC(date.year, date.month - 1, date.day, 0, minutes);
  const first = guess - offsetAt(guess);
  return new Date(guess - offsetAt(first));
}

function addDays(date: LocalDate, days: number): LocalDate & { weekday: number } {
  const value = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return {
    year: value.getUTCFullYear(),
    month: value.getUTCMonth() + 1,
    day: value.getUTCDate(),
    // WeekHours index: 0 is Monday.
    weekday: (value.getUTCDay() + 6) % 7,
  };
}

const toMinutes = (value: string) => {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
};

/** The kitchen is open at that instant. */
export function isKitchenOpen(hours: WeekHours, now: Date): boolean {
  const local = localParts(now);
  const today = hours[addDays(local, 0).weekday];
  return !!today && local.minutes >= toMinutes(today.open) && local.minutes < toMinutes(today.close);
}

/** The window containing that instant, or null outside the kitchen's hours. ASAP orders count against it. */
export function windowAt(hours: WeekHours, at: Date): PickupWindow | null {
  const local = localParts(at);
  const date = addDays(local, 0);
  const day = hours[date.weekday];
  if (!day) return null;
  const open = toMinutes(day.open);
  const close = toMinutes(day.close);
  if (local.minutes < open || local.minutes >= close) return null;
  const minutes = open + Math.floor((local.minutes - open) / PICKUP_RULES.windowMinutes) * PICKUP_RULES.windowMinutes;
  return {
    start: tijuanaInstant(date, minutes).toISOString(),
    end: tijuanaInstant(date, Math.min(minutes + PICKUP_RULES.windowMinutes, close)).toISOString(),
  };
}

/** Plates already taken, by window start (ISO). Windows not listed are empty. */
export type BookedPlates = Record<string, number>;

/**
 * What a customer may choose for an order of `plates` at this kitchen, at `now`. Windows (and ASAP's current
 * window) without room for the order under `booked` are left out.
 */
export function pickupOptions(hours: WeekHours, plates: number, now: Date, booked: BookedPlates = {}): PickupOptions {
  const today = localParts(now);
  const days = { today: dayKey(today), tomorrow: dayKey(addDays(today, 1)) };
  if (plates > PICKUP_RULES.maxPlates) {
    return { plates, asap: false, asapFull: false, windows: [], tooLarge: true, ...days };
  }
  const fits = (start: string) => (booked[start] ?? 0) + plates <= PICKUP_RULES.windowCapacity;

  const small = plates <= PICKUP_RULES.smallOrderMaxPlates;
  const notice = small ? PICKUP_RULES.smallNoticeMinutes : PICKUP_RULES.largeNoticeMinutes;
  const earliest = now.getTime() + notice * 60_000;

  const windows: PickupWindow[] = [];
  for (let offset = 0; offset <= PICKUP_RULES.daysAhead; offset += 1) {
    const date = addDays(today, offset);
    const day = hours[date.weekday];
    if (!day) continue;
    const close = toMinutes(day.close);
    for (let minutes = toMinutes(day.open); minutes < close; minutes += PICKUP_RULES.windowMinutes) {
      const start = tijuanaInstant(date, minutes);
      if (start.getTime() < earliest || !fits(start.toISOString())) continue;
      const end = tijuanaInstant(date, Math.min(minutes + PICKUP_RULES.windowMinutes, close));
      windows.push({ start: start.toISOString(), end: end.toISOString() });
    }
  }

  const current = small ? windowAt(hours, now) : null;
  const asapFull = !!current && !fits(current.start);
  return { plates, asap: !!current && !asapFull, asapFull, windows, tooLarge: false, ...days };
}

/** The option to preselect: ASAP when allowed, otherwise the first window. */
export function defaultPickup(options: PickupOptions): string {
  return options.asap ? ASAP : (options.windows[0]?.start ?? "");
}

/** Normalizes a posted choice: "asap", or a window start as an ISO instant. Anything else is "". */
export function readPickupChoice(value: unknown): string {
  if (value === undefined || value === null || value === "") return ASAP;
  if (typeof value !== "string") return "";
  const trimmed = value.trim().slice(0, 40);
  if (trimmed === ASAP) return ASAP;
  const time = Date.parse(trimmed);
  return Number.isNaN(time) ? "" : new Date(time).toISOString();
}

/** Why Lo antes posible is not offered, ending with what to do. */
export function asapUnavailable(options: PickupOptions): string {
  if (options.plates > PICKUP_RULES.smallOrderMaxPlates) {
    return `Los pedidos de más de ${PICKUP_RULES.smallOrderMaxPlates} platillos se programan con 24 horas de anticipación. Elige un horario.`;
  }
  if (options.asapFull) return "La cocina tiene muchos pedidos en esta hora. Elige un horario.";
  return "La cocina está cerrada en este momento. Elige un horario.";
}

export const TOO_LARGE_MESSAGE = `Para pedidos de más de ${PICKUP_RULES.maxPlates} platillos, escríbenos por WhatsApp y lo organizamos contigo.`;

/** Checks a choice against the options built for this order. */
export function checkPickup(options: PickupOptions, choice: string): PickupCheck {
  if (options.tooLarge) return { ok: false, message: TOO_LARGE_MESSAGE };
  if (choice === ASAP) {
    if (options.asap) return { ok: true, window: null };
    return { ok: false, message: asapUnavailable(options) };
  }
  const window = options.windows.find((row) => row.start === choice);
  if (!window) return { ok: false, message: "Ese horario ya no está disponible. Elige otro." };
  return { ok: true, window: { start: new Date(window.start), end: new Date(window.end) } };
}

const longDay = new Intl.DateTimeFormat("es-MX", {
  timeZone: PICKUP_TIME_ZONE,
  weekday: "long",
  day: "numeric",
  month: "long",
});
const shortDay = new Intl.DateTimeFormat("es-MX", {
  timeZone: PICKUP_TIME_ZONE,
  weekday: "short",
  day: "numeric",
  month: "short",
});
const clock = new Intl.DateTimeFormat("es-MX", {
  timeZone: PICKUP_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function dayLabel(format: Intl.DateTimeFormat, date: Date) {
  const parts = Object.fromEntries(format.formatToParts(date).map((part) => [part.type, part.value.replace(/\.$/, "")]));
  return format === longDay ? `${parts.weekday} ${parts.day} de ${parts.month}` : `${parts.weekday} ${parts.day} ${parts.month}`;
}

/** "martes 2 de diciembre" */
export function formatPickupDay(start: Date | string): string {
  return dayLabel(longDay, new Date(start));
}

/** "12:00 – 13:00" */
export function formatPickupHours(start: Date | string, end: Date | string): string {
  return `${clock.format(new Date(start))} – ${clock.format(new Date(end))}`;
}

type StoredWindow = { start: Date | string | null; end: Date | string | null };

/**
 * "martes 2 de diciembre, 12:00 – 13:00" (long) or "mar 2 dic, 12:00 – 13:00" (short); "Lo antes posible"
 * when the order has no window.
 */
export function formatPickup(window: StoredWindow | null | undefined, style: "long" | "short" = "long"): string {
  if (!window?.start || !window.end) return "Lo antes posible";
  const day = style === "long" ? formatPickupDay(window.start) : dayLabel(shortDay, new Date(window.start));
  return `${day}, ${formatPickupHours(window.start, window.end)}`;
}

/** "2026-12-02": the Tijuana date of an instant, for grouping windows by day. */
export function pickupDayKey(start: Date | string): string {
  return dayKey(localParts(new Date(start)));
}

function dayKey({ year, month, day }: LocalDate): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
