"use strict";
/**
 * Outgoing merchant webhooks (payment_intent.paid / payment_intent.overpaid / payment_intent.expired).
 *
 * The event is enqueued in the same transaction that changes the payment intent's status, and only when the
 * merchant has an outbound URL configured at that moment. The dispatcher signs and POSTs each event:
 *   X-NeoViet-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 *   X-NeoViet-Event-Id:  stable id for receiver-side dedupe (at-least-once delivery)
 * Receivers should reject signatures older than 5 minutes.
 *
 * SSRF: the POST goes through node:https with a custom `lookup`, so the address the socket connects to is
 * exactly an address that was checked (no second, unchecked DNS resolution between check and connect).
 */
const crypto = require("node:crypto");
const dns = require("node:dns").promises;
const https = require("node:https");
const net = require("node:net");
const outbox = require("./outbox");
const { outgoingHeaders } = require("../observability/context");

const TOPIC = "merchant.webhook";
const EVENT_TYPES = Object.freeze({
  PAID: "payment_intent.paid",
  OVERPAID: "payment_intent.overpaid",
  EXPIRED: "payment_intent.expired",
});

// ---------------------------------------------------------------------------------------------------------
// Address classification
// ---------------------------------------------------------------------------------------------------------

function parseIPv4(s) {
  if (!net.isIPv4(s)) return null;
  return s.split(".").map(Number);
}

/** Expand any valid IPv6 text form (compressed, embedded dotted IPv4, zone id) into 8 16-bit groups. */
function parseIPv6(s) {
  let v = String(s).replace(/^\[|\]$/g, "");
  const zone = v.indexOf("%");
  if (zone !== -1) v = v.slice(0, zone);
  if (!net.isIPv6(v)) return null;
  v = v.toLowerCase();
  // Embedded dotted IPv4 tail (e.g. ::ffff:10.0.0.1, 64:ff9b::192.168.0.1) -> two hex groups.
  const dotted = v.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const q = parseIPv4(dotted[2]);
    if (!q) return null;
    v = `${dotted[1]}${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`;
  }
  const halves = v.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill("0"), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

function v4FromGroups(hi, lo) {
  return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
}

function isPrivateV4([a, b, c]) {
  return a === 0 // "this" network
    || a === 10
    || a === 127
    || (a === 100 && b >= 64 && b <= 127) // CGNAT
    || (a === 169 && b === 254) // link-local, cloud metadata
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && c === 0) // IETF protocol assignments
    || (a === 192 && b === 0 && c === 2) // TEST-NET-1
    || (a === 192 && b === 88 && c === 99) // 6to4 relay anycast
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19)) // benchmarking
    || (a === 198 && b === 51 && c === 100) // TEST-NET-2
    || (a === 203 && b === 0 && c === 113) // TEST-NET-3
    || a >= 224; // multicast, reserved, broadcast
}

/**
 * IPv4 address embedded in an IPv6 address, for the forms that make a socket reach that IPv4 host:
 * IPv4-mapped ::ffff:0:0/96, IPv4-translated ::ffff:0:0:0/96, IPv4-compatible ::/96 (deprecated),
 * NAT64 well-known prefix 64:ff9b::/96 and 6to4 2002::/16. Returns null when there is none.
 */
function embeddedIPv4(g) {
  const zero = (from, to) => g.slice(from, to).every((x) => x === 0);
  if (zero(0, 5) && g[5] === 0xffff) return v4FromGroups(g[6], g[7]); // ::ffff:a.b.c.d
  if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return v4FromGroups(g[6], g[7]); // ::ffff:0:a.b.c.d
  if (zero(0, 6)) return v4FromGroups(g[6], g[7]); // ::a.b.c.d (also :: and ::1 -> 0.0.0.x, private)
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return v4FromGroups(g[6], g[7]); // 64:ff9b::a.b.c.d
  if (g[0] === 0x2002) return v4FromGroups(g[1], g[2]); // 6to4
  return null;
}

function isPrivateV6(g) {
  const v4 = embeddedIPv4(g);
  if (v4) return isPrivateV4(v4);
  // Only global unicast 2000::/3 is reachable on the public Internet ...
  if ((g[0] & 0xe000) !== 0x2000) return true; // ::/8 rest, fc00::/7 ULA, fe80::/10, ff00::/8, 64:ff9b:1::/48 ...
  // ... minus its special-purpose blocks.
  if (g[0] === 0x2001 && g[1] === 0x0000) return true; // Teredo (embeds an obfuscated IPv4)
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x2001 && g[1] === 0x0002 && g[2] === 0) return true; // benchmarking
  if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0010) return true; // ORCHID
  if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0020) return true; // ORCHIDv2
  if (g[0] === 0x3fff && g[1] <= 0x0fff) return true; // documentation (3fff::/20)
  return false;
}

