const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const wh = require('../../neoviet360-backend/src/outbox/webhooks');

// ---- Finding 2: every textual form of an embedded private IPv4 is caught --------------------------------

const PRIVATE = [
  '::ffff:a00:1', '::ffff:7f00:1', '[::ffff:c0a8:101]', '::ffff:0:a00:1', '::a00:1', '64:ff9b::a00:1',
  '64:ff9b::127.0.0.1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '0:0:0:0:0:ffff:a9fe:a9fe',
  '0000:0000:0000:0000:0000:ffff:7f00:0001', '::FFFF:7F00:1', '::127.0.0.1', '2002:a00:1::1', '2002:7f00:1::',
  '::', '::1', '0:0:0:0:0:0:0:1', 'fe80::1%eth0', 'fe80::1', 'fec0::1', 'ff02::1', 'fd12:3456::1', 'FC00::1',
  '2001:db8::1', '2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '100::1', '64:ff9b:1::1', '3fff::1',
  '10.1.2.3', '172.16.0.1', '192.168.0.1', '127.0.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
  '192.0.0.8', '192.0.2.1', '198.51.100.7', '203.0.113.9', '198.18.0.1', '224.0.0.1', '240.0.0.1', '255.255.255.255',
  'not-an-ip', '', '1.2.3', '::ffff:1:2:3:4:5',
];
const PUBLIC = [
  '8.8.8.8', '93.184.216.34', '172.32.0.1', '::ffff:808:808', '::ffff:8.8.8.8', '64:ff9b::808:808',
  '2606:4700::1111', '2a00:1450:4001:80b::200e', '2002:808:808::1', '[2606:4700:4700::1001]',
];

test('private, reserved and embedded-private addresses are recognised in every IPv6 notation', () => {
  for (const ip of PRIVATE) assert.equal(wh.isPrivateAddress(ip), true, `should be private: ${ip}`);
  for (const ip of PUBLIC) assert.equal(wh.isPrivateAddress(ip), false, `should be public: ${ip}`);
});

test('IPv6 parsing expands compressed, dotted and zoned forms', () => {
  assert.deepEqual(wh.parseIPv6('::ffff:10.0.0.1'), [0, 0, 0, 0, 0, 0xffff, 0x0a00, 0x0001]);
  assert.deepEqual(wh.parseIPv6('[::ffff:c0a8:101]'), [0, 0, 0, 0, 0, 0xffff, 0xc0a8, 0x0101]);
  assert.deepEqual(wh.parseIPv6('fe80::1%25eth0'.replace('%25', '%')), [0xfe80, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(wh.embeddedIPv4(wh.parseIPv6('64:ff9b::a00:1')), [10, 0, 0, 1]);
  assert.deepEqual(wh.embeddedIPv4(wh.parseIPv6('::ffff:0:a00:1')), [10, 0, 0, 1]);
  assert.deepEqual(wh.embeddedIPv4(wh.parseIPv6('2002:c0a8:101::1')), [192, 168, 1, 1]);
  assert.equal(wh.embeddedIPv4(wh.parseIPv6('2606:4700::1111')), null);
  assert.equal(wh.parseIPv6('1::2::3'), null);
});

test('webhook URLs with hex-mapped, compatible, NAT64 or numeric-encoded private hosts are rejected', () => {
  for (const bad of [
    'https://[::ffff:a00:1]/h', 'https://[::ffff:7f00:1]/h', 'https://[::ffff:c0a8:101]/h', 'https://[::ffff:0:a00:1]/h',
    'https://[::a00:1]/h', 'https://[64:ff9b::a00:1]/h', 'https://[::ffff:127.0.0.1]/h', 'https://[::ffff:169.254.169.254]/h',
    'https://[2002:a9fe:a9fe::1]/h', 'https://[fd00::1]/h', 'https://[::]/h',
    'https://0x7f.0.0.1/h', 'https://2130706433/h', 'https://017700000001/h', 'https://127.1/h', 'https://localhost./h',
  ]) {
    assert.throws(() => wh.validateWebhookUrl(bad), Error, bad);
  }
  assert.equal(wh.validateWebhookUrl('https://[2606:4700::1111]/h'), 'https://[2606:4700::1111]/h');
  assert.equal(wh.validateWebhookUrl('https://8.8.8.8/h'), 'https://8.8.8.8/h');
});

// ---- Finding 1: the socket connects only to an address the lookup checked ---------------------------------

const lookupP = (fn, host, opts) => new Promise((resolve, reject) => {
  fn(host, opts, (err, address, family) => (err ? reject(err) : resolve(opts && opts.all ? address : { address, family })));
});

test('the safe lookup refuses private results (any form, any position) and passes public ones through', async () => {
  const mk = (addrs) => wh.makeSafeLookup({ resolve: async () => addrs });
  for (const addrs of [
    [{ address: '10.0.0.7', family: 4 }],
    [{ address: '::ffff:a00:1', family: 6 }],
    [{ address: '64:ff9b::7f00:1', family: 6 }],
    [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }], // one bad address poisons all
    [],
  ]) {
    await assert.rejects(lookupP(mk(addrs), 'shop.example.com', { all: true }), (e) => /private|resolve/.test(e.message));
  }
  const err = await lookupP(mk([{ address: '169.254.169.254', family: 4 }]), 'x.example', {}).catch((e) => e);
  assert.equal(err.code, 'ERR_WEBHOOK_PRIVATE_ADDRESS');
  const two = [{ address: '93.184.216.34', family: 4 }, { address: '2606:4700::1111', family: 6 }];
  assert.deepEqual(await lookupP(mk(two), 'shop.example.com', { all: true }), two);
  assert.deepEqual(await lookupP(mk(two), 'shop.example.com', {}), { address: '93.184.216.34', family: 4 });
  assert.deepEqual(await lookupP(mk(two), 'shop.example.com', 4), { address: '93.184.216.34', family: 4 });
});

let server;
let port;
const hits = [];
let connections = 0;
before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      hits.push({ url: req.url, host: req.headers.host, headers: req.headers, body, remote: req.socket.remoteAddress });
      if (req.url === '/redirect') { res.writeHead(302, { Location: 'http://169.254.169.254/' }); return res.end(); }
      if (req.url === '/hang') return; // never answers
      if (req.url === '/huge') {
        res.writeHead(200);
        const chunk = Buffer.alloc(16 * 1024, 120);
        let sent = 0;
        const pump = () => { while (sent < 4096 && res.write(chunk)) sent += 1; if (sent < 4096) res.once('drain', pump); else res.end(); };
        return pump();
      }
      res.writeHead(204); res.end();
    });
  });
  server.on('connection', () => { connections += 1; });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(async () => { if (server) { server.closeAllConnections(); await new Promise((r) => server.close(r)); } });

