import { afterEach, vi } from "vitest";

/** Monday 30 November 2026, 12:10 in Tijuana: every kitchen is open. */
export const KITCHENS_OPEN = new Date("2026-11-30T20:10:00Z");

/** Fakes Date only (timers keep running, so Postgres and Redis clients work), until the test ends. */
export function pinClock(at: Date = KITCHENS_OPEN) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
}

afterEach(() => {
  vi.useRealTimers();
});
