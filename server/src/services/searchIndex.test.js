import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSearchIndex, REBUILD_MS } from './searchIndex.js';

function setup(initial = [{ id: 'a', data: { n: 1 } }, { id: 'b', data: { n: 2 } }]) {
  const state = { loads: 0, listens: 0, since: null, onNext: null, onError: null, unsubs: 0, docs: initial, fail: false };
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const index = createSearchIndex({
    loadAll: async () => {
      state.loads++;
      if (state.fail) throw new Error('load failed');
      return state.docs;
    },
    listenSince: (since, onNext, onError) => {
      state.listens++;
      state.since = since;
      state.onNext = onNext;
      state.onError = onError;
      return () => { state.unsubs++; };
    },
    project: (id, data) => ({ id, ...data }),
    now: clock.now,
  });
  return { state, index, clock };
}

const ids = (entries) => entries.map(e => e.id).sort();

test('carga una sola vez y después sirve de memoria', async () => {
  const { state, index } = setup();
  assert.deepEqual(ids(await index.getEntries()), ['a', 'b']);
  await index.getEntries();
  await index.getEntries();
  assert.equal(state.loads, 1);
  assert.equal(state.listens, 1);
});

test('búsquedas simultáneas comparten la carga', async () => {
  const { state, index } = setup();
  await Promise.all([index.getEntries(), index.getEntries(), index.getEntries()]);
  assert.equal(state.loads, 1);
});

test('el listener arranca desde el inicio de la carga', async () => {
  const { state, index, clock } = setup();
  const t0 = clock.now();
  await index.getEntries();
  assert.equal(state.since.getTime(), t0);
});

test('aplica altas, cambios y bajas que trae el listener', async () => {
  const { state, index } = setup();
  await index.getEntries();
  state.onNext([
    { type: 'modified', id: 'a', data: { n: 10 } },
    { type: 'added', id: 'c', data: { n: 3 } },
    { type: 'removed', id: 'b' },
  ]);
  const entries = await index.getEntries();
  assert.deepEqual(ids(entries), ['a', 'c']);
  assert.equal(entries.find(e => e.id === 'a').n, 10);
  assert.equal(state.loads, 1);
});

test('si el listener falla, la próxima búsqueda recarga', async () => {
  const { state, index } = setup();
  await index.getEntries();
  const orig = console.error; console.error = () => {};
  state.onError(new Error('boom'));
  console.error = orig;
  await index.getEntries();
  assert.equal(state.loads, 2);
});

test('vencido: sirve el índice viejo y reconstruye en segundo plano', async () => {
  const { state, index, clock } = setup();
  await index.getEntries();
  clock.advance(REBUILD_MS);
  state.docs = [{ id: 'z', data: {} }];
  assert.deepEqual(ids(await index.getEntries()), ['a', 'b']);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(ids(await index.getEntries()), ['z']);
  assert.equal(state.loads, 2);
  assert.equal(state.unsubs, 1); // cortó el listener viejo
});

test('una carga fallida sin índice devuelve error y la siguiente reintenta', async () => {
  const { state, index } = setup();
  state.fail = true;
  const orig = console.error; console.error = () => {};
  await assert.rejects(index.getEntries(), /load failed/);
  console.error = orig;
  state.fail = false;
  assert.deepEqual(ids(await index.getEntries()), ['a', 'b']);
});

test('una reconstrucción fallida en segundo plano no tira el proceso', async () => {
  const { state, index, clock } = setup();
  await index.getEntries();
  clock.advance(REBUILD_MS);
  state.fail = true;
  const orig = console.error; console.error = () => {};
  assert.deepEqual(ids(await index.getEntries()), ['a', 'b']);
  await new Promise(r => setImmediate(r));
  console.error = orig;
  state.fail = false;
  await index.getEntries();
  await new Promise(r => setImmediate(r));
  assert.equal(state.loads, 3);
});
