// Estadísticas de cambios y devoluciones web (solicitudes CW del módulo
// "Cambios web", colección pos_web_returns del punto de venta).
// Período = solicitudes creadas entre start y end. "Pendientes" es la foto
// de ahora, no depende del período.

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Las rechazadas y las derivadas al local no generan movimiento: no suman
// productos ni plata.
const NO_MOVEMENT = new Set(['rechazada', 'derivada_local']);

function ms(v) {
  if (v == null) return null;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v.toDate === 'function') return v.toDate().getTime();
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'object' && typeof v._seconds === 'number') return v._seconds * 1000;
  const t = typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// Momento de cada acción (la primera vez que pasó) según el historial.
export function actionTimes(request) {
  const out = {};
  for (const h of request?.history ?? []) {
    const t = ms(h?.at);
    if (t != null && h?.action && out[h.action] == null) out[h.action] = t;
  }
  if (out.created == null) out.created = ms(request?.createdAt);
  return out;
}

function avgHours(list) {
  const ok = list.filter((h) => h != null && h >= 0);
  return ok.length ? Math.round((ok.reduce((a, b) => a + b, 0) / ok.length) * 10) / 10 : null;
}

const SOURCE = (r) => (r.channel === 'instagram' ? 'instagram' : r.channel === 'whatsapp' || r.channel === 'bot' ? 'whatsapp' : (r.channel || 'otro'));

function bump(obj, key, n = 1) { obj[key] = (obj[key] ?? 0) + n; }

export function aggregateReturns(requests = [], { start, end, now = Date.now() } = {}) {
  const s = ms(start) ?? 0;
  const e = ms(end) ?? now;
  const inRange = requests.filter((r) => { const t = ms(r.createdAt); return t != null && t >= s && t <= e; });

  const counts = { total: inRange.length, cambio: 0, devolucion: 0, falla: 0, disconformidad: 0, rechazada: 0, derivada_local: 0 };
  const byChannel = {};
  const byZone = {};
  const byStatus = {};
  const byWeek = {};
  const products = new Map();
  const money = { returned: 0, refunds: 0, differences: 0, logisticsCost: 0, shippingCharged: 0 };
  const toApprove = [];
  const toReceive = [];
  const toRefund = [];

  for (const r of inRange) {
    if (r.kind === 'cambio' || r.kind === 'devolucion') counts[r.kind]++;
    if (r.reason === 'falla' || r.reason === 'disconformidad') counts[r.reason]++;
    if (r.status === 'rechazada' || r.status === 'derivada_local') counts[r.status]++;
    bump(byChannel, SOURCE(r));
    bump(byZone, r.customer?.zone || 'amba');
    bump(byStatus, r.status || 'pendiente_aprobacion');
    // Semana que arranca el lunes (hora Argentina).
    const ar = new Date(ms(r.createdAt) - 3 * HOUR_MS);
    const monday = new Date(Date.UTC(ar.getUTCFullYear(), ar.getUTCMonth(), ar.getUTCDate() - ((ar.getUTCDay() + 6) % 7)));
    const wk = monday.toISOString().slice(0, 10);
    byWeek[wk] ??= { week: wk, cambio: 0, devolucion: 0, falla: 0 };
    if (r.kind === 'cambio' || r.kind === 'devolucion') byWeek[wk][r.kind]++;
    if (r.reason === 'falla') byWeek[wk].falla++;

    const t = actionTimes(r);
    if (t.approve != null) toApprove.push((t.approve - t.created) / HOUR_MS);
    if (t.receive != null && t.approve != null) toReceive.push((t.receive - t.approve) / HOUR_MS);
    if (t.refundDone != null && t.receive != null) toRefund.push((t.refundDone - t.receive) / HOUR_MS);

    if (NO_MOVEMENT.has(r.status)) continue;
    const m = r.money ?? {};
    money.returned += num(m.returnValue);
    money.refunds += num(m.refundPending) || Math.max(-num(m.net), 0);
    money.differences += Math.max(num(m.net), 0);
    money.logisticsCost += num(r.logistics?.cost);
    money.shippingCharged += num(r.logistics?.shippingCharge);

    for (const l of r.returnLines ?? []) {
      const key = l.sku || l.name || '?';
      if (!products.has(key)) products.set(key, { sku: l.sku ?? null, name: l.name ?? key, units: 0, requests: 0, falla: 0, disconformidad: 0, value: 0, photos: 0 });
      const p = products.get(key);
      const qty = num(l.qty) || 1;
      p.units += qty;
      p.requests++;
      if (r.reason === 'falla' || r.reason === 'disconformidad') p[r.reason] += qty;
      p.value += qty * num(l.unitValue);
      p.photos += (r.evidence ?? []).length;
    }
  }
  for (const k of Object.keys(money)) money[k] = Math.round(money[k]);

  // Pendientes ahora (todas las solicitudes, no solo las del período).
  const pendingOf = (status, since) => {
    const list = requests.filter((r) => r.status === status);
    const ages = list.map((r) => { const t = actionTimes(r)[since]; return t == null ? null : (now - t) / DAY_MS; }).filter((d) => d != null);
    return { count: list.length, oldestDays: ages.length ? Math.floor(Math.max(...ages)) : null };
  };

  const recent = [...inRange]
    .sort((a, b) => ms(b.createdAt) - ms(a.createdAt))
    .slice(0, 50)
    .map((r) => ({
      id: r.id ?? null,
      number: r.number ?? null,
      createdAt: new Date(ms(r.createdAt)).toISOString(),
      kind: r.kind ?? null,
      reason: r.reason ?? null,
      status: r.status ?? null,
      channel: SOURCE(r),
      zone: r.customer?.zone || 'amba',
      products: (r.returnLines ?? []).map((l) => `${num(l.qty) || 1} x ${l.name ?? l.sku ?? '?'}`).join(', '),
      orderRef: r.purchase?.ref ?? null,
      conversationId: r.botConversationId ?? null,
      photos: (r.evidence ?? []).length,
    }));

  return {
    counts,
    byChannel,
    byZone,
    byStatus,
    byWeek: Object.values(byWeek).sort((a, b) => a.week.localeCompare(b.week)),
    topProducts: [...products.values()].sort((a, b) => b.falla - a.falla || b.units - a.units).slice(0, 15),
    times: { toApproveHours: avgHours(toApprove), toReceiveHours: avgHours(toReceive), toRefundHours: avgHours(toRefund) },
    pending: {
      toApprove: pendingOf('pendiente_aprobacion', 'created'),
      toReceive: pendingOf('aprobada', 'approve'),
      toRefund: pendingOf('reintegro_pendiente', 'receive'),
    },
    money,
    recent,
  };
}