// The real httpsPost code path over plain http to a local server (requestFn/port are the only test seams).
// The test hostname does not exist in DNS, so a successful connection proves the socket used our lookup.
const post = (path, lookup, extra = {}) => wh.httpsPost(`https://merchant-hook.invalid${path}`, {
  headers: { 'Content-Type': 'application/json', 'X-Test': '1' }, body: '{"ok":true}', timeoutMs: 2_000, lookup,
  requestFn: http.request, port, ...extra,
});
const loopbackOnly = (ip) => ip === '127.0.0.1';

test('a private DNS answer is refused at connect time: no connection is opened', async () => {
  const before_ = connections;
  const calls = [];
  const lookup = wh.makeSafeLookup({ resolve: async (h) => { calls.push(h); return [{ address: '127.0.0.1', family: 4 }]; } });
  await assert.rejects(post('/h', lookup), (e) => e.code === 'ERR_WEBHOOK_PRIVATE_ADDRESS');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls, ['merchant-hook.invalid']);
  assert.equal(connections, before_);
});

test('DNS rebinding cannot swap the address: the one checked resolution is the one connected to', async () => {
  // First answer is "public" (allowed by the test policy), any later answer would be private: only one
  // resolution happens per request, and the socket connects to exactly that address.
  let n = 0;
  const resolve = async () => { n += 1; return [{ address: n === 1 ? '127.0.0.1' : '10.0.0.7', family: 4 }]; };
  const lookup = wh.makeSafeLookup({ resolve, isAllowed: loopbackOnly });
  const startHits = hits.length;
  const res = await post('/ok?x=1', lookup);
  assert.equal(res.status, 204);
  assert.equal(n, 1);
  const hit = hits[startHits];
  assert.equal(hit.url, '/ok?x=1');
  assert.equal(hit.host, `merchant-hook.invalid:${port}`); // hostname kept for Host (and SNI over TLS)
  assert.equal(hit.remote, '127.0.0.1');
  assert.equal(hit.body, '{"ok":true}');
  assert.equal(hit.headers['content-length'], '11');
  // A second request resolves again and is refused before connecting.
  const c = connections;
  await assert.rejects(post('/ok', lookup), /private/);
  assert.equal(connections, c);
});

test('redirects are not followed, slow endpoints time out, big bodies are cut off', async () => {
  const lookup = wh.makeSafeLookup({ resolve: async () => [{ address: '127.0.0.1', family: 4 }], isAllowed: loopbackOnly });
  const startHits = hits.length;
  assert.equal((await post('/redirect', lookup)).status, 302);
  assert.equal(hits.length, startHits + 1); // the Location was never requested
  const t0 = Date.now();
  await assert.rejects(post('/hang', lookup, { timeoutMs: 300 }), (e) => e.code === 'ETIMEDOUT');
  assert.ok(Date.now() - t0 < 2_000);
  const big = await post('/huge', lookup, { maxResponseBytes: 64 * 1024 });
  assert.equal(big.status, 200);
});

