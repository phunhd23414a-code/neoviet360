// Merchant webhooks over REAL TLS: httpsPost with the pinned lookup must still verify the certificate chain and
// the host name (the URL's host, not the address it connects to). A throwaway CA is made with openssl at run time.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { execFileSync } = require('node:child_process');
const wh = require('../../neoviet360-backend/src/outbox/webhooks');

const HOST = 'merchant-hook.invalid'; // never resolves in DNS: a connection proves the pinned lookup was used
let hasOpenssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { hasOpenssl = false; }
const skip = hasOpenssl ? false : 'openssl is not installed';

let dir;
let ca;
let server;
let port;
const hits = [];

before(async () => {
  if (!hasOpenssl) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nv-tls-'));
  const run = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  // A config file avoids "/CN=..." arguments, which Git Bash rewrites as paths on Windows.
  fs.writeFileSync(path.join(dir, 'ca.cnf'), '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=NeoViet Test CA\n[ext]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n');
  fs.writeFileSync(path.join(dir, 'leaf.cnf'), `[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=${HOST}\n[ext]\nsubjectAltName=DNS:${HOST}\n`);
  run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-config', 'ca.cnf', '-keyout', 'ca.key', '-out', 'ca.crt');
  run('req', '-newkey', 'rsa:2048', '-nodes', '-config', 'leaf.cnf', '-keyout', 'leaf.key', '-out', 'leaf.csr');
  run('x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-extfile', 'leaf.cnf', '-extensions', 'ext', '-out', 'leaf.crt');
  ca = fs.readFileSync(path.join(dir, 'ca.crt'));
  server = https.createServer({ key: fs.readFileSync(path.join(dir, 'leaf.key')), cert: fs.readFileSync(path.join(dir, 'leaf.crt')) }, (req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { hits.push({ sni: req.socket.servername, host: req.headers.host, body }); res.writeHead(204); res.end(); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(async () => {
  if (server) { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const lookup = wh.makeSafeLookup({ resolve: async () => [{ address: '127.0.0.1', family: 4 }], isAllowed: (ip) => ip === '127.0.0.1' });
const trusting = (options, cb) => https.request({ ...options, ca }, cb);
const post = (host, requestFn) => wh.httpsPost(`https://${host}/hook`, { body: '{"ok":true}', timeoutMs: 5_000, lookup, port, requestFn });

test('delivers over TLS to the pinned address with the merchant host as SNI', { skip }, async () => {
  assert.deepEqual(await post(HOST, trusting), { status: 204 });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].sni, HOST);
  assert.ok(hits[0].host.startsWith(HOST));
  assert.equal(hits[0].body, '{"ok":true}');
});

test('refuses a certificate from an unknown CA, and one issued for another host', { skip }, async () => {
  hits.length = 0;
  await assert.rejects(post(HOST, https.request), (e) => /CERT|SIGNATURE|ISSUER/.test(e.code));
  await assert.rejects(post('other-shop.invalid', trusting), (e) => e.code === 'ERR_TLS_CERT_ALTNAME_INVALID');
  assert.equal(hits.length, 0, 'the signed payload never reached the wrong server');
});
