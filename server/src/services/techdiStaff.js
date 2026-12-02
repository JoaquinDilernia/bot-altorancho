// Acceso TechDI unificado (2026-12-02). Mismo archivo en todos los bots.
// Quien entra con un email @techdi.com.ar se valida contra el backend de
// BOT-TECHDI (la clave vive solo ahí) y entra como admin, sin estar en la
// lista de agentes de este panel (no aparece para derivar ni en las stats).
// Si TechDI no responde, el login sigue con los usuarios locales de siempre.
export const STAFF_PREFIX = 'techdi:';
const URL_VERIFY = process.env.TECHDI_STAFF_URL || 'https://bot-techdi-production.up.railway.app/api/staff/verify';

export const esStaffEmail = (email) => /@techdi\.com\.ar$/i.test(String(email ?? '').trim());
export const esStaffId = (id) => String(id ?? '').startsWith(STAFF_PREFIX);

/** { id, email, name } si TechDI confirma la clave; null si no (o si no responde). */
export async function verificarStaff(email, password, { fetchFn = globalThis.fetch } = {}) {
  if (!esStaffEmail(email) || !password) return null;
  try {
    const r = await fetchFn(URL_VERIFY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return null;
    const d = await r.json();
    if (!d?.ok || !esStaffEmail(d.email)) return null;
    return { id: STAFF_PREFIX + d.email, email: d.email, name: d.name || 'TechDI' };
  } catch (err) {
    console.warn('[techdi-staff] no se pudo verificar:', err.message);
    return null;
  }
}

/** Datos base del usuario TechDI a partir del id del token (ya firmado por este backend). */
export const staffDesdeId = (id) => (esStaffId(id) ? { id, email: id.slice(STAFF_PREFIX.length), name: 'TechDI' } : null);
