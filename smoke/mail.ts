import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";

/** One email as SES receiving stored it, reduced to what the smoke suite checks. */
export type ReceivedEmail = { key: string; to: string; subject: string; text: string };

function decodeQuotedPrintable(body: string): Buffer {
  const bytes: number[] = [];
  const text = body.replace(/=\r?\n/g, "");
  for (let i = 0; i < text.length; i += 1) {
    const hex = text.slice(i + 1, i + 3);
    if (text[i] === "=" && /^[0-9A-F]{2}$/i.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(text[i], "utf8"));
    }
  }
  return Buffer.from(bytes);
}

/** RFC 2047 encoded words, as SES writes a subject with non-ASCII characters. */
function decodeHeader(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_match, _charset, encoding: string, data: string) =>
      encoding.toUpperCase() === "B"
        ? Buffer.from(data, "base64").toString("utf8")
        : decodeQuotedPrintable(data.replace(/_/g, " ")).toString("utf8"),
    );
}

function splitMessage(raw: string): { headers: Map<string, string>; body: string } {
  const at = raw.search(/\r?\n\r?\n/);
  const head = at === -1 ? raw : raw.slice(0, at);
  const body = at === -1 ? "" : raw.slice(at).replace(/^\r?\n\r?\n/, "");
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      const name = line.slice(0, colon).trim().toLowerCase();
      if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
    }
  }
  return { headers, body };
}

function decodeBody(headers: Map<string, string>, body: string): string {
  const encoding = (headers.get("content-transfer-encoding") ?? "").toLowerCase();
  if (encoding === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  if (encoding === "quoted-printable") return decodeQuotedPrintable(body).toString("utf8");
  return body;
}

/** The plain-text body of a single-part or multipart message. */
function textOf(headers: Map<string, string>, body: string): string {
  const type = headers.get("content-type") ?? "text/plain";
  const boundary = type.match(/boundary="?([^";]+)"?/i)?.[1];
  if (!/^multipart\//i.test(type) || !boundary) return decodeBody(headers, body);
  const parts = body.split(`--${boundary}`).slice(1, -1);
  for (const part of parts) {
    const inner = splitMessage(part.replace(/^\r?\n/, ""));
    const innerType = inner.headers.get("content-type") ?? "text/plain";
    if (/^text\/plain/i.test(innerType)) return decodeBody(inner.headers, inner.body);
    if (/^multipart\//i.test(innerType)) return textOf(inner.headers, inner.body);
  }
  return "";
}

export function parseEmail(key: string, raw: string): ReceivedEmail {
  const { headers, body } = splitMessage(raw);
  return {
    key,
    to: (headers.get("to") ?? "").toLowerCase(),
    subject: decodeHeader(headers.get("subject") ?? ""),
    text: textOf(headers, body),
  };
}

/** The first http(s) link in the email body. */
export function firstLink(email: ReceivedEmail): URL {
  const match = email.text.match(/https?:\/\/[^\s<>"]+/);
  if (!match) throw new Error(`No link in "${email.subject}"`);
  return new URL(match[0]);
}

/**
 * Reads the bucket a SES receipt rule writes to. Credentials come from the default AWS chain
 * (AWS_PROFILE), and need only s3:ListBucket and s3:GetObject on that bucket.
 */
export class Mailbox {
  private readonly s3: S3Client;
  private readonly seen = new Set<string>();

  constructor(
    private readonly bucket: string,
    private readonly prefix: string,
    region: string,
  ) {
    this.s3 = new S3Client({ region });
  }

  /** Waits for a new email to `to` whose subject contains `subject`. Each email is returned once. */
  async waitFor(to: string, subject: string, { timeoutMs = 120_000, since = new Date(Date.now() - 5 * 60_000) } = {}) {
    const deadline = Date.now() + timeoutMs;
    const address = to.toLowerCase();
    while (Date.now() < deadline) {
      const listed = await this.s3.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: this.prefix }));
      const fresh = (listed.Contents ?? [])
        .filter((object) => object.Key && !this.seen.has(object.Key) && (object.LastModified ?? new Date(0)) >= since)
        .sort((a, b) => (a.LastModified?.getTime() ?? 0) - (b.LastModified?.getTime() ?? 0));
      for (const object of fresh) {
        const response = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: object.Key }));
        const email = parseEmail(object.Key!, (await response.Body?.transformToString("utf8")) ?? "");
        if (!email.to.includes(address)) continue;
        this.seen.add(object.Key!);
        if (email.subject.includes(subject)) return email;
      }
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
    throw new Error(`No email to ${to} with "${subject}" within ${timeoutMs / 1000}s (bucket ${this.bucket}/${this.prefix})`);
  }
}
