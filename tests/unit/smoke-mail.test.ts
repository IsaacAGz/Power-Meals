import { describe, expect, it } from "vitest";
import { firstLink, parseEmail } from "../../smoke/mail";

const CRLF = "\r\n";

describe("parseEmail", () => {
  it("reads an encoded subject and a quoted-printable plain-text part of a multipart message", () => {
    const raw = [
      "Return-Path: <pedidos@powermealstj.com>",
      "From: Power Meals <pedidos@powermealstj.com>",
      "To: Run-261125@smoke.powermealstj.com",
      "Subject: =?UTF-8?Q?Confirma_tu_correo_=E2=80=94_Power?=",
      " =?UTF-8?Q?_Meals?=",
      'Content-Type: multipart/alternative; boundary="----=_Part_1"',
      "",
      "------=_Part_1",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Confirma tu correo para entrar a Power Meals.=0D",
      "https://staging.powermealstj.com/verificar?token=3Dabc123def456abc123def456abc123def4=",
      "56",
      "",
      "------=_Part_1",
      "Content-Type: text/html; charset=UTF-8",
      "",
      "<p>ignored</p>",
      "------=_Part_1--",
      "",
    ].join(CRLF);

    const email = parseEmail("inbound/abc", raw);
    expect(email.to).toBe("run-261125@smoke.powermealstj.com");
    expect(email.subject).toBe("Confirma tu correo — Power Meals");
    expect(firstLink(email).href).toBe(
      "https://staging.powermealstj.com/verificar?token=abc123def456abc123def456abc123def456",
    );
  });

  it("reads a base64 single-part body", () => {
    const body = Buffer.from("Tu pedido #42 está pagado.\n\nhttps://staging.powermealstj.com/pedido/success?order_ref=xyz\n").toString("base64");
    const raw = [
      "To: run@smoke.powermealstj.com",
      "Subject: =?UTF-8?B?" + Buffer.from("Pedido #42 pagado").toString("base64") + "?=",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      body.slice(0, 40),
      body.slice(40),
    ].join(CRLF);

    const email = parseEmail("k", raw);
    expect(email.subject).toBe("Pedido #42 pagado");
    expect(email.text).toContain("está pagado");
    expect(firstLink(email).searchParams.get("order_ref")).toBe("xyz");
  });

  it("fails clearly when an email has no link", () => {
    expect(() => firstLink(parseEmail("k", "Subject: Hola\r\n\r\nsin enlace"))).toThrow('No link in "Hola"');
  });
});