test('the response body cap is enforced on bytes actually read, not only on the status', async () => {
  const lookup = wh.makeSafeLookup({ resolve: async () => [{ address: '127.0.0.1', family: 4 }], isAllowed: loopbackOnly });
  // Count every byte the response stream hands to the transport (the server offers 64 MiB).
  let bytesRead = 0;
  let ended = false;
  const countingRequest = (opts, cb) => http.request(opts, (res) => {
    res.on('data', (c) => { bytesRead += c.length; });
    res.on('end', () => { ended = true; });
    cb(res);
  });
  for (const cap of [1, 32 * 1024, 64 * 1024]) {
    bytesRead = 0;
    ended = false;
    const res = await post('/huge', lookup, { maxResponseBytes: cap, requestFn: countingRequest });
    assert.equal(res.status, 200);
    await new Promise((r) => setTimeout(r, 50)); // anything still buffered would show up here
    assert.ok(bytesRead > cap, `cap ${cap}: read ${bytesRead} bytes, the cap must have been crossed to stop`);
    // At most one socket read past the cap (a read is <= 64 KiB), far below the 64 MiB offered.
    assert.ok(bytesRead <= cap + 64 * 1024, `cap ${cap}: read ${bytesRead} bytes`);
    assert.equal(ended, false, 'the body was cut off, never read to the end');
  }
});

test('without a lookup the transport refuses to run', async () => {
  await assert.rejects(wh.httpsPost('https://shop.example.com/h', {}), /lookup/);
});

// ---- Finding 3: the handler fits the time budget and isolates a failing merchant --------------------------

const ev = (id, merchantId) => ({ id, payload: { merchantId, event: { id: `evt_${id}`, type: 'payment_intent.paid', data: { id } } } });
const endpoints = { a: 'https://a.example.com/h', b: 'https://b.example.com/h', c: 'https://c.example.com/h' };
const loadEndpoint = async (m) => ({ url: endpoints[m] || `https://${m}.example.com/h`, secret: 's' });

test('requests stop at the budget; the untried rest is deferred and each timeout is capped by what remains', async () => {
  let clock = 1_000_000;
  const timeouts = [];
  const transport = async (_u, req) => { timeouts.push(req.timeoutMs); clock += 7_000; return { status: 200 }; };
  const deliver = wh.makeWebhookHandler({ loadEndpoint, transport, lookup: async () => [], now: () => clock, budgetMs: 18_000, timeoutMs: 10_000 });
  const events = Array.from({ length: 20 }, (_, i) => ev(`e${i}`, `m${i}`));
  const out = await deliver(events);
  assert.deepEqual(out.delivered, ['e0', 'e1', 'e2']); // 0 s, 7 s, 14 s; at 21 s the budget is spent
  assert.equal(out.deferred.length, 17);
  assert.equal(out.failed.length, 0);
  assert.deepEqual(timeouts, [10_000, 10_000, 4_000]);
});

test("an external deadline (the dispatcher's overall limit) caps the budget", async () => {
  let clock = 0;
  const transport = async () => { clock += 3_000; return { status: 200 }; };
  const deliver = wh.makeWebhookHandler({ loadEndpoint, transport, now: () => clock, budgetMs: 18_000, deadline: () => 5_000 });
  const out = await deliver([ev('1', 'a'), ev('2', 'b'), ev('3', 'c')]);
  assert.deepEqual(out.delivered, ['1', '2']);
  assert.deepEqual(out.deferred, ['3']);
});

test("one merchant's outage defers only that merchant's events; other merchants are still delivered", async () => {
  const calls = [];
  const transport = async (url) => {
    calls.push(url);
    if (url.startsWith('https://a.')) { const e = new Error('connect ECONNREFUSED'); e.code = 'ECONNREFUSED'; throw e; }
    if (url.startsWith('https://c.')) return { status: 503 };
    return { status: 200 };
  };
  const deliver = wh.makeWebhookHandler({ loadEndpoint, transport });
  const out = await deliver([ev('a1', 'a'), ev('b1', 'b'), ev('a2', 'a'), ev('c1', 'c'), ev('a3', 'a'), ev('c2', 'c'), ev('b2', 'b')]);
  assert.deepEqual(out.failed.map((f) => f.id), ['a1', 'c1']);
  assert.deepEqual(out.deferred, ['a2', 'a3', 'c2']);
  assert.deepEqual(out.delivered, ['b1', 'b2']);
  assert.equal(calls.filter((u) => u.startsWith('https://a.')).length, 1); // the down host is tried once
});

test('a permanent 4xx fails only that event; the same host keeps getting the next ones', async () => {
  let n = 0;
  const transport = async () => ({ status: (n += 1) === 1 ? 410 : 200 });
  const deliver = wh.makeWebhookHandler({ loadEndpoint, transport });
  const out = await deliver([ev('1', 'a'), ev('2', 'a')]);
  assert.deepEqual(out.failed.map((f) => f.id), ['1']);
  assert.deepEqual(out.delivered, ['2']);
  assert.deepEqual(out.deferred, []);
});

test('the dispatcher leases webhook events in small batches', () => {
  const { BATCH_SIZES } = require('../../neoviet360-backend/src/outbox/dispatcher');
  assert.ok(BATCH_SIZES['merchant.webhook'] <= 20);
  assert.equal(BATCH_SIZES['aml.transaction'], 15);
});
