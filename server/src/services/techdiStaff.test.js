import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verificarStaff, staffDesdeId, esStaffEmail } from './techdiStaff.js';

const respuesta = (status, body) => async () => ({ ok: status === 200, status, json: async () => body });

test('acceso TechDI: valida contra el backend central', async () => {
  assert.deepEqual(
    await verificarStaff('admin@techdi.com.ar', 'x', { fetchFn: respuesta(200, { ok: true, email: 'admin@techdi.com.ar', name: 'TechDI' }) }),
    { id: 'techdi:admin@techdi.com.ar', email: 'admin@techdi.com.ar', name: 'TechDI' },
  );
  assert.equal(await verificarStaff('admin@techdi.com.ar', 'mal', { fetchFn: respuesta(401, { ok: false }) }), null);
  assert.equal(await verificarStaff('admin@techdi.com.ar', 'x', { fetchFn: async () => { throw new Error('caído'); } }), null);
  // otros dominios ni se consultan
  let llamado = false;
  assert.equal(await verificarStaff('alguien@cliente.com', 'x', { fetchFn: async () => { llamado = true; } }), null);
  assert.equal(llamado, false);
});

test('acceso TechDI: el id del token se reconoce sin buscar en la base', () => {
  assert.deepEqual(staffDesdeId('techdi:admin@techdi.com.ar'), { id: 'techdi:admin@techdi.com.ar', email: 'admin@techdi.com.ar', name: 'TechDI' });
  assert.equal(staffDesdeId('admin@techdi.com.ar'), null);
  assert.equal(esStaffEmail(' Admin@TechDI.com.ar '), true);
});
