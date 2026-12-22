"use strict";
/**
 * Outgoing merchant webhooks (payment_intent.paid / payment_intent.overpaid).
 *
 * The event is enqueued in the same transaction that changes the payment intent's status, and only when the
 * merchant has an outbound URL configured at that moment. The dispatcher signs and POSTs each event:
 *   X-NeoViet-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 *   X-NeoViet-Event-Id:  stable id for receiver-side dedupe (at-least-once delivery)
 * Receivers should reject signatures older than 5 minutes.
 */
const crypto = require("node:crypto");
const dns = require("node:dns").promises;
const net = require("node:net");
const outbox = require("./outbox");

const TOPIC = "merchant.webhook";
const EVENT_TYPES = Object.freeze({ PAID: "payment_intent.paid", OVERPAID: "payment_intent.overpaid" });

function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === "::" || v === "::1") return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v);
  }
  return true; // not an IP: treat as unsafe
}

/** Static checks: https, default port, no credentials, not a literal private/loopback address or local name. */
function validateWebhookUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || "").trim());
  } catch {
    throw new Error("Webhook URL is not a valid URL");
  }
  if (u.protocol !== "https:") throw new Error("Webhook URL must use https");
  if (u.username || u.password) throw new Error("Webhook URL must not contain credentials");
  if (u.port && u.port !== "443") throw new Error("Webhook URL must use the default https port");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Webhook URL must point to a public host");
  }
  if (net.isIP(host) && isPrivateAddress(host)) throw new Error("Webhook URL must point to a public address");
  if (u.toString().length > 500) throw new Error("Webhook URL is too long");
  return u.toString();
}

/** Resolve at delivery time and refuse private targets (a public name can point at an internal address). */
async function assertPublicTarget(url, lookup = dns.lookup) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
    throw new Error("webhook target resolves to a private address");
  }
}

function sign(secret, timestamp, rawBody) {
  const mac = crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  return `t=${timestamp},v1=${mac}`;
}

/** Receiver-side check (documented for merchants and used in tests). */
function verifySignature(secret, header, rawBody, { nowSeconds = Math.floor(Date.now() / 1000), toleranceSeconds = 300 } = {}) {
  const parts = Object.fromEntries(String(header || "").split(",").map((p) => p.split("=", 2)));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1 || Math.abs(nowSeconds - t) > toleranceSeconds) return false;
  const expected = sign(secret, t, rawBody).split("v1=")[1];
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(String(parts.v1), "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Enqueue the status change of a payment intent inside its transaction. Returns false (and writes
 * nothing) when the status is not webhook-worthy or the merchant has no outbound URL.
 */
async function enqueueIntentStatus(db, { merchantId, intent, status, receivedAmountVnd, paidAt, webhookUrl }) {
  const type = EVENT_TYPES[status];
  if (!type) return false;
  // `webhookUrl` from an already-loaded merchant row saves a query inside the money transaction; when the
  // caller does not have it (undefined), look it up.
  if (webhookUrl === undefined) {
    const rows = await db.query(
      "SELECT outbound_webhook_url FROM merchants WHERE id = $1 AND outbound_webhook_url IS NOT NULL",
      [merchantId]
    );
    webhookUrl = rows.length ? rows[0].outbound_webhook_url : null;
  }
  if (!webhookUrl) return false;
  const eventId = `evt_${intent.id}_${status}_${String(receivedAmountVnd)}`;
  return outbox.enqueue(db, {
    topic: TOPIC,
    aggregateId: intent.id,
    idempotencyKey: eventId,
    payload: {
      merchantId,
      event: {
        id: eventId,
        type,
        created: Math.floor(Date.now() / 1000),
        data: {
          id: intent.id,
          referenceCode: intent.referenceCode,
          status,
          amountVnd: String(intent.amountVnd),
          receivedAmountVnd: String(receivedAmountVnd),
          paidAt: paidAt ? new Date(paidAt).toISOString() : null,
        },
      },
    },
  });
}

/**
 * Dispatcher handler. `loadEndpoint(merchantId)` returns `{ url, secret }` (decrypted) or null when the merchant
 * removed its endpoint since, in which case the event is acknowledged without sending.
 */
function makeWebhookHandler({ loadEndpoint, fetchFn = fetch, lookup, timeoutMs = 10_000, now = () => Date.now() }) {
  return async function deliver(events) {
    const delivered = [];
    const failed = [];
    for (const e of events) {
      try {
        const endpoint = await loadEndpoint(e.payload.merchantId);
        if (!endpoint) { delivered.push(e.id); continue; }
        const url = validateWebhookUrl(endpoint.url);
        await assertPublicTarget(url, lookup);
        const body = JSON.stringify(e.payload.event);
        const ts = Math.floor(now() / 1000);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let resp;
        try {
          resp = await fetchFn(url, {
            method: "POST",
            redirect: "manual", // a redirect could point anywhere; the merchant must give the final URL
            headers: {
              "Content-Type": "application/json",
              "User-Agent": "NeoViet360-Webhooks/1.0",
              "X-NeoViet-Event-Id": e.payload.event.id,
              "X-NeoViet-Signature": sign(endpoint.secret, ts, body),
            },
            body,
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }
        if (resp.status >= 200 && resp.status < 300) delivered.push(e.id);
        else failed.push({ id: e.id, error: new Error(`merchant endpoint answered HTTP ${resp.status}`) });
      } catch (err) {
        failed.push({ id: e.id, error: err });
      }
    }
    return { delivered, failed };
  };
}

module.exports = {
  TOPIC, EVENT_TYPES, isPrivateAddress, validateWebhookUrl, assertPublicTarget, sign, verifySignature,
  enqueueIntentStatus, makeWebhookHandler,
};
