import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { authFetch, BASE_URL } from '../../lib/api';
import WhatsAppPreview from '../Campaigns/WhatsAppPreview';
import styles from './LogisticsBroadcasts.module.css';

// Espejo (sólo UI) de server/src/services/logisticsBroadcast.js.
const VARS = [
  { key: 'primer_nombre', label: 'Primer nombre', sample: 'Juan', fallback: 'Cliente' },
  { key: 'nombre', label: 'Nombre completo', sample: 'Juan Pérez', fallback: 'Cliente' },
  { key: 'pedido', label: 'N° de pedido', sample: '60044', fallback: '-' },
  { key: 'detalle', label: 'Detalle (se completa al enviar)', sample: 'por las demoras en la zona norte', fallback: '-' },
];
const SAMPLES = Object.fromEntries(VARS.map(v => [v.key, v.sample]));
const API = BASE_URL + '/api/logistics-broadcasts';

const DEFAULT_TEXT = 'Hola {{primer_nombre}}, te escribimos de Alto Rancho. Tu pedido #{{pedido}} no pudo ser entregado hoy {{detalle}}. Lo reprogramamos y te avisamos cuando salga de nuevo. Disculpá las molestias.';

const STATUS = {
  sending: { label: 'Enviando…', cls: 'st_sending' },
  sent: { label: 'Enviado', cls: 'st_sent' },
  stopped: { label: 'Frenado', cls: 'st_stopped' },
};
const ROW_STATUS = {
  pending: 'Sin enviar', sent: 'Enviado', delivered: 'Entregado', read: 'Leído', error: 'Falló',
};
const TPL_STATUS = { APPROVED: 'Aprobada', PENDING: 'En revisión de Meta', REJECTED: 'Rechazada' };

function readableBody(tpl) {
  return String(tpl?.bodyText ?? '').replace(/\{\{(\d+)\}\}/g, (m, n) => {
    const key = tpl.varOrder?.[Number(n) - 1];
    return key ? `{{${key}}}` : m;
  });
}

function renderSample(text, detalle) {
  return String(text ?? '').replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (m, k) => {
    const key = k.toLowerCase();
    if (key === 'detalle' && detalle?.trim()) return detalle.trim();
    return SAMPLES[key] ?? m;
  });
}

function formatDate(ts) {
  if (!ts) return '—';
  const d = ts._seconds ? new Date(ts._seconds * 1000) : new Date(ts);
  return d.toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

async function api(path, options) {
  const r = await authFetch(API + path, options);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? `Error ${r.status}`);
  return data;
}

export default function LogisticsBroadcasts() {
  const [templates, setTemplates] = useState([]);
  const [broadcasts, setBroadcasts] = useState([]);
  const [error, setError] = useState('');

  const loadTemplates = useCallback(async () => {
    try { setTemplates((await api('/templates')).templates ?? []); } catch (err) { setError(err.message); }
  }, []);
  const loadBroadcasts = useCallback(async () => {
    try { setBroadcasts((await api('')).broadcasts ?? []); } catch (err) { setError(err.message); }
  }, []);

  useEffect(() => { loadTemplates(); loadBroadcasts(); }, [loadTemplates, loadBroadcasts]);

  // Mientras haya un aviso saliendo, refrescar los contadores.
  const anySending = broadcasts.some(b => b.status === 'sending' && b.running);
  useEffect(() => {
    if (!anySending) return undefined;
    const t = setInterval(loadBroadcasts, 4000);
    return () => clearInterval(t);
  }, [anySending, loadBroadcasts]);

  return (
    <div className={styles.wrap}>
      {error && <div className={styles.errorBanner} onClick={() => setError('')}>{error}</div>}
      <NewBroadcast templates={templates} onTemplatesChange={loadTemplates} onSent={loadBroadcasts} />
      <BroadcastHistory broadcasts={broadcasts} onReload={loadBroadcasts} />
    </div>
  );
}

// ─────────────────────────── Nuevo aviso ───────────────────────────────────

