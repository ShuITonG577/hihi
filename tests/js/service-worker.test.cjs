const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const origin = 'http://127.0.0.1:8787';
const worker = readFileSync(path.join(__dirname, '../../sw.js'), 'utf8');

function setup() {
  const callbacks = new Map();
  const stored = new Map();
  const state = { puts: 0, rejectPut: false, timers: [] };
  let fetch = async () => new Response('initial');
  const sandbox = vm.createContext({
    self: {
      registration: { scope: origin + '/' }, location: new URL(origin),
      addEventListener: (name, fn) => callbacks.set(name, fn),
      Dayflow: { version: 'test' },
    },
    importScripts() {},
    URL, Headers, Response, AbortController,
    fetch: (...args) => fetch(...args),
    setTimeout: (fn, ms) => { state.timers.push(ms); return setTimeout(fn, 10); },
    clearTimeout,
    caches: {
      open: async () => ({
        match: async key => stored.get(key)?.clone(),
        put: async (key, response) => {
          state.puts++;
          if (state.rejectPut) throw new Error('Cache storage quota');
          stored.set(key, response);
        },
      }),
    },
  });
  vm.runInContext(worker, sandbox);
  return {
    state, stored,
    respondWith(fn) { fetch = fn; },
    async request(url = origin + '/', mode = 'navigate') {
      const event = { request: { method:'GET', mode, url },
        respondWith(value) { this.response = value; }, waitUntil(value) { this.lifetime = value; } };
      callbacks.get('fetch')(event);
      const response = await event.response;
      if (response) assert.ok(event.lifetime, 'cache put is covered by the event lifetime');
      await event.lifetime;
      return response;
    },
  };
}

test('only successful 200 navigation responses replace cached HTML', async () => {
  const app = setup();
  app.respondWith(async () => new Response('offline shell', { status:200 }));
  assert.equal(await (await app.request()).text(), 'offline shell');
  for (const status of [404,500,502]) {
    app.respondWith(async () => new Response('server error', { status }));
    assert.equal(await (await app.request()).text(), 'offline shell');
  }
  assert.equal(app.state.puts, 1);
  assert.equal(await app.request(origin + '/api/health', 'cors'), undefined);
});

test('network-first deadline falls back and cache write errors are handled', async () => {
  const app = setup();
  app.stored.set('./index.html', new Response('cache fallback'));
  app.respondWith(async (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
  assert.equal(await (await app.request()).text(), 'cache fallback');
  assert.ok(app.state.timers.every(time => time >= 3000 && time <= 4000));
  app.state.rejectPut = true;
  app.respondWith(async () => new Response('valid response'));
  assert.equal(await (await app.request()).text(), 'valid response');
});
