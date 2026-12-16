import { useEffect, useState } from 'react';
import { authFetch, BASE_URL } from '../../lib/api';
import styles from './ReturnsFormSender.module.css';

// Manda a mano el formulario de cambios y devoluciones de WhatsApp para un
// pedido. Con la ventana de 24 h cerrada el backend lo manda por plantilla.
// onClose: se muestra como barra ya abierta (encabezado del chat) y Cerrar la saca.
export default function ReturnsFormSender({ conv, orders = [], onSent, onClose }) {
  const bar = typeof onClose === 'function';
  const [open, setOpen] = useState(bar);
  const [ref, setRef] = useState('');
  const [email, setEmail] = useState('');
  const [needsEmail, setNeedsEmail] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null); // { ok, text }

  useEffect(() => {
    setOpen(bar); setRef(''); setEmail(''); setNeedsEmail(false); setResult(null);
  }, [conv?.id, bar]);

  if (conv?.channel !== 'whatsapp') return null;

  async function send(e) {
    e.preventDefault();
    if (!ref.trim() || sending) return;
    setSending(true);
    setResult(null);
    try {
      const res = await authFetch(BASE_URL + `/api/conversations/${conv.id}/returns-form`, {
        method: 'POST',
        body: { ref: ref.trim(), email: email.trim() || undefined },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (/email/i.test(data.error ?? '')) setNeedsEmail(true);
        setResult({ ok: false, text: data.error ?? 'No se pudo mandar el formulario' });
      } else {
        setResult({ ok: true, text: `Formulario enviado (pedido #${data.ref})${data.viaTemplate ? ' por plantilla, porque pasaron más de 24 h' : ''}.` });
        setRef(''); setEmail(''); setNeedsEmail(false); if (!bar) setOpen(false);
        onSent?.();
      }
    } finally {
      setSending(false);
    }
  }

  const recentOrders = orders.slice(0, 4).map(o => String(o.number)).filter(Boolean);

  return (
    <div className={`${styles.box} ${bar ? styles.boxBar : ''}`}>
      {!open ? (
        <button type="button" className={styles.openBtn} onClick={() => { setOpen(true); setResult(null); }}>
          📋 Mandar formulario de cambio
        </button>
      ) : (
        <form className={styles.form} onSubmit={send}>
          <span className={styles.title}>Formulario de cambio / devolución</span>
          <input
            className={styles.input}
            placeholder="N° de pedido web (ej. 65999)"
            value={ref}
            onChange={e => setRef(e.target.value)}
            autoFocus
          />
          {recentOrders.length > 0 && (
            <div className={styles.chips}>
              {recentOrders.map(n => (
                <button type="button" key={n} className={`${styles.chip} ${ref === n ? styles.chipOn : ''}`} onClick={() => setRef(n)}>
                  #{n}
                </button>
              ))}
            </div>
          )}
          {needsEmail && (
            <input
              className={styles.input}
              type="email"
              placeholder="Email con el que compró"
              value={email}
              onChange={e => setEmail(e.target.value)}
            />
          )}
          <div className={styles.actions}>
            <button type="button" className={styles.cancelBtn} onClick={() => (bar ? onClose() : setOpen(false))}>{bar ? 'Cerrar' : 'Cancelar'}</button>
            <button type="submit" className={styles.sendBtn} disabled={!ref.trim() || sending}>
              {sending ? 'Enviando…' : 'Enviar'}
            </button>
          </div>
        </form>
      )}
      {result && <p className={result.ok ? styles.ok : styles.err}>{result.ok ? '✓ ' : '⚠️ '}{result.text}</p>}
    </div>
  );
}