/** True for anything a webhook must not reach (private, loopback, link-local, reserved, or not an IP at all). */
function isPrivateAddress(ip) {
  const v4 = parseIPv4(String(ip));
  if (v4) return isPrivateV4(v4);
  const v6 = parseIPv6(String(ip));
  if (v6) return isPrivateV6(v6);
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
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Webhook URL must point to a public host");
  }
  if (net.isIP(host) && isPrivateAddress(host)) throw new Error("Webhook URL must point to a public address");
  if (u.toString().length > 500) throw new Error("Webhook URL is too long");
  return u.toString();
}

function privateAddressError(hostname) {
  const err = new Error(`webhook target ${hostname} resolves to a private address`);
  err.code = "ERR_WEBHOOK_PRIVATE_ADDRESS";
  return err;
}

/** Resolve and refuse private targets (kept for callers that want an early check; delivery uses safeLookup). */
async function assertPublicTarget(url, lookup = dns.lookup) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true, verbatim: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw privateAddressError(host);
}

/**
 * `lookup` for net/tls/https: resolves the hostname with `resolve` (dns.promises.lookup by default), refuses
 * the connection when ANY resolved address is not allowed, and hands only the checked addresses to the socket.
 * The request keeps the hostname, so TLS SNI, certificate verification and the Host header are unchanged.
 */
function makeSafeLookup({ resolve = dns.lookup, isAllowed = (ip) => !isPrivateAddress(ip) } = {}) {
  return function safeLookup(hostname, options, callback) {
    if (typeof options === "function") { callback = options; options = {}; }
    const opts = typeof options === "number" ? { family: options } : (options || {});
    const literal = net.isIP(hostname);
    Promise.resolve()
      .then(() => (literal ? [{ address: hostname, family: literal }] : resolve(hostname, { all: true, verbatim: true, family: opts.family || 0 })))
      .then((res) => {
        const list = (Array.isArray(res) ? res : [res]).filter(Boolean)
          .map((a) => (typeof a === "string" ? { address: a } : a))
          .map((a) => ({ address: a.address, family: a.family || net.isIP(a.address) }));
        if (!list.length) {
          const err = new Error(`webhook target ${hostname} did not resolve`);
          err.code = "ENOTFOUND";
          throw err;
        }
        if (list.some((a) => !a.family || !isAllowed(a.address))) throw privateAddressError(hostname);
        return list;
      })
      .then(
        (list) => (opts.all ? callback(null, list) : callback(null, list[0].address, list[0].family)),
        (err) => callback(err)
      );
  };
}

/**
 * POST `body` to `url` over https, connecting only to addresses that `lookup` approved. Never follows
 * redirects (node:https does not), aborts after `timeoutMs` (connect + response), and reads at most
 * `maxResponseBytes` of the response, which is discarded. Resolves `{ status }`.
 * `requestFn` and `port` exist so tests can drive the same code path against a local plain-http server.
 */
function httpsPost(url, { headers = {}, body = "", timeoutMs = 10_000, lookup, maxResponseBytes = 64 * 1024, requestFn = https.request, port } = {}) {
  if (typeof lookup !== "function") return Promise.reject(new Error("httpsPost needs a lookup"));
  const u = new URL(url);
  const hostname = u.hostname.replace(/^\[|\]$/g, "");
  const payload = Buffer.from(body);
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finish = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    const req = requestFn({
      hostname,
      port: port || u.port || 443,
      path: `${u.pathname}${u.search}`,
      method: "POST",
      lookup,
      agent: false, // a fresh connection per request, always through `lookup`
      servername: net.isIP(hostname) ? undefined : hostname,
      headers: { ...headers, "Content-Length": payload.length },
    }, (res) => {
      let seen = 0;
      res.on("data", (chunk) => {
        seen += chunk.length;
        if (seen > maxResponseBytes) { finish(resolve, { status: res.statusCode }); res.destroy(); }
      });
      res.on("end", () => finish(resolve, { status: res.statusCode }));
      res.on("error", (err) => finish(reject, err));
      res.on("close", () => finish(resolve, { status: res.statusCode }));
    });
    timer = setTimeout(() => {
      const err = new Error(`webhook request timed out after ${timeoutMs} ms`);
      err.code = "ETIMEDOUT";
      finish(reject, err);
      req.destroy(err);
    }, timeoutMs);
    req.on("error", (err) => finish(reject, err));
    req.end(payload);
  });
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
  return outbox.enqueue(db, { topic: TOPIC, ...intentEvent({ merchantId, intent, status, receivedAmountVnd, paidAt }) });
}

