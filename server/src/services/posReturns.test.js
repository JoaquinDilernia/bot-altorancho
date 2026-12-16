import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPosReturnsClient, posApiBase, PosReturnsError } from './posReturns.js';

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url, ...opts, json: opts.body ? JSON.parse(opts.body) : undefined });
    return handler(url, opts);
  };
  fn.calls = calls;
  return fn;
}

const reply = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

const client = (fetchImpl, extra = {}) => createPosReturnsClient({ baseUrl: 'https://pos.test', secret: 's3cr3t', fetchImpl, ...extra });

test('posApiBase agrega /api/pos una sola vez', () => {
  assert.equal(posApiBase('https://pos.test'), 'https://pos.test/api/pos');
  assert.equal(posApiBase('https://pos.test/'), 'https://pos.test/api/pos');
  assert.equal(posApiBase('https://pos.test/api/pos/'), 'https://pos.test/api/pos');
  assert.equal(posApiBase(''), '');
});

test('findPurchase: GET con query y clave del bot', async () => {
  const f = fakeFetch(() => reply(200, { ref: '20610', returnable: [] }));
  const out = await client(f).findPurchase({ ref: '20610', phone: '5491155550000', email: '' });
  assert.deepEqual(out, { ref: '20610', returnable: [] });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'https://pos.test/api/pos/bot/web-returns/purchase?ref=20610&phone=5491155550000');
  assert.equal(f.calls[0].method, 'GET');
  assert.equal(f.calls[0].headers['x-pos-bot-key'], 's3cr3t');
  assert.equal(f.calls[0].body, undefined);
});

test('createWebReturn / createLocalReturn / uploadEvidence / getReturnStatus: rutas y cuerpos', async () => {
  const f = fakeFetch((url) => reply(200, url.endsWith('/evidence') ? { number: 'CW-000001', status: 'pendiente_aprobacion', evidence: 1 } : { id: 'r1', number: 'CW-000001', status: 'pendiente_aprobacion', duplicate: false }));
  const c = client(f);
  await c.createWebReturn({ tnNumber: '1' });
  await c.createLocalReturn({ localName: 'Belgrano' });
  await c.uploadEvidence('r 1', { base64: 'AAA', mimetype: 'image/jpeg' });
  await c.getReturnStatus('r1');
  assert.deepEqual(f.calls.map(x => [x.method, x.url]), [
    ['POST', 'https://pos.test/api/pos/bot/web-returns'],
    ['POST', 'https://pos.test/api/pos/bot/web-returns/local'],
    ['POST', 'https://pos.test/api/pos/bot/web-returns/r%201/evidence'],
    ['GET', 'https://pos.test/api/pos/bot/web-returns/r1'],
  ]);
  assert.deepEqual(f.calls[0].json, { tnNumber: '1' });
  assert.deepEqual(f.calls[2].json, { base64: 'AAA', mimetype: 'image/jpeg' });
  assert.equal(f.calls[0].headers['Content-Type'], 'application/json');
});

test('error HTTP: usa el { error } del backend y guarda el status', async () => {
  const f = fakeFetch(() => reply(403, { error: 'No pudimos validar que el pedido sea tuyo' }));
  await assert.rejects(client(f).findPurchase({ ref: '1' }), (err) => {
    assert.ok(err instanceof PosReturnsError);
    assert.equal(err.status, 403);
    assert.equal(err.code, 'http');
    assert.equal(err.message, 'Sistema de cambios: No pudimos validar que el pedido sea tuyo');
    return true;
  });
  const g = fakeFetch(() => reply(502, '<html>Bad gateway</html>'));
  await assert.rejects(client(g).getReturnStatus('r1'), /Sistema de cambios: error 502/);
});

test('sin configuración no llama a la red', async () => {
  const f = fakeFetch(() => reply(200, {}));
  await assert.rejects(createPosReturnsClient({ baseUrl: '', secret: 'x', fetchImpl: f }).getReturnStatus('r1'), (err) => err.code === 'not_configured' && /POS_API_URL/.test(err.message));
  await assert.rejects(createPosReturnsClient({ baseUrl: 'https://pos.test', secret: '', fetchImpl: f }).getReturnStatus('r1'), /POS_BOT_SECRET/);
  assert.equal(f.calls.length, 0);
});

test('timeout: aborta y da un error legible', async () => {
  const f = (url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  await assert.rejects(client(f, { timeoutMs: 20 }).getReturnStatus('r1'), (err) => {
    assert.equal(err.code, 'timeout');
    assert.match(err.message, /no respondió a tiempo/);
    return true;
  });
});

test('error de red y respuesta no JSON', async () => {
  const f = async () => { throw new Error('ECONNREFUSED'); };
  await assert.rejects(client(f).getReturnStatus('r1'), (err) => err.code === 'network' && /No se pudo conectar.*ECONNREFUSED/.test(err.message));
  const g = fakeFetch(() => reply(200, 'ok'));
  await assert.rejects(client(g).getReturnStatus('r1'), (err) => err.code === 'bad_response');
});

test('el timeout por defecto es 20 s', async () => {
  const { POS_TIMEOUT_MS } = await import('./posReturns.js');
  assert.equal(POS_TIMEOUT_MS, 20000);
});
