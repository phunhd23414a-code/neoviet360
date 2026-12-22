// sw.js: a deploy must reach returning users (network first, old caches dropped); the cache is only the offline copy.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadWorker({ online = true } = {}) {
  const listeners = {};
  const stores = new Map([['neoviet360-v1', new Map([['http://x/utils/state.js', 'stale']])]]);
  const fetchFn = async (request) => {
    if (!online) throw new TypeError('offline');
    return `fresh ${request.url}`;
  };
  const sandbox = {
    self: { addEventListener: (type, fn) => { listeners[type] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} } },
    fetch: fetchFn,
    caches: {
      open: async (name) => {
        if (!stores.has(name)) stores.set(name, new Map());
        return { addAll: async (urls) => urls.forEach((u) => stores.get(name).set(u.replace('./', 'http://x/'), 'cached')) };
      },
      keys: async () => [...stores.keys()],
      delete: async (name) => stores.delete(name),
      match: async (request) => [...stores.values()].map((s) => s.get(request.url)).find(Boolean)
    }
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../sw.js'), 'utf8'), sandbox);
  const run = async (type) => { let work; listeners[type]({ waitUntil: (p) => { work = p; } }); await work; };
  const get = (url) => new Promise((resolve, reject) => listeners.fetch({ request: { url }, respondWith: (p) => Promise.resolve(p).then(resolve, reject) }));
  return { run, get, stores };
}

test('online: a cached script is still fetched from the network', async () => {
  const worker = loadWorker();
  await worker.run('install');
  assert.equal(await worker.get('http://x/utils/state.js'), 'fresh http://x/utils/state.js');
});

test('activation drops old caches; offline serves the current copy', async () => {
  const worker = loadWorker({ online: false });
  await worker.run('install');
  await worker.run('activate');
  assert.equal(worker.stores.size, 1);
  assert.equal(await worker.get('http://x/utils/state.js'), 'cached');
  await assert.rejects(worker.get('http://x/not-cached.js'));
});