function NewBroadcast({ templates, onTemplatesChange, onSent }) {
  const [name, setName] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [detalle, setDetalle] = useState('');
  const [listText, setListText] = useState('');
  const [preview, setPreview] = useState(null);
  const [checking, setChecking] = useState(false);
  const [showCreator, setShowCreator] = useState(false);
  const [testPhone, setTestPhone] = useState(() => localStorage.getItem('logistics_test_phone') ?? '');
  const [testMsg, setTestMsg] = useState(null);
  const [testing, setTesting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [msg, setMsg] = useState(null); // { type: 'ok' | 'error', text }
  const fileRef = useRef(null);

  const approved = templates.filter(t => t.metaStatus === 'APPROVED');
  const pending = templates.filter(t => t.metaStatus !== 'APPROVED');
  const tpl = approved.find(t => t.id === templateId) ?? null;
  const body = useMemo(() => readableBody(tpl), [tpl]);
  const usesDetalle = !!tpl?.varOrder?.includes('detalle');

  useEffect(() => {
    if (!templateId && approved.length === 1) setTemplateId(approved[0].id);
  }, [approved, templateId]);

  // Revisión del listado (con un respiro para no pegarle al server en cada tecla).
  useEffect(() => {
    setConfirming(false);
    if (!listText.trim()) { setPreview(null); return undefined; }
    const t = setTimeout(async () => {
      setChecking(true);
      try {
        setPreview(await api('/preview', { method: 'POST', body: { listText, templateBody: body, detalle } }));
      } catch (err) {
        setMsg({ type: 'error', text: err.message });
      } finally {
        setChecking(false);
      }
    }, 500);
    return () => clearTimeout(t);
  }, [listText, body, detalle]);

  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (/\.xlsx?$/i.test(file.name)) {
      setMsg({ type: 'error', text: 'Los Excel no se pueden leer directo: abrilo, copiá las columnas y pegalas en el cuadro (o guardalo como CSV).' });
      return;
    }
    const text = await file.text();
    setListText(prev => (prev.trim() ? `${prev.trim()}\n${text}` : text));
  }

  async function sendTest() {
    setTesting(true);
    setTestMsg(null);
    try {
      const r = await api('/test', { method: 'POST', body: { templateId, detalle, phone: testPhone } });
      localStorage.setItem('logistics_test_phone', testPhone);
      setTestMsg({ type: 'ok', text: `Prueba enviada a ${r.phone}` });
    } catch (err) {
      setTestMsg({ type: 'error', text: err.message });
    } finally {
      setTesting(false);
    }
  }

  async function send() {
    if (!confirming) { setConfirming(true); return; }
    setSending(true);
    setMsg(null);
    try {
      const r = await api('', { method: 'POST', body: { name, templateId, detalle, listText } });
      setMsg({ type: 'ok', text: `Listo: se está enviando a ${r.total} números. Abajo ves el avance.` });
      setName(''); setDetalle(''); setListText(''); setPreview(null);
      onSent();
    } catch (err) {
      setMsg({ type: 'error', text: err.message });
    } finally {
      setSending(false);
      setConfirming(false);
    }
  }

  const count = preview?.count ?? 0;
  const missing = [
    !name.trim() && 'el nombre del aviso',
    !tpl && 'la plantilla',
    usesDetalle && !detalle.trim() && 'el detalle',
    count === 0 && 'los números',
  ].filter(Boolean);

  return (
    <section className={styles.card}>
      <div className={styles.cardHead}>
        <div>
          <h2 className={styles.cardTitle}>Nuevo aviso masivo</h2>
          <p className={styles.cardHint}>Cargá un listado de teléfonos y mandales a todos una plantilla de WhatsApp (ej: una tanda que no se pudo entregar). Si un cliente contesta con un problema, el bot lo deriva a Logística.</p>
        </div>
      </div>

      <div className={styles.grid}>
        <div className={styles.col}>
          <label className={styles.label}>
            Nombre del aviso <span className={styles.muted}>(para encontrarlo después)</span>
            <input className={styles.input} value={name} onChange={e => setName(e.target.value)} placeholder="Ej: Zona norte sin entregar 17/12" maxLength={80} />
          </label>

          <div className={styles.label}>
            Plantilla
            <div className={styles.row}>
              <select className={styles.input} value={templateId} onChange={e => setTemplateId(e.target.value)}>
                <option value="">{approved.length ? 'Elegí una plantilla…' : 'Todavía no hay plantillas aprobadas'}</option>
                {approved.map(t => <option key={t.id} value={t.id}>{t.displayName}</option>)}
              </select>
              <button type="button" className={styles.btnGhost} onClick={() => setShowCreator(v => !v)}>
                {showCreator ? 'Cerrar' : '＋ Nueva plantilla'}
              </button>
            </div>
          </div>

          {pending.length > 0 && <PendingTemplates templates={pending} onChange={onTemplatesChange} />}
          {showCreator && (
            <TemplateCreator onCreated={() => { setShowCreator(false); onTemplatesChange(); }} />
          )}

          {usesDetalle && (
            <label className={styles.label}>
              Detalle del aviso <span className={styles.muted}>(reemplaza a {'{{detalle}}'}, igual para todos)</span>
              <input className={styles.input} value={detalle} onChange={e => setDetalle(e.target.value)} placeholder="Ej: por el temporal" maxLength={200} />
            </label>
          )}

          <div className={styles.label}>
            Teléfonos
            <span className={styles.muted}>Uno por línea. Podés pegar columnas desde Excel o Sheets: teléfono, y si querés nombre y n° de pedido (en cualquier orden).</span>
            <textarea
              className={styles.textarea}
              value={listText}
              onChange={e => setListText(e.target.value)}
              placeholder={'11 5555-1234\nJuan Pérez\t1144443333\t60044\n+54 9 351 516 3920; María; #60045'}
              rows={8}
            />
            <div className={styles.row}>
              <button type="button" className={styles.btnGhost} onClick={() => fileRef.current?.click()}>Subir CSV / TXT</button>
              <input ref={fileRef} type="file" accept=".csv,.txt,.tsv,.xlsx,.xls,text/plain,text/csv" hidden onChange={onFile} />
              {listText && <button type="button" className={styles.btnLink} onClick={() => setListText('')}>Vaciar</button>}
              <span className={styles.muted}>{checking ? 'Revisando…' : ''}</span>
            </div>
          </div>

          {preview && (
            <div className={styles.summary}>
              <strong>{preview.count} {preview.count === 1 ? 'número válido' : 'números válidos'}</strong>
              {preview.duplicates > 0 && <span> · {preview.duplicates} repetidos (van una sola vez)</span>}
              {preview.invalidCount > 0 && <span className={styles.warn}> · {preview.invalidCount} con error</span>}
              {preview.invalidCount > 0 && (
                <ul className={styles.invalidList}>
                  {preview.invalid.map(i => <li key={i.line}>Línea {i.line}: <code>{i.text}</code> — {i.reason}</li>)}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className={styles.col}>
          <div className={styles.label}>Cómo lo ve el cliente</div>
          <WhatsAppPreview text={tpl ? renderSample(preview?.sample?.[0]?.text ?? body, detalle) : ''} />
          {preview?.sample?.length > 1 && (
            <p className={styles.muted}>Ejemplo con el primero de la lista. Si una línea no trae nombre o pedido, va "Cliente" o "-".</p>
          )}

          {tpl && (
            <div className={styles.testBox}>
              <div className={styles.label}>Probar antes</div>
              <div className={styles.row}>
                <input className={styles.input} value={testPhone} onChange={e => setTestPhone(e.target.value)} placeholder="Tu celular, ej 11 5555 1234" />
                <button type="button" className={styles.btnGhost} disabled={testing || !testPhone.trim() || (usesDetalle && !detalle.trim())} onClick={sendTest}>
                  {testing ? 'Enviando…' : 'Mandar prueba'}
                </button>
              </div>
              {testMsg && <p className={testMsg.type === 'ok' ? styles.ok : styles.warn}>{testMsg.text}</p>}
            </div>
          )}

          <div className={styles.sendBox}>
            {missing.length > 0 && <p className={styles.muted}>Falta: {missing.join(', ')}.</p>}
            <button
              type="button"
              className={confirming ? styles.btnDanger : styles.btnPrimary}
              disabled={missing.length > 0 || sending || checking}
              onClick={send}
            >
              {sending ? 'Enviando…' : confirming ? `¿Confirmás? Enviar a ${count}` : `Enviar a ${count} ${count === 1 ? 'número' : 'números'}`}
            </button>
            {confirming && !sending && <button type="button" className={styles.btnLink} onClick={() => setConfirming(false)}>Cancelar</button>}
            {msg && <p className={msg.type === 'ok' ? styles.ok : styles.warn}>{msg.text}</p>}
          </div>
        </div>
      </div>
    </section>
  );
}

function PendingTemplates({ templates, onChange }) {
  const [busy, setBusy] = useState(null);
  async function refresh(id) {
    setBusy(id);
    try { await api(`/templates/${id}/refresh`, { method: 'POST' }); } catch { /* el estado queda como estaba */ }
    setBusy(null);
    onChange();
  }
  return (
    <div className={styles.pendingBox}>
      {templates.map(t => (
        <div key={t.id} className={styles.pendingRow}>
          <span>{t.displayName}</span>
          <span className={t.metaStatus === 'REJECTED' ? styles.warn : styles.muted}>
            {TPL_STATUS[t.metaStatus] ?? t.metaStatus}{t.rejectedReason ? ` (${t.rejectedReason})` : ''}
          </span>
          {t.metaStatus !== 'REJECTED' && (
            <button type="button" className={styles.btnLink} disabled={busy === t.id} onClick={() => refresh(t.id)}>
              {busy === t.id ? 'Consultando…' : 'Ver si ya se aprobó'}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function TemplateCreator({ onCreated }) {
  const [displayName, setDisplayName] = useState('');
  const [text, setText] = useState(DEFAULT_TEXT);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const areaRef = useRef(null);

  function insert(key) {
    const el = areaRef.current;
    const token = `{{${key}}}`;
    if (!el) { setText(t => t + token); return; }
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;
    const next = text.slice(0, start) + token + text.slice(end);
    setText(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + token.length, start + token.length); });
  }

  async function save() {
    setSaving(true);
    setErr('');
    try {
      await api('/templates', { method: 'POST', body: { displayName, bodyText: text } });
      onCreated();
    } catch (e) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.creator}>
      <div className={styles.label}>
        Nombre de la plantilla
        <input className={styles.input} value={displayName} onChange={e => setDisplayName(e.target.value)} placeholder="Ej: Tanda no entregada" maxLength={60} />
      </div>
      <div className={styles.label}>
        Mensaje
        <div className={styles.chips}>
          {VARS.map(v => (
            <button key={v.key} type="button" className={styles.chip} onClick={() => insert(v.key)}>+ {v.label}</button>
          ))}
        </div>
        <textarea ref={areaRef} className={styles.textarea} value={text} onChange={e => setText(e.target.value)} rows={5} maxLength={1024} />
        <span className={styles.muted}>Meta la revisa antes de poder usarla (las de este tipo suelen aprobarse en minutos). No puede empezar ni terminar con un dato.</span>
      </div>
      <WhatsAppPreview text={renderSample(text)} />
      {err && <p className={styles.warn}>{err}</p>}
      <div className={styles.row}>
        <button type="button" className={styles.btnPrimary} disabled={saving || !displayName.trim() || !text.trim()} onClick={save}>
          {saving ? 'Mandando a Meta…' : 'Mandar a aprobar'}
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────── Historial ─────────────────────────────────────

function BroadcastHistory({ broadcasts, onReload }) {
  const [openId, setOpenId] = useState(null);
  return (
    <section className={styles.card}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>Avisos enviados</h2>
        <button type="button" className={styles.btnGhost} onClick={onReload}>↻ Actualizar</button>
      </div>
      {broadcasts.length === 0 ? (
        <p className={styles.muted}>Todavía no se mandó ningún aviso masivo.</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Fecha</th><th>Aviso</th><th>Plantilla</th><th>Total</th><th>Enviados</th><th>Entregados</th><th>Leídos</th><th>Fallidos</th><th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {broadcasts.map(b => {
                const interrupted = b.status === 'sending' && !b.running;
                const st = interrupted ? { label: 'Interrumpido', cls: 'st_stopped' } : (STATUS[b.status] ?? { label: b.status, cls: '' });
                const open = openId === b.id;
                return (
                  <Fragment key={b.id}>
                    <tr className={styles.clickRow} onClick={() => setOpenId(open ? null : b.id)}>
                      <td>{formatDate(b.createdAt)}</td>
                      <td><strong>{b.name}</strong>{b.detalle && <div className={styles.muted}>{b.detalle}</div>}</td>
                      <td>{b.templateDisplayName}</td>
                      <td>{b.stats?.total ?? 0}</td>
                      <td>{b.stats?.sent ?? 0}</td>
                      <td>{b.stats?.delivered ?? 0}</td>
                      <td>{b.stats?.read ?? 0}</td>
                      <td className={b.stats?.failed ? styles.warn : ''}>{b.stats?.failed ?? 0}</td>
                      <td><span className={`${styles.badge} ${styles[st.cls] ?? ''}`}>{st.label}</span></td>
                    </tr>
                    {open && (
                      <tr>
                        <td colSpan={9} className={styles.detailCell}>
                          <BroadcastDetail id={b.id} onChange={onReload} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function BroadcastDetail({ id, onChange }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [filter, setFilter] = useState('all');

  const load = useCallback(async () => {
    try { setData(await api(`/${id}`)); } catch (e) { setErr(e.message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const sendingNow = data?.broadcast?.status === 'sending' && data?.broadcast?.running;
  useEffect(() => {
    if (!sendingNow) return undefined;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [sendingNow, load]);

  async function retry() {
    setRetrying(true);
    setErr('');
    try {
      await api(`/${id}/retry`, { method: 'POST' });
      await load();
      onChange();
    } catch (e) {
      setErr(e.message);
    } finally {
      setRetrying(false);
    }
  }

  if (!data) return <p className={styles.muted}>{err || 'Cargando…'}</p>;
  const { broadcast, rows } = data;
  const retryable = rows.filter(r => r.status === 'pending' || r.status === 'error').length;
  const shown = filter === 'all' ? rows : rows.filter(r => (filter === 'error' ? r.status === 'error' || r.status === 'pending' : r.status === filter));

  return (
    <div className={styles.detail}>
      {broadcast.stoppedReason && <p className={styles.warn}>{broadcast.stoppedReason}</p>}
      {broadcast.status === 'sending' && !broadcast.running && (
        <p className={styles.warn}>El envío se cortó (se reinició el servidor). Tocá "Reintentar" para mandarle a los que faltan.</p>
      )}
      <div className={styles.row}>
        <select className={styles.inputSmall} value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">Todos ({rows.length})</option>
          <option value="error">Fallidos o sin enviar ({retryable})</option>
          <option value="read">Leídos</option>
          <option value="delivered">Entregados (sin leer)</option>
        </select>
        {retryable > 0 && !sendingNow && (
          <button type="button" className={styles.btnGhost} disabled={retrying} onClick={retry}>
            {retrying ? 'Reintentando…' : `Reintentar ${retryable}`}
          </button>
        )}
        {broadcast.createdBy && <span className={styles.muted}>Enviado por {broadcast.createdBy}</span>}
      </div>
      {err && <p className={styles.warn}>{err}</p>}
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead><tr><th>Teléfono</th><th>Nombre</th><th>Pedido</th><th>Estado</th></tr></thead>
          <tbody>
            {shown.map(r => (
              <tr key={r.phone}>
                <td className={styles.mono}>{r.phone}</td>
                <td>{r.name ?? '—'}</td>
                <td>{r.order ? `#${r.order}` : '—'}</td>
                <td className={r.status === 'error' ? styles.warn : ''}>
                  {ROW_STATUS[r.status] ?? r.status}{r.error ? ` — ${r.error}` : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
