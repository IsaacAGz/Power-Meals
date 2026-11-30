import { describe, expect, it } from "vitest";
import { kitchenLocations } from "@/lib/kitchens";
import {
  ASAP,
  checkPickup,
  defaultPickup,
  formatPickup,
  isKitchenOpen,
  pickupDayKey,
  pickupOptions,
  readPickupChoice,
  tijuanaInstant,
  TOO_LARGE_MESSAGE,
  windowAt,
} from "@/lib/orders/pickup-window";
import { paymentDueAt } from "@/lib/orders/capacity";

const hoursOf = (slug: string) => kitchenLocations.find((kitchen) => kitchen.slug === slug)!.hours;
// Otay: Monday–Saturday 11:00–18:30, closed Sunday. Plaza Río: every day 10:00–20:00.
const otay = hoursOf("otay");
const plazaRio = hoursOf("zona-rio");

// Monday 30 November 2026, 12:10 in Tijuana (UTC-8).
const mondayNoon = new Date("2026-11-30T20:10:00Z");
const tj = (local: string) => tijuanaInstant(
  { year: Number(local.slice(0, 4)), month: Number(local.slice(5, 7)), day: Number(local.slice(8, 10)) },
  Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16)),
).toISOString();

describe("tijuanaInstant", () => {
  it("follows daylight saving time", () => {
    expect(tj("2026-03-07T10:00")).toBe("2026-03-07T18:00:00.000Z");
    expect(tj("2026-03-08T10:00")).toBe("2026-03-08T17:00:00.000Z");
    expect(tj("2026-11-01T10:00")).toBe("2026-11-01T18:00:00.000Z");
    expect(tj("2026-10-31T10:00")).toBe("2026-10-31T17:00:00.000Z");
  });
});

describe("pickupOptions", () => {
  it("offers ASAP and windows from two hours out for a small order while the kitchen is open", () => {
    const options = pickupOptions(otay, 6, mondayNoon);
    expect(options.asap).toBe(true);
    expect(options.tooLarge).toBe(false);
    expect(options.windows[0]).toEqual({ start: tj("2026-11-30T15:00"), end: tj("2026-11-30T16:00") });
    // The last window of the day ends at closing time.
    expect(options.windows).toContainEqual({ start: tj("2026-11-30T18:00"), end: tj("2026-11-30T18:30") });
    expect(defaultPickup(options)).toBe(ASAP);
  });

  it("offers 1-hour windows through 7 days after today, skipping days the kitchen is closed", () => {
    const days = new Set(pickupOptions(otay, 2, mondayNoon).windows.map((window) => pickupDayKey(window.start)));
    expect([...days]).toEqual([
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      // Sunday 6 December: Otay is closed.
      "2026-12-07",
    ]);
    const tuesday = pickupOptions(otay, 2, mondayNoon).windows.filter((window) => pickupDayKey(window.start) === "2026-12-01");
    expect(tuesday).toHaveLength(8);
    expect(tuesday[0]).toEqual({ start: tj("2026-12-01T11:00"), end: tj("2026-12-01T12:00") });
  });

  it("needs 24 hours of notice and no ASAP from 7 plates", () => {
    const options = pickupOptions(otay, 7, mondayNoon);
    expect(options.asap).toBe(false);
    expect(options.windows[0].start).toBe(tj("2026-12-01T13:00"));
    expect(defaultPickup(options)).toBe(tj("2026-12-01T13:00"));
  });

  it("offers nothing above 30 plates", () => {
    expect(pickupOptions(otay, 30, mondayNoon).tooLarge).toBe(false);
    expect(pickupOptions(otay, 31, mondayNoon)).toEqual({
      plates: 31,
      asap: false,
      asapFull: false,
      windows: [],
      tooLarge: true,
      today: "2026-11-30",
      tomorrow: "2026-12-01",
    });
  });

  it("offers no ASAP while the kitchen is closed, and preselects its first window", () => {
    const night = new Date(tj("2026-11-30T22:00"));
    const options = pickupOptions(otay, 2, night);
    expect(options.asap).toBe(false);
    expect(defaultPickup(options)).toBe(tj("2026-12-01T11:00"));

    expect(isKitchenOpen(otay, new Date(tj("2026-12-06T12:00")))).toBe(false); // Sunday
    expect(isKitchenOpen(otay, new Date(tj("2026-11-30T11:00")))).toBe(true);
    expect(isKitchenOpen(otay, new Date(tj("2026-11-30T18:30")))).toBe(false);
  });

  it("keeps windows on local hours across the daylight-saving change", () => {
    const options = pickupOptions(plazaRio, 2, new Date(tj("2026-03-06T21:00")));
    expect(options.windows.find((window) => pickupDayKey(window.start) === "2026-03-07")?.start).toBe("2026-03-07T18:00:00.000Z");
    expect(options.windows.find((window) => pickupDayKey(window.start) === "2026-03-08")?.start).toBe("2026-03-08T17:00:00.000Z");
  });
});