/** The outbox row (aggregateId, idempotencyKey, payload) of an intent status change. */
function intentEvent({ merchantId, intent, status, receivedAmountVnd, paidAt }) {
  const eventId = `evt_${intent.id}_${status}_${String(receivedAmountVnd)}`;
  return {
    aggregateId: intent.id,
    idempotencyKey: eventId,
    payload: {
      merchantId,
      event: {
        id: eventId,
        type: EVENT_TYPES[status],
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
  };
}

/**
 * Explicit expiry: moves up to `limit` CREATED intents whose `expires_at` has passed to EXPIRED and enqueues
 * one `payment_intent.expired` per intent for merchants with an outbound URL. Must run inside ONE database
 * transaction (`db` is that transaction), so the status change and its events commit together. Idempotent: the
 * conditional UPDATE only matches CREATED rows, a concurrent sweep skips locked rows, and the event's
 * idempotency key is unique. Only CREATED expires (an UNDERPAID intent keeps waiting for the rest, as on read).
 * `expires_at` is a UTC `timestamp without time zone` (Prisma), so `now` is compared in UTC.
 *
 * Set-based: at most two statements whatever the number of intents (one UPDATE ... RETURNING, one multi-row
 * INSERT ... ON CONFLICT DO NOTHING), so a full sweep stays far inside a short transaction timeout.
 */
async function expireDueIntents(db, { limit = 100, now = new Date() } = {}) {
  const rows = await db.query(
    `WITH due AS (
       SELECT id FROM payment_intents
        WHERE status = 'CREATED' AND expires_at <= ($1::timestamptz AT TIME ZONE 'UTC')
        ORDER BY expires_at, id
        LIMIT $2
        FOR UPDATE SKIP LOCKED)
     UPDATE payment_intents p
        SET status = 'EXPIRED', updated_at = ($1::timestamptz AT TIME ZONE 'UTC')
       FROM due, merchants m
      WHERE p.id = due.id AND p.status = 'CREATED' AND m.id = p.merchant_id
      RETURNING p.id, p.merchant_id, p.reference_code, p.amount_vnd, p.received_amount_vnd, m.outbound_webhook_url`,
    [new Date(now).toISOString(), limit]
  );
  const events = rows
    .filter((r) => r.outbound_webhook_url)
    .map((r) => intentEvent({
      merchantId: r.merchant_id,
      intent: { id: r.id, referenceCode: r.reference_code, amountVnd: r.amount_vnd },
      status: "EXPIRED",
      receivedAmountVnd: r.received_amount_vnd ?? 0,
      paidAt: null,
    }));
  let enqueued = 0;
  if (events.length) {
    const inserted = await db.query(
      `INSERT INTO outbox_events (topic, aggregate_id, payload, idempotency_key)
       SELECT $1, t.aggregate_id, t.payload::jsonb, t.idempotency_key
         FROM unnest($2::text[], $3::text[], $4::text[]) AS t(aggregate_id, payload, idempotency_key)
       ON CONFLICT (topic, idempotency_key) DO NOTHING
       RETURNING id`,
      [
        TOPIC,
        events.map((e) => String(e.aggregateId)),
        events.map((e) => JSON.stringify(e.payload)),
        events.map((e) => e.idempotencyKey),
      ]
    );
    enqueued = inserted.length;
  }
  return { expired: rows.length, enqueued };
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

const LOOKUP_TIMED_OUT = Symbol("lookup timed out");

/** `promise`, or LOOKUP_TIMED_OUT once `ms` have passed (`wait` is injectable for tests). */
function withinMs(promise, ms, wait) {
  let cancel = () => {};
  const timer = new Promise((resolve) => {
    cancel = wait(ms, () => resolve(LOOKUP_TIMED_OUT));
  });
  return Promise.race([Promise.resolve(promise), timer]).finally(() => cancel());
}

/** Real timer for `withinMs`: calls `fire` after `ms`, returns a cancel function. */
function realWait(ms, fire) {
  const t = setTimeout(fire, Math.max(0, ms));
  return () => clearTimeout(t);
}

/**
 * Dispatcher handler. Endpoints come from `loadEndpoints(merchantIds, { timeoutMs })` (preferred: one bounded
 * query for the whole lease, before any request) returning a Map merchantId -> `{ url, secret }` | null | Error,
 * or from `loadEndpoint(merchantId, { timeoutMs })` per event. A null endpoint means the merchant removed it
 * since, and the event is acknowledged without sending; an Error fails only that merchant's events.
 *
 * Time: the whole call fits in `budgetMs` (and before `deadline()`, the dispatcher's limit for this topic, which
 * already keeps back time to record the outcome); each request gets min(timeoutMs, remaining). Every lookup is
 * bounded too: it may take at most min(lookupTimeoutMs, remaining - 1 s), and when it cannot answer in time the
 * events it was for (and the rest) are returned `deferred` (no attempt spent), never awaited past the deadline.
 * After a transport error or a retryable status from a host, that host's remaining events in this lease are
 * deferred too, so one merchant's outage cannot eat the budget of the others, which are still tried.
 */
function makeWebhookHandler({
  loadEndpoint, loadEndpoints, transport = httpsPost, lookup = dns.lookup, isAllowedAddress, timeoutMs = 10_000,
  lookupTimeoutMs = 5_000, budgetMs = 18_000, deadline, now = () => Date.now(), wait = realWait,
  maxResponseBytes = 64 * 1024,
}) {
  if (typeof loadEndpoint !== "function" && typeof loadEndpoints !== "function") {
    throw new Error("makeWebhookHandler needs loadEndpoints or loadEndpoint");
  }
  const safeLookup = makeSafeLookup({ resolve: lookup, ...(isAllowedAddress ? { isAllowed: isAllowedAddress } : {}) });
  return async function deliver(events) {
    const until = Math.min(now() + budgetMs, typeof deadline === "function" ? deadline() : Infinity);
    const delivered = [];
    const failed = [];
    const deferred = [];
    const lookupBound = () => Math.min(lookupTimeoutMs, until - now() - 1_000);
    let endpoints = null; // Map from the batch lookup, when used
    if (typeof loadEndpoints === "function" && events.length) {
      const limit = lookupBound();
      if (limit < 200) return { delivered, failed, deferred: events.map((e) => e.id) };
      const ids = [...new Set(events.map((e) => String(e.payload.merchantId)))];
      let got;
      try {
        got = await withinMs(loadEndpoints(ids, { timeoutMs: limit }), limit, wait);
      } catch (err) {
        return { delivered, failed: events.map((e) => ({ id: e.id, error: err })), deferred };
      }
      if (got === LOOKUP_TIMED_OUT) return { delivered, failed, deferred: events.map((e) => e.id) };
      endpoints = got instanceof Map ? got : new Map(Object.entries(got || {}));
    }
    const downHosts = new Set();
    for (let i = 0; i < events.length; i += 1) {
      const e = events[i];
      const remaining = until - now();
      if (remaining < 1_000) { deferred.push(...events.slice(i).map((x) => x.id)); break; }
      let host = null;
      let endpoint;
      if (endpoints) {
        endpoint = endpoints.get(String(e.payload.merchantId)) ?? null;
        if (endpoint instanceof Error) { failed.push({ id: e.id, error: endpoint }); continue; }
      } else {
        const limit = lookupBound();
        if (limit < 200) { deferred.push(...events.slice(i).map((x) => x.id)); break; }
        try {
          endpoint = await withinMs(loadEndpoint(e.payload.merchantId, { timeoutMs: limit }), limit, wait);
        } catch (err) {
          failed.push({ id: e.id, error: err });
          continue;
        }
        if (endpoint === LOOKUP_TIMED_OUT) { deferred.push(...events.slice(i).map((x) => x.id)); break; }
      }
      if (!endpoint) { delivered.push(e.id); continue; }
      // The lookup may itself have been slow: measure what is left right before the request, never reuse the
      // value from before an await, so a request can never run past the deadline.
      const left = until - now();
      if (left < 1_000) { deferred.push(...events.slice(i).map((x) => x.id)); break; }
      try {
        const url = validateWebhookUrl(endpoint.url);
        host = new URL(url).hostname.toLowerCase();
        if (downHosts.has(host)) { deferred.push(e.id); continue; }
        const body = JSON.stringify(e.payload.event);
        const ts = Math.floor(now() / 1000);
        const resp = await transport(url, {
          // traceparent / x-request-id let the merchant correlate the delivery with our trace.
          headers: outgoingHeaders({
            "Content-Type": "application/json",
            "User-Agent": "NeoViet360-Webhooks/1.0",
            "X-NeoViet-Event-Id": e.payload.event.id,
            "X-NeoViet-Signature": sign(endpoint.secret, ts, body),
          }),
          body,
          timeoutMs: Math.min(timeoutMs, left),
          lookup: safeLookup,
          maxResponseBytes,
        });
        if (resp.status >= 200 && resp.status < 300) { delivered.push(e.id); continue; }
        // 3xx is never followed: the merchant must configure the final URL.
        failed.push({ id: e.id, error: new Error(`merchant endpoint answered HTTP ${resp.status}`) });
        if (RETRYABLE_STATUS.has(resp.status)) downHosts.add(host);
      } catch (err) {
        failed.push({ id: e.id, error: err });
        if (host && err && err.code !== "ERR_WEBHOOK_PRIVATE_ADDRESS") downHosts.add(host);
      }
    }
    return { delivered, failed, deferred };
  };
}

module.exports = {
  TOPIC, EVENT_TYPES, isPrivateAddress, parseIPv6, embeddedIPv4, validateWebhookUrl, assertPublicTarget,
  makeSafeLookup, httpsPost, sign, verifySignature, enqueueIntentStatus, intentEvent, expireDueIntents, makeWebhookHandler,
};
