import { describe, expect, it } from "vitest";
import type { KitchenTicket } from "@/packages/print-daemon/src/contract";
import { parseTicket, renderReceipt } from "@/packages/print-daemon/src/receipt";

const ticket: KitchenTicket = {
  v: 1,
  orderId: "00000000-0000-4000-8000-000000000001",
  orderNumber: 42,
  kitchenFacilityId: "00000000-0000-4000-8000-000000000002",
  facilityName: "Otay",
  paymentMethod: "whatsapp",
  createdAt: "2026-11-30T20:10:00.000Z",
  paidAt: "2026-11-30T20:15:00.000Z",
  customerName: "Mariana López",
  customerPhone: "664 123 4567",
  fulfillment: "pickup",
  place: "Otay",
  address: null,
  notes: null,
  totalCents: 27_800,
  lines: [{ name: "Pollo + arroz + veggies · Regular", quantity: 2, detail: "130 g proteína", slots: [] }],
};

describe("renderReceipt", () => {
  it("prints the pickup time in bold, with a dash the printer's code page has", () => {
    const receipt = renderReceipt({ ...ticket, pickup: "mar 1 dic, 12:00 – 13:00" }, 42);
    expect(receipt.text).toContain("RECOGER: mar 1 dic, 12:00 - 13:00");
    expect(receipt.escpos.includes(Buffer.from("RECOGER: mar 1 dic, 12:00 - 13:00", "latin1"))).toBe(true);
  });

  it("still prints a ticket sent before pickup windows existed", () => {
    const old = parseTicket(JSON.stringify(ticket));
    expect(renderReceipt(old, 42).text).not.toContain("RECOGER");
  });
});