describe("checkPickup", () => {
  const small = pickupOptions(otay, 2, mondayNoon);

  it("accepts ASAP when allowed and an offered window", () => {
    expect(checkPickup(small, ASAP)).toEqual({ ok: true, window: null });
    expect(checkPickup(small, small.windows[3].start)).toEqual({
      ok: true,
      window: { start: new Date(small.windows[3].start), end: new Date(small.windows[3].end) },
    });
  });

  it("rejects a window that was not offered", () => {
    for (const choice of [tj("2026-11-30T13:00"), tj("2026-12-06T12:00"), tj("2026-12-08T12:00"), tj("2026-12-01T11:30"), ""]) {
      expect(checkPickup(small, choice)).toEqual({ ok: false, message: "Ese horario ya no está disponible. Elige otro." });
    }
  });

  it("explains why ASAP is not available", () => {
    expect(checkPickup(pickupOptions(otay, 7, mondayNoon), ASAP)).toMatchObject({ ok: false, message: expect.stringContaining("24 horas") });
    expect(checkPickup(pickupOptions(otay, 2, new Date(tj("2026-11-30T22:00"))), ASAP)).toMatchObject({
      ok: false,
      message: "La cocina está cerrada en este momento. Elige un horario.",
    });
    expect(checkPickup(pickupOptions(otay, 31, mondayNoon), ASAP)).toEqual({ ok: false, message: TOO_LARGE_MESSAGE });
  });
});

describe("readPickupChoice", () => {
  it("defaults to ASAP and normalizes instants", () => {
    expect(readPickupChoice(undefined)).toBe(ASAP);
    expect(readPickupChoice("")).toBe(ASAP);
    expect(readPickupChoice("asap")).toBe(ASAP);
    expect(readPickupChoice("2026-12-01T11:00:00-08:00")).toBe("2026-12-01T19:00:00.000Z");
    expect(readPickupChoice("mañana")).toBe("");
    expect(readPickupChoice(42)).toBe("");
  });
});

describe("formatPickup", () => {
  const window = { start: tj("2026-12-01T12:00"), end: tj("2026-12-01T13:00") };

  it("writes the day and the hours in Spanish, Tijuana time", () => {
    expect(formatPickup(window)).toBe("martes 1 de diciembre, 12:00 – 13:00");
    expect(formatPickup(window, "short")).toBe("mar 1 dic, 12:00 – 13:00");
  });

  it("says Lo antes posible without a window", () => {
    expect(formatPickup(null)).toBe("Lo antes posible");
    expect(formatPickup({ start: null, end: null })).toBe("Lo antes posible");
  });
});

describe("window capacity", () => {
  const noon = tj("2026-11-30T12:00");
  const three = tj("2026-11-30T15:00");

  it("finds the window an instant falls in, aligned to opening time", () => {
    expect(windowAt(otay, mondayNoon)).toEqual({ start: noon, end: tj("2026-11-30T13:00") });
    expect(windowAt(otay, new Date(tj("2026-11-30T18:10")))).toEqual({
      start: tj("2026-11-30T18:00"),
      end: tj("2026-11-30T18:30"),
    });
    expect(windowAt(otay, new Date(tj("2026-11-30T10:59")))).toBeNull();
    expect(windowAt(otay, new Date(tj("2026-12-06T12:00")))).toBeNull(); // Sunday
  });

  it("leaves out a window without room for the order", () => {
    const booked = { [three]: 25 };
    expect(pickupOptions(otay, 5, mondayNoon, booked).windows.map((w) => w.start)).toContain(three);
    expect(pickupOptions(otay, 6, mondayNoon, booked).windows.map((w) => w.start)).not.toContain(three);
    expect(checkPickup(pickupOptions(otay, 6, mondayNoon, booked), three)).toEqual({
      ok: false,
      message: "Ese horario ya no está disponible. Elige otro.",
    });
  });

  it("refuses ASAP when the current window is full, and says so", () => {
    const options = pickupOptions(otay, 2, mondayNoon, { [noon]: 29 });
    expect(options).toMatchObject({ asap: false, asapFull: true });
    expect(defaultPickup(options)).toBe(options.windows[0].start);
    expect(checkPickup(options, ASAP)).toEqual({
      ok: false,
      message: "La cocina tiene muchos pedidos en esta hora. Elige un horario.",
    });
    expect(pickupOptions(otay, 1, mondayNoon, { [noon]: 29 })).toMatchObject({ asap: true, asapFull: false });
  });
});

describe("paymentDueAt", () => {
  const sent = new Date("2026-11-30T20:10:00Z");

  it("is 2 hours after sending, or 1 hour before the window if that is earlier", () => {
    expect(paymentDueAt(sent, null)).toEqual(new Date("2026-11-30T22:10:00Z"));
    expect(paymentDueAt(sent, { start: new Date("2026-11-30T23:00:00Z") })).toEqual(new Date("2026-11-30T22:00:00Z"));
    expect(paymentDueAt(sent, { start: new Date("2026-12-01T20:00:00Z") })).toEqual(new Date("2026-11-30T22:10:00Z"));
  });
});
