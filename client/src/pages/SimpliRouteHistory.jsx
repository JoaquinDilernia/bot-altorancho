import { useState, useEffect } from 'react';
import { authFetch, BASE_URL } from '../lib/api';
import styles from './SimpliRouteHistory.module.css';
import LogisticsBroadcasts from '../components/SimpliRoute/LogisticsBroadcasts';

const EVENT_LABELS = {
  scheduled: 'Programado',
  route_start: 'En ruta',
  checkout: 'Checkout',
};

const SOURCE_LABELS = {
  simpliroute: 'SimpliRoute',
  tiendanube: 'Tienda Nube',
  odoo: 'Odoo',
};

export default function SimpliRouteHistory() {
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState('');
  const [tab, setTab]         = useState('history'); // 'history' | 'broadcasts'

  useEffect(() => { load(); }, []);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const r = await authFetch(BASE_URL + '/api/notifications/simpliroute-history');
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      setHistory(data.history ?? []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>SimpliRoute</h1>
          <p className={styles.subtitle}>{tab === 'history'
            ? 'Envíos automáticos disparados por SimpliRoute (programado / en ruta / entregado / no entregado)'
            : 'Avisos de WhatsApp a un listado de teléfonos (ej: una tanda que no se pudo entregar)'}</p>
          <div className={styles.tabs} role="tablist">
            <button role="tab" aria-selected={tab === 'history'} className={tab === 'history' ? styles.tabActive : styles.tab} onClick={() => setTab('history')}>Historial automático</button>
            <button role="tab" aria-selected={tab === 'broadcasts'} className={tab === 'broadcasts' ? styles.tabActive : styles.tab} onClick={() => setTab('broadcasts')}>Avisos masivos</button>
          </div>
        </div>
        {tab === 'history' && (
          <button className={styles.btnFetch} onClick={load} disabled={loading}>
            {loading ? 'Actualizando…' : '↻ Actualizar'}
          </button>
        )}
      </header>

      {tab === 'broadcasts' ? (
        <div className={styles.area}><LogisticsBroadcasts /></div>
      ) : (<>
      {error && (
        <div className={styles.errorRow}>
          <div className={styles.errorBanner}>{error}</div>
        </div>
      )}

      <div className={styles.area}>
        {loading ? (
          <p className={styles.emptyFilter}>Cargando historial…</p>
        ) : history.length === 0 ? (
          <div className={styles.emptyState}>
            <span className={styles.emptyIcon}>📭</span>
            <p>Todavía no se disparó ningún envío automático desde SimpliRoute.</p>
          </div>
        ) : (
          <div className={styles.tableSection}>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Evento</th>
                    <th>Pedido</th>
                    <th>Origen</th>
                    <th>Cliente</th>
                    <th>Teléfono</th>
                    <th>Plantilla</th>
                    <th>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map(h => (
                    <tr key={h.id} className={h.status ? styles[`row_${h.status}`] : ''}>
                      <td>{h.sentAt ? new Date(h.sentAt).toLocaleString('es-AR') : '—'}</td>
                      <td>{EVENT_LABELS[h.event] ?? h.event ?? '—'}</td>
                      <td className={styles.orderNum}>
                        {h.trackingUrl
                          ? <a href={h.trackingUrl} target="_blank" rel="noreferrer">#{h.orderNumber} ↗</a>
                          : <>#{h.orderNumber}</>}
                      </td>
                      <td>{SOURCE_LABELS[h.source] ?? (h.source ?? '—')}</td>
                      <td>{h.customerName ?? '—'}</td>
                      <td>
                        {h.phone
                          ? <span className={styles.phoneOk}>{h.phone}</span>
                          : <span className={styles.phoneMissing}>—</span>
                        }
                      </td>
                      <td>{h.templateName}</td>
                      <td>
                        <span className={`${styles.resultBadge} ${styles[`result_${h.status}`]}`}>
                          {h.status === 'sent' ? '✓ Enviado' : h.status === 'error' ? `✗ ${h.reason}` : `— ${h.reason ?? 'Omitido'}`}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
      </>)}
    </div>
  );
}
