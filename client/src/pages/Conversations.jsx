import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { authFetch, BASE_URL } from '../lib/api';
import { useNotifications } from '../hooks/useNotifications.js';
import { useBrand } from '../contexts/BrandContext';
import BotFace from '../components/ui/BotFace';
import ReturnsFormSender from '../components/ReturnsFormSender/ReturnsFormSender';
import { avatarColor, pillFor, initials, listTime, buildTimeline, mergeWaiting } from '../lib/conversationView';
import { BANDEJA_LABELS, inboxOf, isPostventa, isCritical, byOldestWaiting, isTeamConv, teamAreas } from '../lib/bandejas';
import styles from './Conversations.module.css';


const STATUS_CONFIG = {
  bot:          { label: 'Bot activo',    cls: 'bot' },
  escalated:    { label: 'Con agente',    cls: 'escalated' },
  bot_archived: { label: 'Archivado Bot', cls: 'bot_archived' },
  resolved:     { label: 'Cerrado',       cls: 'resolved' },
  // Legacy
  urgent:       { label: 'Urgente',       cls: 'urgent' },
  waiting:      { label: 'En espera',     cls: 'waiting' },
};

const CHANNEL_CONFIG = {
  whatsapp:  { label: 'WhatsApp', cls: 'wpp' },
  instagram: { label: 'Instagram', cls: 'ig' },
};

const FILTERS = [
  // Bandejas pedidas por Atención al cliente (16/12/2026): ver lib/bandejas.js
  { value: 'bot',       label: 'Bot' },
  { value: 'critical',  label: '🔴 Crítico' },
  { value: 'preventa',  label: 'Preventa' },
  { value: 'postventa', label: 'Postventa' },
  // Equipo: lo que tiene cada área/agente, para ver si se le acumulan mensajes.
  { value: 'equipo',    label: 'Equipo' },
  { value: 'archived',  label: 'Archivados' },
];
// El resto del equipo (operadores: locales, logística…) solo ve lo suyo.
const TEAM_FILTERS = [
  { value: 'mine',      label: 'Mis casos' },
  { value: 'archived',  label: 'Archivados' },
];
// Bandejas: admin y Atención al cliente.
function seesBandejas(agent) {
  return agent?.role === 'admin' || agent?.role === 'atencion_cliente';
}

const SLA_WARN_MS  = 15 * 60 * 1000;  // 15 min → amarillo
const SLA_ALERT_MS = 30 * 60 * 1000;  // 30 min → naranja
const SLA_CRIT_MS  = 60 * 60 * 1000;  // 60 min → rojo

const COMPOSER_MAX_PX = 120;

function StatusChip({ status }) {
  const cfg = STATUS_CONFIG[status] ?? { label: status, cls: 'bot' };
  return <span className={`${styles.chip} ${styles['chip_' + cfg.cls]}`}>{cfg.label}</span>;
}

function ChannelBadge({ channel }) {
  const cfg = CHANNEL_CONFIG[channel] ?? { label: channel, cls: 'wpp' };
  return <span className={`${styles.badge} ${styles['badge_' + cfg.cls]}`}>{cfg.label}</span>;
}

function AgentBadge({ assignedTo, nameMap = {} }) {
  if (!assignedTo) return null;
  return <span className={styles.agentBadge}>{nameMap[assignedTo] ?? assignedTo}</span>;
}

// Avatar redondo de color estable con el punto del canal (WhatsApp / Instagram).
function ConvAvatar({ conv, size }) {
  const seed = conv.contactId || conv.id;
  return (
    <span
      className={styles.avatar}
      style={{ background: avatarColor(seed), ...(size ? { width: size, height: size } : null) }}
      aria-hidden="true"
    >
      {initials(conv.contactName || conv.contactId)}
      <span className={`${styles.chanDot} ${conv.channel === 'instagram' ? styles.chanDotIg : ''}`} />
    </span>
  );
}

function contactSubtitle(conv) {
  const channel = CHANNEL_CONFIG[conv.channel]?.label ?? conv.channel ?? 'WhatsApp';
  const id = conv.contactId ?? '';
  const shown = conv.channel !== 'instagram' && /^\d+$/.test(id) ? `+${id}` : id;
  return shown ? `${shown} · ${channel}` : channel;
}

function LabelChip({ label, labelMap, onRemove }) {
  const color = labelMap[label] ?? '#6b7280';
  return (
    <span
      className={styles.labelChip}
      style={{ background: color + '22', color, borderColor: color + '55' }}
    >
      {label}
      {onRemove && (
        <button className={styles.labelChipRemove} onClick={() => onRemove(label)}>×</button>
      )}
    </span>
  );
}

function tsToDate(ts) {
  if (!ts) return null;
  const d = ts._seconds ? new Date(ts._seconds * 1000) : new Date(ts);
  return isNaN(d) ? null : d;
}

function formatAge(ts) {
  const d = tsToDate(ts);
  if (!d) return '';
  const diffMs = Date.now() - d.getTime();
  const diffH = Math.floor(diffMs / (1000 * 60 * 60));
  if (diffH < 1) {
    const diffM = Math.floor(diffMs / (1000 * 60));
    return diffM < 1 ? 'ahora' : `${diffM}m`;
  }
  if (diffH < 24) return `${diffH}h`;
  return `${Math.floor(diffH / 24)}d`;
}

function formatTime(ts) {
  const d = tsToDate(ts);
  if (!d) return '';
  return d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
}

function formatDateTime(ts) {
  const d = tsToDate(ts);
  if (!d) return '';
  const datePart = d.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' });
  const timePart = d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  return `${datePart} ${timePart}`;
}

function formatDate(ts) {
  const d = tsToDate(ts);
  if (!d) return '';
  return d.toLocaleDateString('es-AR');
}

// "mar 2026" — para el "Cliente desde" del perfil.
function formatMonthYear(ts) {
  const d = tsToDate(ts);
  if (!d) return '';
  return d.toLocaleDateString('es-AR', { month: 'short', year: 'numeric' }).replace('.', '');
}

const EMOJIS = ['😀', '😂', '😊', '😍', '🙏', '👍', '👌', '👋', '🙌', '👏', '💪', '🎉', '❤️', '🔥', '✅', '❌', '⚠️', '📦', '🚚', '💳', '📞', '⏰', '😕', '😉'];

function formatRecordTime(totalSeconds) {
  const m = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const s = (totalSeconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function hoursAgo(ts) {
  const d = tsToDate(ts);
  if (!d) return 0;
  return (Date.now() - d.getTime()) / (1000 * 60 * 60);
}

// Returns ms the client has been waiting for an agent response (0 if not waiting)
function getSlaWaitMs(conv) {
  if (!conv.humanMode) return 0;
  // Prefer the precise waitingSince field; fall back to lastClientMessageAt
  const since = conv.waitingSince ?? conv.lastClientMessageAt;
  const d = tsToDate(since);
  return d ? Math.max(0, Date.now() - d.getTime()) : 0;
}

function slaColor(waitMs) {
  if (waitMs >= SLA_CRIT_MS)  return '#ef4444';
  if (waitMs >= SLA_ALERT_MS) return '#f97316';
  if (waitMs >= SLA_WARN_MS)  return '#eab308';
  return null;
}

// Delivery status icon for agent messages
// Motivo que Meta devuelve por webhook cuando un envío falla, traducido a algo
// accionable para el agente (sin el motivo solo veía "No enviado").
const META_ERROR_HINTS = {
  131042: "Problema con el pago de la cuenta de WhatsApp (falta cargar tarjeta o falló el cobro). Revisalo en Meta Business → Facturación y pagos.",
  131047: "Pasaron más de 24 hs desde el último mensaje del cliente (o nunca escribió). Mandale una plantilla y esperá que responda.",
  131049: "Meta no la entregó para no saturar al cliente con mensajes de marketing. No sirve reintentar ya: probá más tarde o esperá que escriba.",
  131026: "El número no tiene WhatsApp, o no puede recibir este mensaje (app vieja / no aceptó términos).",
  131048: "Meta frenó el envío por límite de spam / calidad del número. Esperá un rato antes de seguir enviando.",
  130472: "Meta excluyó este número de los mensajes de marketing (experimento de Meta). No se puede enviar por ahora.",
  131050: "El cliente bloqueó los mensajes de marketing de esta empresa.",
  132001: "La plantilla no existe o no está aprobada en ese idioma.",
  132015: "La plantilla está pausada por baja calidad.",
  132016: "La plantilla fue deshabilitada por Meta.",
};
function sendErrorHint(msgError) {
  if (!msgError) return null;
  const code = Number(String(msgError).match(/^\d+/)?.[0]);
  return META_ERROR_HINTS[code] ?? String(msgError);
}

function MsgStatusIcon({ msgStatus, msgError }) {
  if (!msgStatus || msgStatus === 'sent') return <span className={styles.msgStatus}>✓</span>;
  if (msgStatus === 'sending') return <span className={styles.msgStatus}>⏳</span>;
  if (msgStatus === 'delivered') return <span className={styles.msgStatus}>✓✓</span>;
  if (msgStatus === 'read') return <span className={`${styles.msgStatus}`} style={{ color: '#3b82f6' }}>✓✓</span>;
  if (msgStatus === 'error') {
    const hint = sendErrorHint(msgError);
    return (
      <span className={`${styles.msgStatus} ${styles.msgStatusError}`} title={msgError ?? undefined}>
        ✗ No enviado{hint && <span className={styles.msgErrorHint}>{hint}</span>}
      </span>
    );
  }
  return null;
}

async function downloadMedia(url, fileName = null, suggestedExt = 'jpg') {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('download failed');
    const blob = await res.blob();
    const ext = blob.type?.split('/')[1]?.split('+')[0] || suggestedExt;
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = fileName || `imagen-${Date.now()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(blobUrl);
  } catch {
    // Si falla la descarga directa, al menos se puede guardar desde la
    // pestaña abierta con clic derecho → Guardar imagen como.
    window.open(url, '_blank');
  }
}

const DOC_ICONS = { pdf: '📕', doc: '📘', docx: '📘', xls: '📗', xlsx: '📗', csv: '📗', ppt: '📙', pptx: '📙', txt: '📄', zip: '🗜️', rar: '🗜️' };

function fileExt(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name ?? '');
  return m ? m[1].toLowerCase() : '';
}

function formatFileSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.0', '')} MB`;
}

// "[Imagen] hola" → "hola"; "[Audio recibido]" → "". Cuando el adjunto se ve
// en la burbuja, la etiqueta entre corchetes sobra.
function mediaCaption(content) {
  const m = /^\[[^\]]*\]\s*([\s\S]*)$/.exec(content ?? '');
  return m ? m[1] : (content ?? '');
}

// Minúsculas y sin tildes, carácter por carácter, para poder mapear cada
// posición del texto normalizado a la del original al resaltar.
function normalizeChar(c) {
  return c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}
function normalizeForSearch(text) {
  return Array.from(text ?? '', normalizeChar).join('');
}

function highlightText(text, query, current) {
  const q = normalizeForSearch(query.trim());
  if (!q || !text) return text;
  let norm = '';
  const map = [];
  Array.from(text).forEach((c, i) => {
    const n = normalizeChar(c);
    for (let k = 0; k < n.length; k++) map.push(i);
    norm += n;
  });
  const chars = Array.from(text);
  const parts = [];
  let last = 0;
  let pos = norm.indexOf(q);
  while (pos !== -1) {
    const start = map[pos];
    const end = map[pos + q.length - 1] + 1;
    if (start > last) parts.push(chars.slice(last, start).join(''));
    parts.push(<mark key={start} className={current ? styles.searchMarkCurrent : styles.searchMark}>{chars.slice(start, end).join('')}</mark>);
    last = end;
    pos = norm.indexOf(q, pos + q.length);
  }
  if (last < chars.length) parts.push(chars.slice(last).join(''));
  return parts;
}

function messageSearchText(msg) {
  return [msg.content, msg.fileName, msg.transcript].filter(Boolean).join(' ');
}

// Clave estable de un mensaje (el array se recorta a 200, así que el índice
// puede correrse si entra un mensaje nuevo mientras hay una selección).
function msgKey(msg, i) {
  if (msg.msgId) return msg.msgId;
  if (msg.waMsgId) return msg.waMsgId;
  const ts = msg.timestamp;
  if (ts?._seconds) return `t${ts._seconds}_${ts._nanoseconds ?? 0}_${msg.role}`;
  return `i${i}`;
}

// En Alto solo se reenvía un archivo si tiene mediaId (WhatsApp). Los
// adjuntos de Instagram no lo tienen: de esos se reenvía solo el texto.
function isForwardable(msg) {
  return !!msg.mediaId || !!mediaCaption(msg.content).trim();
}

function isWaWindowClosed(conv) {
  if (conv.channel !== 'whatsapp') return false;
  const d = tsToDate(conv.lastClientMessageAt);
  return !d || Date.now() - d.getTime() > 24 * 60 * 60 * 1000;
}

const REPLY_ROLE_LABELS = { user: 'Cliente', admin: 'Agente' };
function replyRoleLabel(role, botName) {
  return role === 'assistant' ? botName : (REPLY_ROLE_LABELS[role] ?? '');
}
const REPLY_PREVIEW_MAX = 80;

// Mismo recorte que `resolveReplyTo()` en bot.service.js, para que la cita se
// vea igual la arme el cliente (citando en WhatsApp) o el agente (citando
// desde el panel).
function buildReplyPreview(content) {
  const text = content ?? '';
  return text.length > REPLY_PREVIEW_MAX ? `${text.slice(0, REPLY_PREVIEW_MAX)}…` : text;
}

function MessageBubble({
  msg, msgIndex, onRetry, onQuote, onForward, contactId, nameMap = {},
  searchQuery = '', isCurrentMatch = false, rootRef,
  selectMode = false, isSelected = false, onToggleSelect,
}) {
  const { botName } = useBrand();
  const isUser = msg.role === 'user';
  const isAdmin = msg.role === 'admin';
  // Alto guarda el nombre del agente en cada mensaje (`agentName`).
  const agentLabel = msg.agentName || nameMap[msg.agentEmail] || 'Agente';
  const token = localStorage.getItem('altorancho_token');
  // WhatsApp → proxy del backend por mediaId. Instagram → copia propia en
  // Storage (storagePath), porque la URL del CDN de IG vence.
  const tokenQs = `token=${encodeURIComponent(token ?? '')}`;
  const mediaProxyUrl = msg.mediaId
    ? `${BASE_URL}/api/conversations/media/${msg.mediaId}?${tokenQs}`
    : msg.storagePath
      ? `${BASE_URL}/api/conversations/media-file?path=${encodeURIComponent(msg.storagePath)}&${tokenQs}`
      : (msg.mediaUrl ?? null);
  const hasVisibleMedia = !!mediaProxyUrl && ['image', 'audio', 'video', 'document', 'sticker'].includes(msg.mediaType);
  const shownText = hasVisibleMedia ? mediaCaption(msg.content) : msg.content;
  const forwardable = isForwardable(msg);
  const isError = isAdmin && msg.msgStatus === 'error';
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [transcript, setTranscript] = useState(msg.transcript ?? null);
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeError, setTranscribeError] = useState('');

  async function handleTranscribe() {
    setTranscribing(true);
    setTranscribeError('');
    try {
      const res = await authFetch(BASE_URL + `/api/conversations/${contactId}/media/${msg.mediaId}/transcribe`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al transcribir');
      setTranscript(data.transcript);
    } catch (err) {
      setTranscribeError(err.message);
    } finally {
      setTranscribing(false);
    }
  }

  const rowClass = [
    styles.msg,
    isUser ? styles.msgUser : isAdmin ? styles.msgAdmin : styles.msgBot,
    selectMode && forwardable ? styles.msgSelectable : '',
    isSelected ? styles.msgSelected : '',
  ].join(' ');

  return (
    <div
      ref={rootRef}
      className={rowClass}
      data-msg-index={msgIndex}
      onClick={selectMode && forwardable ? onToggleSelect : undefined}
    >
      <div className={`${styles.msgBubble} ${isError ? styles.msgBubbleError : ''} ${isCurrentMatch ? styles.msgBubbleMatch : ''}`}>
        {/* Firma: el bot con su carita, los agentes con su nombre */}
        {msg.role === 'assistant' && (
          <span className={`${styles.msgBy} ${styles.msgByBot}`}><BotFace size={14} />{botName} · bot</span>
        )}
        {isAdmin && <span className={`${styles.msgBy} ${styles.msgByAgent}`}>{agentLabel}</span>}
        {msg.forwarded && <span className={styles.msgForwardedTag}>↪ Reenviado</span>}
        {msg.replyTo && (
          <div className={styles.msgReplyQuote}>
            <span className={styles.msgReplyQuoteFrom}>{replyRoleLabel(msg.replyTo.role, botName)}</span>
            <span className={styles.msgReplyQuoteText}>{msg.replyTo.preview}</span>
          </div>
        )}
        {msg.mediaType === 'image' && mediaProxyUrl && (
          <>
            <img
              src={mediaProxyUrl}
              className={styles.msgMedia}
              alt="Imagen"
              loading="lazy"
              onClick={() => setLightboxOpen(true)}
              title="Ver imagen"
            />
            {lightboxOpen && (
              <div className={styles.lightboxOverlay} onClick={() => setLightboxOpen(false)}>
                <div className={styles.lightboxContent} onClick={e => e.stopPropagation()}>
                  <img src={mediaProxyUrl} className={styles.lightboxImg} alt="Imagen ampliada" />
                  <div className={styles.lightboxActions}>
                    <button type="button" className={styles.lightboxBtn} onClick={() => downloadMedia(mediaProxyUrl, msg.fileName)}>
                      ⬇ Descargar
                    </button>
                    <button type="button" className={styles.lightboxBtn} onClick={() => setLightboxOpen(false)}>
                      ✕ Cerrar
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
        {msg.mediaType === 'audio' && mediaProxyUrl && (
          <div className={styles.msgAudioWrap}>
            <audio controls src={mediaProxyUrl} className={styles.msgAudio} />
            {transcript ? (
              <p className={styles.msgTranscript}>📝 {highlightText(transcript, searchQuery, isCurrentMatch)}</p>
            ) : !msg.mediaId ? null : (
              <button type="button" className={styles.transcribeBtn} onClick={handleTranscribe} disabled={transcribing}>
                {transcribing ? 'Transcribiendo...' : '📝 Transcribir'}
              </button>
            )}
            {transcribeError && <p className={styles.msgTranscribeError}>{transcribeError}</p>}
          </div>
        )}
        {msg.mediaType === 'video' && mediaProxyUrl && (
          <video controls preload="metadata" src={mediaProxyUrl} className={styles.msgVideo} />
        )}
        {msg.mediaType === 'sticker' && mediaProxyUrl && (
          <img src={mediaProxyUrl} className={styles.msgSticker} alt="Sticker" loading="lazy" />
        )}
        {msg.mediaType === 'document' && mediaProxyUrl && (
          <div className={styles.msgDocument}>
            <span className={styles.msgDocumentIcon}>{DOC_ICONS[fileExt(msg.fileName)] ?? '📄'}</span>
            <a
              href={mediaProxyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.msgDocumentOpen}
              title={msg.fileName ? `Abrir ${msg.fileName}` : 'Abrir archivo'}
              onClick={e => { if (selectMode) e.preventDefault(); }}
            >
              <span className={styles.msgDocumentName}>
                {msg.fileName ? highlightText(msg.fileName, searchQuery, isCurrentMatch) : 'Abrir archivo'}
              </span>
              {(msg.fileSize || fileExt(msg.fileName)) && (
                <span className={styles.msgDocumentInfo}>
                  {[formatFileSize(msg.fileSize), fileExt(msg.fileName).toUpperCase()].filter(Boolean).join(' · ')}
                </span>
              )}
            </a>
            <button
              type="button"
              className={styles.msgDocumentDownload}
              onClick={e => { e.stopPropagation(); downloadMedia(mediaProxyUrl, msg.fileName, 'pdf'); }}
              title="Descargar"
            >
              ⬇
            </button>
          </div>
        )}
        {shownText && <span>{highlightText(shownText, searchQuery, isCurrentMatch)}</span>}
        {onRetry && (
          <button type="button" className={styles.retryBtn} onClick={() => onRetry(msg.content)}>
            ↻ Reintentar
          </button>
        )}
        {(msg.timestamp || isAdmin) && (
          <span className={styles.msgTime} title={msg.timestamp ? formatDateTime(msg.timestamp) : undefined}>
            {msg.timestamp ? formatTime(msg.timestamp) : ''}
            {isAdmin && <MsgStatusIcon msgStatus={msg.msgStatus} msgError={msg.msgError} />}
          </span>
        )}
      </div>
      <span className={styles.msgMeta}>
        {selectMode && forwardable && (
          <span className={`${styles.msgCheck} ${isSelected ? styles.msgCheckOn : ''}`}>{isSelected ? '✓' : ''}</span>
        )}
        {onQuote && msg.waMsgId && (
          <button
            type="button"
            className={styles.msgQuoteBtn}
            onClick={() => onQuote({ waMsgId: msg.waMsgId, role: msg.role, preview: buildReplyPreview(msg.content) })}
            title="Responder citando este mensaje"
          >
            ↩
          </button>
        )}
        {onForward && forwardable && !selectMode && (
          <button
            type="button"
            className={styles.msgQuoteBtn}
            onClick={onForward}
            title="Reenviar este mensaje"
          >
            ↪
          </button>
        )}
      </span>
    </div>
  );
}

// ---- Modal "Reenviar a…" ----
function ForwardModal({ items, conversations, onClose, onDone }) {
  const [query, setQuery] = useState('');
  const [remote, setRemote] = useState(null);
  const [picked, setPicked] = useState([]);
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState(null);
  const [error, setError] = useState('');
  const MAX_TARGETS = 10;
  // Adjuntos sin archivo guardado (los de Instagram): se reenvía solo su texto.
  const textOnlyItems = items.filter(m => m.mediaType && m.mediaType !== 'text' && !m.mediaId).length;

  useEffect(() => {
    const term = query.trim();
    if (term.length < 2) { setRemote(null); return; }
    const handle = setTimeout(async () => {
      try {
        const r = await authFetch(BASE_URL + `/api/conversations/search?q=${encodeURIComponent(term)}`);
        const data = await r.json();
        setRemote(data.conversations ?? []);
      } catch { setRemote([]); }
    }, 300);
    return () => clearTimeout(handle);
  }, [query]);

  const q = normalizeForSearch(query.trim());
  const list = q.length >= 2 && remote
    ? remote
    : conversations.filter(c => !q || normalizeForSearch(`${c.contactName ?? ''} ${c.contactId}`).includes(q));

  function toggle(conv) {
    setPicked(prev => prev.some(p => p.id === conv.id)
      ? prev.filter(p => p.id !== conv.id)
      : prev.length >= MAX_TARGETS ? prev : [...prev, conv]);
  }

  async function send() {
    if (!picked.length || sending) return;
    setSending(true);
    setError('');
    try {
      const r = await authFetch(BASE_URL + '/api/conversations/forward', {
        method: 'POST',
        body: {
          messages: items.map(m => ({
            content: m.content ?? '', mediaType: m.mediaType ?? null, mediaId: m.mediaId ?? null,
            mediaUrl: m.mediaUrl ?? null, fileName: m.fileName ?? null, mimeType: m.mimeType ?? null,
          })),
          targets: picked.map(c => c.id),
        },
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Error reenviando');
      setResults(data.results ?? []);
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className={styles.newConvOverlay} onClick={sending ? undefined : onClose}>
      <div className={`${styles.newConvModal} ${styles.forwardModal}`} onClick={e => e.stopPropagation()}>
        <div className={styles.newConvModalHeader}>
          <span className={styles.newConvModalTitle}>
            Reenviar {items.length} mensaje{items.length > 1 ? 's' : ''}
          </span>
          <button className={styles.newConvCloseBtn} onClick={onClose} disabled={sending}>×</button>
        </div>

        {results ? (
          <div className={styles.forwardBody}>
            <ul className={styles.forwardResults}>
              {results.map(r => (
                <li key={r.contactId} className={r.ok ? styles.forwardResultOk : styles.forwardResultError}>
                  <span>{r.ok ? '✓' : '✗'} {r.name ?? r.contactId}</span>
                  {!r.ok && r.sent > 0 && (
                    <span className={styles.forwardResultMsg}>
                      Se enviaron {r.sent} mensaje{r.sent > 1 ? 's' : ''}, el resto falló
                    </span>
                  )}
                  {r.error && <span className={styles.forwardResultMsg}>{r.error}</span>}
                </li>
              ))}
            </ul>
            <div className={styles.newConvFooter}>
              <button className={styles.newConvSubmitBtn} onClick={() => onDone(results)}>Listo</button>
            </div>
          </div>
        ) : (
          <div className={styles.forwardBody}>
            <input
              className={styles.searchInput}
              placeholder="Buscar chat por nombre o teléfono…"
              value={query}
              onChange={e => setQuery(e.target.value)}
              autoFocus
            />
            {picked.length > 0 && (
              <div className={styles.forwardPicked}>
                {picked.map(c => (
                  <button key={c.id} type="button" className={styles.forwardPickedChip} onClick={() => toggle(c)} title="Quitar">
                    {c.contactName || c.contactId} ×
                  </button>
                ))}
              </div>
            )}
            {textOnlyItems > 0 && (
              <p className={styles.forwardEmpty}>
                {textOnlyItems === 1 ? 'Un adjunto de Instagram no se puede reenviar' : `${textOnlyItems} adjuntos de Instagram no se pueden reenviar`}: se manda solo su texto.
              </p>
            )}
            <div className={styles.forwardList}>
              {list.length === 0 && <p className={styles.forwardEmpty}>Sin resultados</p>}
              {list.map(c => {
                // Destinos: solo chats de WhatsApp con la ventana de 24 h abierta.
                const notWhatsapp = c.channel !== 'whatsapp';
                const closed = isWaWindowClosed(c);
                const isPicked = picked.some(p => p.id === c.id);
                const disabled = notWhatsapp || closed || (!isPicked && picked.length >= MAX_TARGETS);
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={`${styles.forwardItem} ${isPicked ? styles.forwardItemPicked : ''}`}
                    onClick={() => toggle(c)}
                    disabled={disabled}
                  >
                    <span className={`${styles.msgCheck} ${isPicked ? styles.msgCheckOn : ''}`}>{isPicked ? '✓' : ''}</span>
                    <span className={styles.forwardItemName}>{c.contactName || c.contactId}</span>
                    <ChannelBadge channel={c.channel} />
                    {notWhatsapp && <span className={styles.forwardItemNote}>Solo a WhatsApp</span>}
                    {!notWhatsapp && closed && <span className={styles.forwardItemNote}>Fuera de ventana 24 hs</span>}
                  </button>
                );
              })}
            </div>
            {error && <p className={styles.newConvError}>⚠️ {error}</p>}
            <div className={styles.newConvFooter}>
              <button className={styles.newConvCancelBtn} onClick={onClose} disabled={sending}>Cancelar</button>
              <button className={styles.newConvSubmitBtn} onClick={send} disabled={!picked.length || sending}>
                {sending ? 'Reenviando…' : `Reenviar${picked.length ? ` a ${picked.length}` : ''}`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const PILL_TONE_CLS = { bot: 'pillBot', wait: 'pillWait', agent: 'pillAgent', ok: 'pillOk', muted: 'pillMuted' };

function ConvItem({ conv, active, onClick, pill, nameMap = {}, critical = false }) {
  const isUrgent = conv.urgent;
  const pendingMsgs = conv.consecutiveClientMessages ?? 0;
  const isInsistent = pendingMsgs >= 3;
  const isWaiting = pendingMsgs > 0 && conv.lastClientMessageAt;
  // Color de demora (SLA) de Alto: amarillo 15 min, naranja 30, rojo 60
  // (solo si espera a un agente).
  const slaBadgeColor = slaColor(getSlaWaitMs(conv));
  // El badge del asignado se muestra si la píldora no lo nombra ya.
  const assigneeName = conv.assignedTo ? (nameMap[conv.assignedTo] ?? conv.assignedTo) : null;
  const showAgentBadge = !!assigneeName && !pill.text.includes(assigneeName);

  return (
    <button
      className={`${styles.item} ${active ? styles.itemActive : ''}`}
      onClick={onClick}
    >
      <ConvAvatar conv={conv} />
      <div className={styles.itemBody}>
        <div className={styles.itemTop}>
          <span className={styles.itemName}>{conv.contactName || conv.contactId}</span>
          {isWaiting ? (
            <span
              className={`${styles.itemTime} ${slaBadgeColor ? styles.itemTimeSla : ''}`}
              title="Tiempo esperando respuesta de agente"
              style={slaBadgeColor ? { background: slaBadgeColor + '22', color: slaBadgeColor, borderColor: slaBadgeColor + '66' } : undefined}
            >
              ⏳ {formatAge(conv.waitingSince ?? conv.lastClientMessageAt)}
            </span>
          ) : (
            conv.updatedAt && <span className={styles.itemTime} title={formatDateTime(conv.updatedAt)}>{listTime(conv.updatedAt)}</span>
          )}
        </div>
        <div className={styles.itemMid}>
          <p className={styles.itemPreview}>{conv.lastMessage || ' '}</p>
          <div className={styles.itemIndicators}>
            {critical && <span className={styles.criticalBadge} title="Crítico">🔴</span>}
            {isUrgent && <span className={styles.urgentFlagBadge} title="Urgente">⚡</span>}
            {isInsistent && <span className={styles.insistentBadge} title="Cliente insistente — escribió varias veces sin respuesta">⚠</span>}
            {pendingMsgs > 0 && (
              <span className={styles.pendingMsgsBadge} title={`${pendingMsgs} mensaje${pendingMsgs > 1 ? 's' : ''} sin respuesta`}>
                {pendingMsgs} msg{pendingMsgs > 1 ? 's' : ''}
              </span>
            )}
            {conv.unread > 0 && <span className={styles.itemUnread}>{conv.unread}</span>}
          </div>
        </div>
        <div className={styles.itemWho}>
          <span className={`${styles.pill} ${styles[PILL_TONE_CLS[pill.tone]]}`}>{pill.text}</span>
          {showAgentBadge && <AgentBadge assignedTo={conv.assignedTo} nameMap={nameMap} />}
        </div>
      </div>
    </button>
  );
}

export default function Conversations() {
  const { agent } = useAuth();
  const [conversations, setConversations] = useState([]);
  const [selected, setSelected] = useState(null);

  // Link directo a una conversación (?open=<id>, ej. desde Estadísticas → Etiquetas).
  // Se pide por id porque puede no estar entre las 200 que trae la lista.
  const [searchParams, setSearchParams] = useSearchParams();
  const openId = searchParams.get('open');
  useEffect(() => {
    if (!openId) return;
    authFetch(BASE_URL + `/api/conversations/${encodeURIComponent(openId)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(conv => { if (conv) setSelected(conv); })
      .catch(() => {})
      .finally(() => setSearchParams({}, { replace: true }));
  }, [openId]);

  const [returnsFormOpen, setReturnsFormOpen] = useState(false);
  const [showMobileProfile, setShowMobileProfile] = useState(false); // mobile-only: perfil como panel deslizable
  const [messages, setMessages] = useState([]);
  const [customer, setCustomer] = useState(null);
  const [notes, setNotes] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [filter, setFilter] = useState(() => (agent && !seesBandejas(agent) ? 'mine' : 'bot'));
  // Si el agente carga después, acomodar la pestaña a su rol.
  useEffect(() => {
    if (!agent) return;
    const allowed = (seesBandejas(agent) ? FILTERS : TEAM_FILTERS).map(f => f.value);
    setFilter(f => (allowed.includes(f) ? f : allowed[0]));
  }, [agent?.role]);
  // Postventa: '' = todas, o una de las dos subbandejas
  const [postventaSub, setPostventaSub] = useState('');
  // Equipo: '' = todas las áreas, o la clave asignada (depto o agente)
  const [equipoSub, setEquipoSub] = useState('');
  // Horario de atención + umbral de espera para Crítico (Config)
  const [critCfg, setCritCfg] = useState({});
  useEffect(() => {
    authFetch(BASE_URL + '/api/config')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d?.config) setCritCfg(d.config); })
      .catch(() => {});
  }, []);
  const [labelFilter, setLabelFilter] = useState(null);
  const [search, setSearch] = useState('');
  const [searchResults, setSearchResults] = useState(null); // null = no está buscando; array = resultados del backend
  const [searching, setSearching] = useState(false);
  const [archivedConversations, setArchivedConversations] = useState(null); // null = no cargado todavía
  const [loadingArchived, setLoadingArchived] = useState(false);
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const [replyingTo, setReplyingTo] = useState(null); // { waMsgId, role, preview } | null
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [recordedAudio, setRecordedAudio] = useState(null); // { blob, url, mimeType } — grabado, pendiente de enviar/descartar
  const [updating, setUpdating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [allLabels, setAllLabels] = useState([]);
  const [labelDropOpen, setLabelDropOpen] = useState(false);
  const [quickReplies, setQuickReplies] = useState([]);
  const [qrOpen, setQrOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [templates, setTemplates] = useState([]);
  const [showNewConvModal, setShowNewConvModal] = useState(false);
  const [newPhone, setNewPhone] = useState('');
  const [newName, setNewName] = useState('');
  const [newTemplate, setNewTemplate] = useState(null);
  const [newParams, setNewParams] = useState([]);
  const [newConvSaving, setNewConvSaving] = useState(false);
  const [newConvError, setNewConvError] = useState('');
  const [summary, setSummary] = useState(null);
  const [summaryGenerating, setSummaryGenerating] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [departments, setDepartments] = useState([]);
  const [agentsList, setAgentsList] = useState([]); // sin admins: para derivar
  const [allAgents, setAllAgents] = useState(null); // todos: para la regla de "esperando" (como el server)
  const [nameMap, setNameMap] = useState({});
  const [apiWindowError, setApiWindowError] = useState(false);
  const [templateSendOpen, setTemplateSendOpen] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState(null);
  const [templateParams, setTemplateParams] = useState([]);
  const [sendingTemplate, setSendingTemplate] = useState(false);
  const [templateSendError, setTemplateSendError] = useState('');
  const [pendingFile, setPendingFile] = useState(null); // { file, previewUrl, caption } — adjunto elegido, pendiente de enviar
  const [dragOver, setDragOver] = useState(false);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearch, setChatSearch] = useState('');
  const [chatSearchIdx, setChatSearchIdx] = useState(0);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState([]);
  const [forwardItems, setForwardItems] = useState(null); // mensajes a reenviar → abre el modal
  const messagesContainerRef = useRef(null);
  const messageRefs = useRef({});
  const initialScrollPendingRef = useRef(false);
  const atBottomRef = useRef(true);
  const prevMsgCountRef = useRef(0);
  const pollConvRef = useRef(null);
  const pollMsgRef = useRef(null);
  const selectedIdRef = useRef(null);
  const mediaInputRef = useRef(null);
  const replyInputRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const mediaStreamRef = useRef(null);
  const recordTimerRef = useRef(null);

  // Composer que crece con el texto (hasta 120 px). Corre también cuando el
  // valor cambia por código (respuesta rápida, limpiar después de enviar) y
  // cuando el textarea se vuelve a montar. Reemplaza a field-sizing, que
  // Safari/iOS y Firefox no soportan.
  useLayoutEffect(() => {
    const el = replyInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_PX)}px`;
  }, [reply, selected?.id, selected?.humanMode, recording, recordedAudio]);

  const labelMap = Object.fromEntries(allLabels.map(l => [l.name, l.color]));
  const myId = agent?.id;
  const { botName } = useBrand();
  // Alto llama "departamentos" a los grupos (en el helper: `areas`). `agents` hace
  // que "Esperando" sea la misma regla que el server (services/waiting.js);
  // hasta que cargan los usuarios se usa la regla sin lista de agentes.
  const pillOf = (c) => pillFor(c, { botName, areas: departments, nameMap, ...(allAgents && { agents: allAgents }) });

  useNotifications(conversations);

  useEffect(() => {
    loadConversations();
    loadAllLabels();
    loadQuickReplies();
    // Load departments + agents for name resolution
    Promise.all([
      authFetch(BASE_URL + '/api/departments').then(r => r.ok ? r.json() : { departments: [] }),
      authFetch(BASE_URL + '/api/auth/users').then(r => r.ok ? r.json() : null),
    ]).then(([deptsData, agents]) => {
      const depts = deptsData.departments ?? [];
      const users = Array.isArray(agents) ? agents : [];
      setDepartments(depts);
      setAgentsList(users.filter(a => a.role !== 'admin'));
      if (Array.isArray(agents)) setAllAgents(agents);
      const map = {};
      for (const d of depts) map[d.id] = d.name;
      for (const a of users) { map[a.email] = a.name; map[a.id] = a.name; }
      setNameMap(map);
    }).catch(() => {});
    pollConvRef.current = setInterval(() => { if (!document.hidden) loadConversations(); }, 10000);
    return () => clearInterval(pollConvRef.current);
  }, []);

  useEffect(() => {
    const term = search.trim();
    if (term.length < 2) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const handle = setTimeout(async () => {
      try {
        const res = await authFetch(BASE_URL + `/api/conversations/search?q=${encodeURIComponent(term)}`);
        const data = await res.json();
        setSearchResults(data.conversations ?? []);
      } catch {
        setSearchResults([]);
      } finally {
        setSearching(false);
      }
    }, 350);
    return () => clearTimeout(handle);
  }, [search]);

  useEffect(() => {
    if (filter === 'archived') loadArchivedConversations();
  }, [filter]);

  useEffect(() => {
    clearInterval(pollMsgRef.current);
    if (!selected) { setMessages([]); setCustomer(null); setSummary(null); return; }
    selectedIdRef.current = selected.id;
    atBottomRef.current = true;
    prevMsgCountRef.current = 0;
    // Se vacía la lista para no mostrar (ni scrollear sobre) los mensajes del
    // chat anterior, y se marca que hay que bajar al final apenas carguen.
    initialScrollPendingRef.current = true;
    messageRefs.current = {};
    setMessages([]);
    setMessagesLoading(true);
    setChatSearchOpen(false);
    setChatSearch('');
    setSelectMode(false);
    setSelectedKeys([]);
    setForwardItems(null);
    setPendingFile(prev => { if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl); return null; });
    loadMessages(selected.id);
    loadCustomer(selected.id);
    loadSummary(selected.id);
    markRead(selected.id);
    setLabelDropOpen(false);
    setQrOpen(false);
    setEmojiOpen(false);
    // Reset window state when switching conversations
    setApiWindowError(false);
    setTemplateSendOpen(false);
    setSelectedTemplate(null);
    setTemplateParams([]);
    setTemplateSendError('');
    setReplyingTo(null);
    pollMsgRef.current = setInterval(() => { if (!document.hidden) loadMessages(selectedIdRef.current); }, 5000);
    return () => clearInterval(pollMsgRef.current);
  }, [selected?.id]);

  // scrollTo sobre el contenedor (NUNCA scrollIntoView: arrastra a los
  // contenedores padres y hace saltar todo el layout).
  function scrollMessagesToBottom(smooth = false) {
    const el = messagesContainerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }

  // useLayoutEffect: el salto al final ocurre antes de pintar, así al abrir un
  // chat se ve directo el último mensaje (antes arrancaba arriba de todo).
  useLayoutEffect(() => {
    const newLen = messages.length;
    const hadMore = newLen > prevMsgCountRef.current;
    prevMsgCountRef.current = newLen;
    if (initialScrollPendingRef.current) {
      if (!newLen) return;
      initialScrollPendingRef.current = false;
      atBottomRef.current = true;
      scrollMessagesToBottom(false);
      return;
    }
    if (hadMore && atBottomRef.current) scrollMessagesToBottom(true);
  }, [messages]);

  // Imágenes/videos que terminan de cargar después agrandan el chat: si el
  // agente estaba abajo, se lo mantiene abajo. 'load' no burbujea, por eso se
  // escucha en fase de captura.
  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const onMediaLoad = () => { if (atBottomRef.current) scrollMessagesToBottom(false); };
    el.addEventListener('load', onMediaLoad, true);
    el.addEventListener('loadedmetadata', onMediaLoad, true);
    return () => {
      el.removeEventListener('load', onMediaLoad, true);
      el.removeEventListener('loadedmetadata', onMediaLoad, true);
    };
  }, [selected?.id]);

  // Mensajes + separadores de día + avisos de traspaso. Derivado (puro) del
  // array de mensajes: cada poll de 5 s lo recalcula desde cero, así que no
  // puede acumular avisos duplicados.
  const timeline = useMemo(() => buildTimeline(messages, { botName, nameMap }), [messages, botName, nameMap]);

  // Insertar un emoji donde está el cursor del composer.
  function insertEmoji(emoji) {
    const el = replyInputRef.current;
    const start = el?.selectionStart ?? reply.length;
    const end = el?.selectionEnd ?? reply.length;
    setReply(reply.slice(0, start) + emoji + reply.slice(end));
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  }

  // ---- Buscador dentro del chat ----
  const chatSearchMatches = useMemo(() => {
    const q = normalizeForSearch(chatSearch.trim());
    if (!q) return [];
    const out = [];
    messages.forEach((m, i) => { if (m.role !== 'note' && normalizeForSearch(messageSearchText(m)).includes(q)) out.push(i); });
    return out;
  }, [messages, chatSearch]);
  const chatSearchCurrentPos = chatSearchMatches.length ? Math.min(chatSearchIdx, chatSearchMatches.length - 1) : -1;
  const chatSearchCurrentMsg = chatSearchCurrentPos >= 0 ? chatSearchMatches[chatSearchCurrentPos] : -1;

  // Al cambiar el texto buscado se arranca por la coincidencia más reciente (como WhatsApp).
  useEffect(() => { setChatSearchIdx(Number.MAX_SAFE_INTEGER); }, [chatSearch]);

  useEffect(() => {
    if (!chatSearchOpen || chatSearchCurrentMsg < 0) return;
    const el = messageRefs.current[chatSearchCurrentMsg];
    const cont = messagesContainerRef.current;
    if (!el || !cont) return;
    const er = el.getBoundingClientRect();
    const cr = cont.getBoundingClientRect();
    cont.scrollTo({ top: cont.scrollTop + (er.top - cr.top) - cr.height / 2 + er.height / 2, behavior: 'smooth' });
  }, [chatSearchCurrentMsg, chatSearchOpen]);

  function stepChatSearch(dir) {
    const n = chatSearchMatches.length;
    if (!n) return;
    setChatSearchIdx(((chatSearchCurrentPos + dir) % n + n) % n);
  }

  function closeChatSearch() {
    setChatSearchOpen(false);
    setChatSearch('');
  }

  // ---- Selección para reenviar ----
  function startForwardSelection(key) {
    setSelectMode(true);
    setSelectedKeys([key]);
  }

  function toggleSelectedKey(key) {
    setSelectedKeys(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]);
  }

  function cancelSelection() {
    setSelectMode(false);
    setSelectedKeys([]);
  }

  function openForwardModal() {
    const items = messages.filter((m, i) => selectedKeys.includes(msgKey(m, i)));
    if (items.length) setForwardItems(items);
  }

  function handleForwardDone(results) {
    setForwardItems(null);
    cancelSelection();
    if (selected && results?.some(r => r.contactId === selected.id && r.sent)) loadMessages(selected.id);
    loadConversations();
  }

  function handleMessagesScroll() {
    const el = messagesContainerRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
  }

  async function loadAllLabels() {
    try {
      const r = await authFetch(BASE_URL + '/api/labels');
      if (r.ok) setAllLabels(await r.json());
    } catch { /* ignore */ }
  }

  async function loadQuickReplies() {
    try {
      const r = await authFetch(BASE_URL + '/api/quick-replies');
      if (r.ok) setQuickReplies(await r.json());
    } catch { /* ignore */ }
  }

  async function loadTemplates() {
    try {
      const r = await authFetch(BASE_URL + '/api/templates');
      if (r.ok) setTemplates(await r.json());
    } catch { /* ignore */ }
  }

  function openNewConvModal() {
    setNewPhone(''); setNewName(''); setNewTemplate(null); setNewParams([]); setNewConvError('');
    if (templates.length === 0) loadTemplates();
    setShowNewConvModal(true);
  }

  function selectTemplate(tpl) {
    setNewTemplate(tpl);
    setNewParams(Array.isArray(tpl?.params) ? tpl.params.map(() => '') : []);
  }

  async function handleStartConversation(e) {
    e.preventDefault();
    if (!newPhone.trim() || !newTemplate) return;
    setNewConvSaving(true); setNewConvError('');
    try {
      const r = await authFetch(BASE_URL + '/api/conversations/start', {
        method: 'POST',
        body: {
          phone: newPhone.trim(),
          contactName: newName.trim() || null,
          templateName: newTemplate.name,
          language: newTemplate.language,
          params: newParams,
          createdBy: myId,
        },
      });
      if (!r.ok) throw new Error((await r.json()).error);
      const conv = await r.json();
      setShowNewConvModal(false);
      await loadConversations();
      setSelected(conv);
      setFilter(!seesBandejas(agent) ? 'mine' : isPostventa(inboxOf(conv)) ? 'postventa' : inboxOf(conv));
    } catch (err) {
      setNewConvError(err.message);
    } finally {
      setNewConvSaving(false);
    }
  }

  async function loadConversations() {
    try {
      // El listado trae las 200 más recientes; /waiting suma las que esperan y
      // quedaron afuera, así "Esperando" coincide con el contador del menú.
      const [res, waitingRes] = await Promise.all([
        authFetch(BASE_URL + '/api/conversations'),
        authFetch(BASE_URL + '/api/conversations/waiting').catch(() => null),
      ]);
      const data = await res.json();
      const waitingData = waitingRes?.ok ? await waitingRes.json() : { conversations: [] };
      const list = mergeWaiting(data.conversations ?? [], waitingData.conversations ?? []);
      setConversations(list);
      setSelected(prev => {
        if (!prev) return prev;
        return list.find(c => c.id === prev.id) ?? prev;
      });
    } finally {
      setLoading(false);
    }
  }

  async function loadArchivedConversations() {
    setLoadingArchived(true);
    try {
      const res = await authFetch(BASE_URL + '/api/conversations/archived');
      const data = await res.json();
      setArchivedConversations(data.conversations ?? []);
    } catch {
      setArchivedConversations([]);
    } finally {
      setLoadingArchived(false);
    }
  }

  async function loadMessages(contactId) {
    try {
      const res = await authFetch(BASE_URL + `/api/conversations/${contactId}/messages`);
      const data = await res.json();
      // Un poll del chat anterior que vuelve tarde no tiene que pisar al actual.
      if (contactId !== selectedIdRef.current) return;
      setMessages(data.messages ?? []);
    } catch { /* se reintenta en el próximo poll — no vaciar el chat por un error de red */ }
    finally {
      if (contactId === selectedIdRef.current) setMessagesLoading(false);
    }
  }

  async function loadCustomer(contactId) {
    try {
      const res = await authFetch(BASE_URL + `/api/customers/${contactId}`);
      if (!res.ok) { setCustomer(null); return; }
      const data = await res.json();
      setCustomer(data.customer ?? null);
      setNotes(data.customer?.agentNotes ?? '');
    } catch { setCustomer(null); }
  }

  async function loadSummary(contactId) {
    try {
      const r = await authFetch(BASE_URL + `/api/conversations/${contactId}/summary`);
      if (r.ok) { const d = await r.json(); setSummary(d.summary ?? null); }
      else setSummary(null);
    } catch { setSummary(null); }
  }

  async function generateSummary() {
    if (!selected || summaryGenerating) return;
    setSummaryGenerating(true);
    try {
      const r = await authFetch(BASE_URL + `/api/conversations/${selected.id}/summary`, { method: 'POST' });
      if (r.ok) { const d = await r.json(); setSummary(d.summary ?? null); }
    } finally { setSummaryGenerating(false); }
  }

  async function markRead(contactId) {
    await authFetch(BASE_URL + `/api/conversations/${contactId}/read`, { method: 'POST' }).catch(() => {});
    setConversations(prev => prev.map(c => c.id === contactId ? { ...c, unread: 0 } : c));
  }

  async function saveNotes() {
    if (!selected || savingNotes) return;
    setSavingNotes(true);
    try {
      await authFetch(BASE_URL + `/api/customers/${selected.id}/notes`, {
        method: 'PATCH',
        body: { notes },
      });
    } finally { setSavingNotes(false); }
  }

  async function syncCustomer() {
    if (!selected || syncing) return;
    setSyncing(true);
    try {
      const res = await authFetch(BASE_URL + `/api/customers/${selected.id}/sync`, { method: 'POST' });
      const data = await res.json();
      if (data.customer) { setCustomer(data.customer); setNotes(data.customer.agentNotes ?? ''); }
    } finally { setSyncing(false); }
  }

  // dispatch supports extra body params (e.g. agentId for take_over)
  async function dispatch(action, extra = {}) {
    if (!selected || updating) return;
    setUpdating(true);
    try {
      const r = await authFetch(BASE_URL + `/api/conversations/${selected.id}/dispatch`, {
        method: 'PATCH',
        body: { action, ...extra },
      });
      if (r.ok) {
        const data = await r.json();
        const patch = {};
        if (data.status !== undefined)    patch.status = data.status;
        if (data.humanMode !== undefined)  patch.humanMode = data.humanMode;
        if (data.assignedTo !== undefined) patch.assignedTo = data.assignedTo;
        if (data.urgent !== undefined)     patch.urgent = data.urgent;
        if (data.critical !== undefined)   patch.critical = data.critical;
        if (data.bandeja !== undefined)    patch.bandeja = data.bandeja;
        setSelected(prev => ({ ...prev, ...patch }));
        setConversations(prev => prev.map(c => c.id === selected.id ? { ...c, ...patch } : c));
      }
    } finally { setUpdating(false); }
  }

  async function addLabel(label) {
    if (!selected) return;
    setLabelDropOpen(false);
    if (selected.labels?.includes(label)) return;
    await authFetch(BASE_URL + `/api/labels/conversations/${selected.id}`, {
      method: 'PATCH',
      body: { action: 'add', label },
    });
    const updated = [...(selected.labels ?? []), label];
    setSelected(prev => ({ ...prev, labels: updated }));
    setConversations(prev => prev.map(c => c.id === selected.id ? { ...c, labels: updated } : c));
  }

  async function removeLabel(label) {
    if (!selected) return;
    await authFetch(BASE_URL + `/api/labels/conversations/${selected.id}`, {
      method: 'PATCH',
      body: { action: 'remove', label },
    });
    const updated = (selected.labels ?? []).filter(l => l !== label);
    setSelected(prev => ({ ...prev, labels: updated }));
    setConversations(prev => prev.map(c => c.id === selected.id ? { ...c, labels: updated } : c));
  }

  async function sendReply(e) {
    e.preventDefault();
    if (!reply.trim() || !selected || sending) return;
    setSending(true);
    const text = reply.trim();
    const quoted = replyingTo;
    setReply('');
    setReplyingTo(null);
    try {
      const res = await authFetch(BASE_URL + `/api/conversations/${selected.id}/reply`, {
        method: 'POST',
        body: { message: text, ...(quoted && { replyTo: quoted }) },
      });
      await loadMessages(selected.id);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.windowExpired) {
          setApiWindowError(true);
          if (templates.length === 0) loadTemplates();
        } else {
          alert(`⚠️ Mensaje guardado en el panel pero NO llegó al cliente.\n${data.error ?? 'Error desconocido'}`);
        }
      }
    } finally { setSending(false); }
  }

  async function handleRetry(text) {
    if (!selected || sending) return;
    setSending(true);
    try {
      const res = await authFetch(BASE_URL + `/api/conversations/${selected.id}/reply`, {
        method: 'POST',
        body: { message: text },
      });
      await loadMessages(selected.id);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.windowExpired) {
          setApiWindowError(true);
          if (templates.length === 0) loadTemplates();
        } else {
          alert(`⚠️ Reenvío fallido: ${data.error ?? 'Error desconocido'}`);
        }
      }
    } finally { setSending(false); }
  }

  async function sendTemplate() {
    if (!selected || !selectedTemplate || sendingTemplate) return;
    setSendingTemplate(true);
    setTemplateSendError('');
    try {
      const res = await authFetch(BASE_URL + `/api/conversations/${selected.id}/send-template`, {
        method: 'POST',
        body: { templateName: selectedTemplate.name, language: selectedTemplate.language, params: templateParams },
      });
      await loadMessages(selected.id);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setTemplateSendError(data.error ?? 'Error enviando plantilla');
      } else {
        setTemplateSendOpen(false);
        setSelectedTemplate(null);
        setTemplateParams([]);
        setTemplateSendError('');
        // Don't clear apiWindowError yet — window only reopens when client replies
      }
    } finally {
      setSendingTemplate(false);
    }
  }

  function openTemplatePanel() {
    if (templates.length === 0) loadTemplates();
    setTemplateSendOpen(true);
    setSelectedTemplate(null);
    setTemplateParams([]);
    setTemplateSendError('');
  }

  function pickTemplate(id) {
    const tpl = templates.find(t => t.id === id) ?? null;
    setSelectedTemplate(tpl);
    setTemplateParams(tpl?.params?.map(() => '') ?? []);
  }

  const MAX_FILE_BYTES = 16 * 1024 * 1024; // tope del server de Alto (multer)

  function queueFile(file) {
    if (!file || !selected) return;
    if (file.size > MAX_FILE_BYTES) {
      alert(`⚠️ "${file.name}" pesa ${formatFileSize(file.size)}. Se pueden enviar archivos de hasta 16 MB.`);
      return;
    }
    setPendingFile(prev => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return { file, caption: '', previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : null };
    });
  }

  function handleMediaSelect(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    queueFile(file);
  }

  function discardPendingFile() {
    setPendingFile(prev => { if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl); return null; });
  }

  // WhatsApp sólo acepta fotos JPG/PNG: una WEBP/GIF/BMP se convierte acá.
  async function convertImageToJpeg(file) {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (!blob) throw new Error('No se pudo convertir la imagen');
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
  }

  function handlePaste(e) {
    const file = e.clipboardData?.files?.[0];
    if (file) { e.preventDefault(); queueFile(file); }
  }

  function handleDragOver(e) {
    if (!canCompose || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    if (!dragOver) setDragOver(true);
  }

  function handleDrop(e) {
    if (!canCompose) return;
    e.preventDefault();
    setDragOver(false);
    queueFile(e.dataTransfer?.files?.[0]);
  }

  async function sendPendingFile() {
    if (!pendingFile || !selected || sending) return;
    setSending(true);
    const quoted = replyingTo;
    setReplyingTo(null);
    try {
      let file = pendingFile.file;
      if (file.type.startsWith('image/') && !['image/jpeg', 'image/png'].includes(file.type)) {
        file = await convertImageToJpeg(file).catch(() => file); // si no se puede, el backend avisa el motivo
      }
      const form = new FormData();
      form.append('file', file, file.name);
      // El server de Alto no recibe pie de foto: el texto va como mensaje aparte.
      const caption = file.type.startsWith('audio/') ? '' : pendingFile.caption.trim();
      if (quoted) form.append('replyTo', JSON.stringify(quoted));
      const r = await authFetch(BASE_URL + `/api/conversations/${selected.id}/media`, {
        method: 'POST',
        body: form,
      });
      await loadMessages(selected.id);
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        if (data.windowExpired) {
          setApiWindowError(true);
          if (templates.length === 0) loadTemplates();
        } else {
          alert(`⚠️ ${data.error ?? 'Error enviando archivo'}`);
        }
        // Rechazado por formato/tamaño (400/413): se deja el adjunto en la
        // barra para que el agente vea qué archivo era y lo descarte.
        if (r.status === 400 || r.status === 413) return;
      } else if (caption) {
        const rc = await authFetch(BASE_URL + `/api/conversations/${selected.id}/reply`, {
          method: 'POST',
          body: { message: caption },
        });
        await loadMessages(selected.id);
        if (!rc.ok) {
          const data = await rc.json().catch(() => ({}));
          alert(`⚠️ El archivo se envió pero el texto no: ${data.error ?? 'Error desconocido'}`);
        }
      }
      discardPendingFile();
    } finally { setSending(false); }
  }

  // WhatsApp acepta audio/ogg (opus) y audio/mp4 (AAC), pero no audio/webm, y el
  // server de Alto no convierte el audio. Por eso solo se graba si el
  // navegador sabe grabar en uno de esos formatos; si no, el micrófono no aparece.
  const AUDIO_MIME_CANDIDATES = ['audio/ogg;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4'];

  function pickAudioMimeType() {
    if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
    return AUDIO_MIME_CANDIDATES.find(t => MediaRecorder.isTypeSupported(t)) ?? '';
  }

  async function startRecording() {
    if (recording || !selected || !pickAudioMimeType()) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const mimeType = pickAudioMimeType();
      const recorder = new MediaRecorder(stream, { mimeType });
      audioChunksRef.current = [];
      recorder.ondataavailable = e => { if (e.data.size > 0) audioChunksRef.current.push(e.data); };
      recorder.onstop = () => {
        // Sin ";codecs=…": Meta espera el tipo base (audio/ogg, audio/mp4).
        const baseType = (recorder.mimeType || mimeType).split(';')[0];
        const blob = new Blob(audioChunksRef.current, { type: baseType });
        setRecordedAudio({ blob, url: URL.createObjectURL(blob), mimeType: baseType });
        stream.getTracks().forEach(t => t.stop());
        mediaStreamRef.current = null;
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
      setRecordSeconds(0);
      recordTimerRef.current = setInterval(() => setRecordSeconds(s => s + 1), 1000);
    } catch {
      alert('No se pudo acceder al micrófono. Revisá los permisos del navegador para este sitio.');
    }
  }

  function stopRecording() {
    if (!recording) return;
    mediaRecorderRef.current?.stop();
    setRecording(false);
    clearInterval(recordTimerRef.current);
    recordTimerRef.current = null;
  }

  // ✕ mientras se graba: corta el micrófono y descarta lo grabado sin generar
  // preview. (El botón ya existía pero llamaba a una función que no estaba
  // definida → ReferenceError apenas aparecía → pantalla en blanco.)
  function cancelRecording() {
    const recorder = mediaRecorderRef.current;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== 'inactive') recorder.stop();
    }
    mediaStreamRef.current?.getTracks().forEach(t => t.stop());
    mediaStreamRef.current = null;
    mediaRecorderRef.current = null;
    audioChunksRef.current = [];
    clearInterval(recordTimerRef.current);
    recordTimerRef.current = null;
    setRecording(false);
    setRecordSeconds(0);
  }

  function discardRecordedAudio() {
    if (recordedAudio) URL.revokeObjectURL(recordedAudio.url);
    setRecordedAudio(null);
    setRecordSeconds(0);
  }

  async function sendRecordedAudio() {
    if (!recordedAudio || !selected || sending) return;
    setSending(true);
    try {
      const ext = recordedAudio.mimeType.includes('ogg') ? 'ogg' : 'm4a';
      const form = new FormData();
      form.append('file', recordedAudio.blob, `nota-de-voz.${ext}`);
      if (replyingTo) { form.append('replyTo', JSON.stringify(replyingTo)); setReplyingTo(null); }
      const r = await authFetch(BASE_URL + `/api/conversations/${selected.id}/media`, {
        method: 'POST',
        body: form,
      });
      await loadMessages(selected.id);
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        if (data.windowExpired) {
          setApiWindowError(true);
          if (templates.length === 0) loadTemplates();
        } else {
          alert(`⚠️ ${data.error ?? 'Error enviando audio'}`);
        }
      }
    } finally {
      setSending(false);
      URL.revokeObjectURL(recordedAudio.url);
      setRecordedAudio(null);
      setRecordSeconds(0);
    }
  }

  // Si cambia la conversación seleccionada (o se desmonta la página) con una grabación en
  // curso o pendiente de enviar, se descarta — no tiene sentido mandarla a otro contacto.
  useEffect(() => {
    setRecordedAudio(prev => { if (prev) URL.revokeObjectURL(prev.url); return null; });
    setRecording(false);
    setRecordSeconds(0);
    setShowMobileProfile(false);
    return () => {
      mediaStreamRef.current?.getTracks().forEach(t => t.stop());
      mediaRecorderRef.current = null;
      clearInterval(recordTimerRef.current);
    };
  }, [selected?.id]);

  // El formulario de cambio se cierra al cambiar de chat.
  useEffect(() => { setReturnsFormOpen(false); }, [selected?.id]);

  const isHuman = selected?.humanMode;
  const currentStatus = selected?.status || 'bot';
  const isArchived = currentStatus === 'bot_archived' || currentStatus === 'resolved';
  const isUrgentFlag = selected?.urgent === true;
  const selectedInbox = selected ? inboxOf(selected) : null;
  const availableToAdd = allLabels.filter(l => !(selected?.labels ?? []).includes(l.name));

  const slashMatch = reply.match(/^\/(\w*)$/);
  const slashSuggestions = slashMatch
    ? quickReplies.filter(qr => (qr.shortcut ?? '').startsWith(slashMatch[1]))
    : [];

  // 24h WhatsApp window detection
  const lastClientHours = selected?.lastClientMessageAt
    ? hoursAgo(selected.lastClientMessageAt)
    : null;
  // Computed: client hasn't written in >24h (window likely expired)
  // Cliente que nunca escribió (ej: solo recibió una difusión): no hay ventana,
  // solo se puede mandar plantilla. Se mira también el historial por si es un
  // chat viejo sin lastClientMessageAt pero con mensajes del cliente.
  const neverWrote = selected?.channel === 'whatsapp' && lastClientHours === null
    && !messagesLoading && !messages.some(m => m.role === 'user');
  // Meta rechazó el último envío del agente por ventana cerrada (131047): el
  // timestamp puede no reflejarlo (el rechazo llega por webhook, no en la
  // respuesta del POST), así que lo tomamos como ventana cerrada.
  const lastAdminMsg = [...messages].reverse().find(m => m.role === 'admin' || m.role === 'user');
  const lastSendRejected = lastAdminMsg?.role === 'admin' && /^131047/.test(String(lastAdminMsg.msgError ?? ''));
  // Instagram: 7 días (los agentes responden con la etiqueta HUMAN_AGENT de
  // Meta) y no hay plantillas — vencida, solo se espera a que el cliente escriba.
  const isIgChat = selected?.channel === 'instagram';
  const windowHours = isIgChat ? 7 * 24 : 24;
  const computedWindowExpired = isHuman && (
    (lastClientHours !== null && lastClientHours > windowHours) || neverWrote || (!isIgChat && lastSendRejected)
  );
  // Combined: either computed from timestamp OR detected from API error response
  const isWindowExpired = computedWindowExpired || (!isIgChat && apiWindowError);
  // Warning shown when window is approaching (>20h) but not yet expired
  const windowApproaching = isHuman && lastClientHours !== null && lastClientHours > windowHours - (isIgChat ? 24 : 4) && !isWindowExpired;
  // Clear apiWindowError when the window re-opens (client responds and lastClientHours resets)
  if (apiWindowError && !computedWindowExpired && lastClientHours !== null && lastClientHours < 1) {
    setApiWindowError(false);
  }

  const approvedTemplates = templates.filter(t => t.metaStatus === 'APPROVED');
  const canCompose = !!selected && isHuman && !isArchived && !isWindowExpired && !selectMode;
  // Nota de voz: solo WhatsApp (por Instagram el server no manda archivos) y solo
  // si el navegador graba en un formato que WhatsApp acepta.
  const canRecord = selected?.channel === 'whatsapp' && !!pickAudioMimeType();

  const filtered = searchResults !== null
    ? searchResults
    : filter === 'archived'
      ? (archivedConversations ?? []).filter(c => !labelFilter || (c.labels ?? []).includes(labelFilter))
      : conversations.filter(c => {
        const inbox = inboxOf(c);
        if (inbox === 'archived') return false;

        if (filter === 'bot') {
          if (inbox !== 'bot') return false;
        } else if (filter === 'critical') {
          if (!isCritical(c, critCfg)) return false;
        } else if (filter === 'preventa') {
          if (inbox !== 'preventa') return false;
        } else if (filter === 'postventa') {
          if (!isPostventa(inbox)) return false;
          if (postventaSub && inbox !== postventaSub) return false;
        } else if (filter === 'equipo') {
          if (!isTeamConv(c)) return false;
          if (equipoSub && c.assignedTo !== equipoSub) return false;
        } else if (filter === 'mine') {
          const myDept = agent?.department;
          if (!c.humanMode || (c.assignedTo !== myId && c.assignedTo !== agent?.email && (!myDept || c.assignedTo !== myDept))) return false;
        }

        if (labelFilter && !(c.labels ?? []).includes(labelFilter)) return false;
        return true;
      });

  // Crítico: las que más esperan primero. Preventa/Postventa: las críticas
  // arriba (más antiguas primero) y el resto como viene.
  const criticalIds = new Set(conversations.filter(c => isCritical(c, critCfg)).map(c => c.id));
  if (filter === 'critical') {
    filtered.sort(byOldestWaiting);
  } else if (filter === 'equipo') {
    filtered.sort((a, b) => (Number(b.unread) || 0) - (Number(a.unread) || 0) || byOldestWaiting(a, b));
  } else if (filter === 'preventa' || filter === 'postventa') {
    filtered.sort((a, b) => {
      const ca = criticalIds.has(a.id), cb = criticalIds.has(b.id);
      if (ca !== cb) return ca ? -1 : 1;
      return ca ? byOldestWaiting(a, b) : 0;
    });
  }
  const inboxCounts = { critical: criticalIds.size, preventa: 0, postventa: 0, postventa_no_recibio: 0, postventa_recibio: 0 };
  for (const c of conversations) {
    const inbox = inboxOf(c);
    if (inbox === 'preventa') inboxCounts.preventa++;
    else if (isPostventa(inbox)) { inboxCounts.postventa++; inboxCounts[inbox]++; }
  }
  const areas = teamAreas(conversations, nameMap);
  // En Equipo el número es de mensajes sin leer acumulados, no de charlas.
  inboxCounts.equipo = areas.reduce((n, a) => n + a.unread, 0);

  const selectedPill = selected ? pillOf(selected) : null;

  return (
    <div className={styles.page}>
      {/* ---- Sidebar ---- */}
      <aside className={`${styles.sidebar} ${selected ? styles.mobileHiddenPanel : ''}`}>
        <div className={styles.sidebarHeader}>
          <div className={styles.sidebarTop}>
            <h1 className={styles.sidebarTitle}>Conversaciones</h1>
            <button className={styles.newConvBtn} onClick={openNewConvModal} title="Nueva conversación">＋</button>
          </div>
          <input
            className={styles.searchInput}
            type="search"
            placeholder="Buscar por nombre o teléfono"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          <div className={styles.chips} role="tablist" aria-label="Filtros">
            {(seesBandejas(agent) ? FILTERS : TEAM_FILTERS).map(f => (
              <button
                key={f.value}
                onClick={() => { setFilter(f.value); if (f.value !== 'postventa') setPostventaSub(''); if (f.value !== 'equipo') setEquipoSub(''); }}
                className={`${styles.filterChip} ${filter === f.value ? styles.filterChipActive : ''}`}
                role="tab"
                aria-selected={filter === f.value}
              >
                {f.label}
                {inboxCounts[f.value] > 0 && (
                  <em className={styles.filterChipCount}>{inboxCounts[f.value] > 99 ? '99+' : inboxCounts[f.value]}</em>
                )}
              </button>
            ))}
          </div>
          {filter === 'postventa' && (
            <div className={styles.chips} role="tablist" aria-label="Postventa">
              {[['', 'Todas'], ['postventa_no_recibio', BANDEJA_LABELS.postventa_no_recibio], ['postventa_recibio', BANDEJA_LABELS.postventa_recibio]].map(([value, label]) => (
                <button
                  key={value || 'all'}
                  onClick={() => setPostventaSub(value)}
                  className={`${styles.filterChip} ${postventaSub === value ? styles.filterChipActive : ''}`}
                  role="tab"
                  aria-selected={postventaSub === value}
                >
                  {label}
                  {value && inboxCounts[value] > 0 && <em className={styles.filterChipCount}>{inboxCounts[value]}</em>}
                </button>
              ))}
            </div>
          )}
          {filter === 'equipo' && (
            <div className={styles.chips} role="tablist" aria-label="Equipo">
              <button
                onClick={() => setEquipoSub('')}
                className={`${styles.filterChip} ${equipoSub === '' ? styles.filterChipActive : ''}`}
                role="tab"
                aria-selected={equipoSub === ''}
              >
                Todas
              </button>
              {areas.map(a => (
                <button
                  key={a.key}
                  onClick={() => setEquipoSub(a.key)}
                  className={`${styles.filterChip} ${equipoSub === a.key ? styles.filterChipActive : ''}`}
                  role="tab"
                  aria-selected={equipoSub === a.key}
                  title={`${a.chats} charla${a.chats === 1 ? '' : 's'} · ${a.unread} mensaje${a.unread === 1 ? '' : 's'} sin leer`}
                >
                  {a.label}
                  {a.unread > 0 && <em className={styles.filterChipCount}>{a.unread > 99 ? '99+' : a.unread}</em>}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className={styles.convList}>
          {loading ? (
            <p className={styles.empty}>Cargando...</p>
          ) : searching ? (
            <p className={styles.empty}>Buscando...</p>
          ) : (filter === 'archived' && loadingArchived) ? (
            <p className={styles.empty}>Cargando archivados...</p>
          ) : filtered.length === 0 ? (
            <p className={styles.empty}>Sin resultados.</p>
          ) : (
            filtered.map(c => (
              <ConvItem
                key={c.id}
                conv={c}
                active={selected?.id === c.id}
                onClick={() => setSelected(c)}
                pill={pillOf(c)}
                nameMap={nameMap}
                critical={criticalIds.has(c.id)}
              />
            ))
          )}
        </div>
      </aside>

      {/* ---- Thread ---- */}
      <main className={`${styles.thread} ${!selected ? styles.mobileHiddenPanel : ''}`}>
        {!selected ? (
          <div className={styles.threadEmpty}>
            <div className={styles.threadEmptyIcon}>💬</div>
            <p>Seleccioná una conversación</p>
          </div>
        ) : (
          <>
            <div className={styles.threadHeader}>
              <div className={styles.threadHeaderTop}>
                <button
                  type="button"
                  className={styles.backBtn}
                  onClick={() => setSelected(null)}
                  title="Volver al listado"
                >
                  ←
                </button>
                <ConvAvatar conv={selected} size={38} />
                <div className={styles.threadTitle}>
                  <span className={styles.threadName}>
                    {selected.contactName || selected.contactId}
                    {isUrgentFlag && <span className={styles.threadUrgentMark} title="Urgente">⚡</span>}
                  </span>
                  <span className={styles.threadSub}>{contactSubtitle(selected)}</span>
                </div>
                <div className={styles.threadActions}>
                  <button
                    type="button"
                    className={`${styles.iconBtn} ${chatSearchOpen ? styles.iconBtnOn : ''}`}
                    onClick={() => (chatSearchOpen ? closeChatSearch() : setChatSearchOpen(true))}
                    title="Buscar en este chat"
                  >
                    🔍
                  </button>
                  {!isArchived && (agentsList.length > 0 || departments.length > 0) && (
                    <span className={styles.deriveWrap}>
                      {/* En mobile el select queda invisible encima de este ícono */}
                      <span className={`${styles.iconBtn} ${styles.deriveIcon}`} aria-hidden="true">↪</span>
                      <select
                        className={styles.deriveSelect}
                        value=""
                        onChange={e => { if (e.target.value) dispatch('assign_dept', { deptId: e.target.value }); }}
                        disabled={updating}
                        title="Derivar a un departamento o a un agente"
                        aria-label="Derivar a un departamento o a un agente"
                      >
                        <option value="">↪ Derivar…</option>
                        {departments.length > 0 && (
                          <optgroup label="Departamentos">
                            {departments.map(d => (
                              <option key={d.id} value={d.id}>{d.name}</option>
                            ))}
                          </optgroup>
                        )}
                        {agentsList.length > 0 && (
                          <optgroup label="Agentes">
                            {agentsList.map(a => (
                              <option key={a.id} value={a.email}>{a.name}</option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    </span>
                  )}
                  {!isArchived && selectedInbox !== 'bot' && seesBandejas(agent) && (
                    <select
                      className={styles.bandejaSelect}
                      value={selectedInbox}
                      onChange={e => dispatch('set_bandeja', { bandeja: e.target.value })}
                      disabled={updating}
                      title="Mover a otra bandeja"
                      aria-label="Bandeja"
                    >
                      {Object.entries(BANDEJA_LABELS).map(([k, label]) => (
                        <option key={k} value={k}>{k === 'preventa' ? label : `Postventa · ${label}`}</option>
                      ))}
                    </select>
                  )}
                  {seesBandejas(agent) && selected.channel === 'whatsapp' && (
                    <button
                      type="button"
                      className={`${styles.iconBtn} ${returnsFormOpen ? styles.iconBtnOn : ''}`}
                      onClick={() => setReturnsFormOpen(v => !v)}
                      title="Mandar formulario de cambio / devolución"
                      aria-pressed={returnsFormOpen}
                    >
                      📋
                    </button>
                  )}
                  {!isArchived && (
                    <button
                      type="button"
                      className={`${styles.iconBtn} ${selected.critical ? styles.iconBtnUrgent : ''}`}
                      onClick={() => dispatch(selected.critical ? 'unset_critical' : 'set_critical')}
                      disabled={updating}
                      title={selected.critical ? 'Quitar crítico' : 'Marcar como crítico'}
                      aria-pressed={!!selected.critical}
                    >
                      🔴
                    </button>
                  )}
                  {isArchived ? (
                    <button
                      type="button"
                      className={styles.iconBtn}
                      onClick={() => dispatch('to_bot')}
                      disabled={updating}
                      title="Reabrir conversación"
                    >
                      ↩
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={styles.iconBtn}
                      onClick={() => dispatch('bot_archive')}
                      disabled={updating}
                      title="Archivar conversación"
                    >
                      ✓
                    </button>
                  )}
                  <button
                    type="button"
                    className={`${styles.iconBtn} ${styles.profileToggleBtn}`}
                    onClick={() => setShowMobileProfile(v => !v)}
                    title="Ver perfil del cliente"
                  >
                    👤
                  </button>
                </div>
              </div>

              <div className={styles.labelsRow}>
                {/* Canal, estado y asignado (como el panel de siempre de Alto) */}
                <span className={styles.threadHeaderBadges}>
                  <ChannelBadge channel={selected.channel} />
                  <StatusChip status={currentStatus} />
                  {selected.assignedTo && <AgentBadge assignedTo={selected.assignedTo} nameMap={nameMap} />}
                </span>
              </div>
            </div>

            {/* ---- Píldora de estado: quién atiende ---- */}
            <div className={styles.statePillWrap}>
              {isArchived ? (
                <div className={`${styles.statePill} ${styles.statePillMuted}`}>
                  <span>{selectedPill.text === 'Resuelta' ? 'Conversación resuelta' : 'Conversación archivada'}</span>
                </div>
              ) : selectedPill.tone === 'bot' ? (
                <div className={styles.statePill}>
                  <BotFace size={22} />
                  <span>Responde <b>{botName}</b></span>
                  <button
                    type="button"
                    className={styles.statePillBtn}
                    onClick={() => dispatch('take_over', { agentId: myId })}
                    disabled={updating}
                    title="Tomar esta conversación — el bot deja de responder"
                  >
                    Intervenir
                  </button>
                </div>
              ) : (
                <div className={styles.statePill}>
                  {selectedPill.tone === 'agent' ? (
                    <span>Lo atiende <b>{selectedPill.text}</b> · {botName} está en pausa</span>
                  ) : (
                    <span><b className={styles.statePillWait}>{selectedPill.text}</b> · {botName} está en pausa</span>
                  )}
                  <button
                    type="button"
                    className={styles.statePillBtn}
                    onClick={() => dispatch('to_bot')}
                    disabled={updating}
                    title="Enviar al Bot"
                  >
                    Devolver a {botName}
                  </button>
                </div>
              )}
            </div>

            {returnsFormOpen && seesBandejas(agent) && selected.channel === 'whatsapp' && (
              <ReturnsFormSender
                conv={selected}
                orders={customer?.tnOrders ?? []}
                onSent={() => loadMessages(selected.id)}
                onClose={() => setReturnsFormOpen(false)}
              />
            )}

            {chatSearchOpen && (
              <div className={styles.chatSearchBar}>
                <input
                  className={styles.searchInput}
                  placeholder="Buscar en este chat…"
                  value={chatSearch}
                  onChange={e => setChatSearch(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') { e.preventDefault(); stepChatSearch(e.shiftKey ? 1 : -1); }
                    if (e.key === 'Escape') closeChatSearch();
                  }}
                  autoFocus
                />
                <span className={styles.chatSearchCount}>
                  {chatSearch.trim()
                    ? (chatSearchMatches.length ? `${chatSearchCurrentPos + 1} de ${chatSearchMatches.length}` : 'Sin resultados')
                    : ''}
                </span>
                <button type="button" className={styles.chatSearchNav} onClick={() => stepChatSearch(-1)} disabled={!chatSearchMatches.length} title="Anterior (Enter)">↑</button>
                <button type="button" className={styles.chatSearchNav} onClick={() => stepChatSearch(1)} disabled={!chatSearchMatches.length} title="Siguiente (Shift+Enter)">↓</button>
                <button type="button" className={styles.chatSearchNav} onClick={closeChatSearch} title="Cerrar búsqueda">✕</button>
              </div>
            )}

            <div
              className={`${styles.messages} ${dragOver ? styles.messagesDragOver : ''}`}
              ref={messagesContainerRef}
              onScroll={handleMessagesScroll}
              onDragOver={handleDragOver}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
            >
              {messages.length === 0 ? (
                <p className={styles.noMessages}>{messagesLoading ? 'Cargando mensajes…' : 'Sin mensajes aún.'}</p>
              ) : (
                timeline.map(item => {
                  if (item.kind === 'day') {
                    return <div key={item.key} className={styles.daySep}>{item.label}</div>;
                  }
                  if (item.kind === 'handoff') {
                    return <div key={item.key} className={styles.handoffNotice}>{item.text}</div>;
                  }
                  const { msg, index: i } = item;
                  const canRetry = msg.role === 'admin' && msg.msgStatus === 'error'
                    && msg.content?.trim() && !msg.mediaType
                    && !msg.content.startsWith('[Plantilla:');
                  const key = msgKey(msg, i);
                  return (
                    <MessageBubble
                      key={key}
                      msg={msg}
                      msgIndex={i}
                      rootRef={el => { if (el) messageRefs.current[i] = el; else delete messageRefs.current[i]; }}
                      onRetry={canRetry ? handleRetry : null}
                      onQuote={isHuman ? setReplyingTo : null}
                      onForward={() => startForwardSelection(key)}
                      contactId={selected.id}
                      nameMap={nameMap}
                      searchQuery={chatSearchOpen ? chatSearch : ''}
                      isCurrentMatch={i === chatSearchCurrentMsg}
                      selectMode={selectMode}
                      isSelected={selectedKeys.includes(key)}
                      onToggleSelect={() => toggleSelectedKey(key)}
                    />
                  );
                })
              )}
              {dragOver && <div className={styles.dropHint}>Soltá el archivo para adjuntarlo</div>}
            </div>

            {/* Footer: depends on conversation state */}
            {selectMode ? (
              <div className={styles.selectionBar}>
                <button type="button" className={styles.selectionCancel} onClick={cancelSelection} title="Cancelar">✕</button>
                <span className={styles.selectionCount}>
                  {selectedKeys.length} seleccionado{selectedKeys.length === 1 ? '' : 's'}
                </span>
                <button
                  type="button"
                  className={styles.replyBtn}
                  onClick={openForwardModal}
                  disabled={!selectedKeys.length}
                >
                  ↪ Reenviar
                </button>
              </div>
            ) : isArchived ? (
              <div className={styles.archivedBanner}>
                <span>Conversación archivada</span>
                <button
                  className={`${styles.dispatchBtn}`}
                  onClick={() => dispatch('to_bot')}
                  disabled={updating}
                >
                  ↩ Reabrir al Bot
                </button>
              </div>
            ) : isWindowExpired && isIgChat ? (
              /* ---- Instagram: no hay plantillas, solo esperar al cliente ---- */
              <div className={styles.windowExpiredPanel}>
                <div className={styles.windowExpiredHeader}>
                  <span className={styles.windowExpiredIcon}>⛔</span>
                  <div>
                    <p className={styles.windowExpiredTitle}>Ventana de Instagram expirada</p>
                    <p className={styles.windowExpiredDesc}>
                      El cliente no escribió en los últimos {Math.floor(lastClientHours / 24)} días. Meta solo permite responder por Instagram
                      hasta 7 días después del último mensaje del cliente, y en Instagram <strong>no existen las plantillas</strong>.
                      Cuando el cliente vuelva a escribir se habilita de nuevo.
                    </p>
                  </div>
                </div>
              </div>
            ) : isWindowExpired ? (
              /* ---- Window expired: block text, force template ---- */
              <div className={styles.windowExpiredPanel}>
                <div className={styles.windowExpiredHeader}>
                  <span className={styles.windowExpiredIcon}>⛔</span>
                  <div>
                    <p className={styles.windowExpiredTitle}>Ventana de WhatsApp expirada</p>
                    <p className={styles.windowExpiredDesc}>
                      {lastClientHours !== null
                        ? `El cliente no escribió en las últimas ${Math.floor(lastClientHours)}h.`
                        : 'El cliente no ha iniciado la conversación.'}
                      {' '}No podés enviar mensajes de texto libre. Solo podés enviar una <strong>plantilla aprobada</strong> para retomar el contacto.
                    </p>
                  </div>
                </div>

                {!templateSendOpen ? (
                  <button className={styles.openTemplateSendBtn} onClick={openTemplatePanel}>
                    Enviar plantilla aprobada
                  </button>
                ) : (
                  <div className={styles.templateSendForm}>
                    {approvedTemplates.length === 0 ? (
                      <p className={styles.noApprovedWarning}>
                        No tenés plantillas aprobadas. Creá una en la sección Plantillas y esperá la aprobación de Meta.
                      </p>
                    ) : (
                      <>
                        <select
                          className={styles.templateSendSelect}
                          value={selectedTemplate?.id ?? ''}
                          onChange={e => pickTemplate(e.target.value)}
                        >
                          <option value="">Seleccioná una plantilla aprobada...</option>
                          {approvedTemplates.map(t => (
                            <option key={t.id} value={t.id}>
                              {t.displayName} ({t.name})
                            </option>
                          ))}
                        </select>

                        {selectedTemplate && (
                          <div className={styles.templatePreviewInChat}>
                            <p className={styles.templatePreviewText}>{selectedTemplate.bodyText}</p>
                          </div>
                        )}

                        {selectedTemplate?.params?.length > 0 && selectedTemplate.params.map((desc, i) => (
                          <div key={i} className={styles.templateParamRow}>
                            <span className={styles.templateParamLabel}>{`{{${i + 1}}}`} {desc}</span>
                            <input
                              className={styles.templateParamInput}
                              type="text"
                              placeholder={desc}
                              value={templateParams[i] ?? ''}
                              onChange={e => setTemplateParams(prev => {
                                const n = [...prev]; n[i] = e.target.value; return n;
                              })}
                            />
                          </div>
                        ))}

                        {templateSendError && (
                          <p className={styles.templateSendError}>⚠️ {templateSendError}</p>
                        )}

                        <div className={styles.templateSendActions}>
                          <button
                            className={styles.templateSendCancelBtn}
                            onClick={() => { setTemplateSendOpen(false); setSelectedTemplate(null); }}
                          >
                            Cancelar
                          </button>
                          <button
                            className={styles.templateSendSubmitBtn}
                            onClick={sendTemplate}
                            disabled={!selectedTemplate || sendingTemplate}
                          >
                            {sendingTemplate ? 'Enviando...' : 'Enviar plantilla'}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            ) : isHuman ? (
              /* ---- Normal agent reply form ---- */
              <form className={styles.replyForm} onSubmit={sendReply}>
                <div className={styles.replyHumanBadge}>
                  Modo agente — Bot no responde · Respondiendo como <strong>{nameMap[myId] ?? myId}</strong>
                </div>
                {replyingTo && (
                  <div className={styles.replyingToBar}>
                    <div className={styles.replyingToText}>
                      <span className={styles.msgReplyQuoteFrom}>
                        Respondiendo a {replyRoleLabel(replyingTo.role, botName)}
                      </span>
                      <span className={styles.msgReplyQuoteText}>{replyingTo.preview}</span>
                    </div>
                    <button
                      type="button"
                      className={styles.replyingToCancel}
                      onClick={() => setReplyingTo(null)}
                      title="Cancelar cita"
                    >
                      ✕
                    </button>
                  </div>
                )}
                {windowApproaching && (
                  <div className={styles.windowWarning}>
                    {isIgChat
                      ? <>⚠️ El cliente no escribe hace {Math.floor(lastClientHours / 24)} días. La ventana de Instagram (7 días) está por cerrarse — después no se le puede escribir hasta que vuelva a mandar un mensaje.</>
                      : <>⚠️ El cliente no escribe hace {Math.floor(lastClientHours)}h. La ventana de WhatsApp de 24h está por cerrarse — si no responde pronto, los mensajes dejarán de llegar.</>}
                  </div>
                )}
                {pendingFile ? (
                  /* ---- Adjunto elegido: ver qué se manda + texto opcional ---- */
                  <div className={styles.pendingFileRow}>
                    {pendingFile.previewUrl ? (
                      <img src={pendingFile.previewUrl} className={styles.pendingFileThumb} alt="" />
                    ) : (
                      <span className={styles.pendingFileIcon}>
                        {pendingFile.file.type.startsWith('audio/') ? '🎵'
                          : pendingFile.file.type.startsWith('video/') ? '🎬'
                          : (DOC_ICONS[fileExt(pendingFile.file.name)] ?? '📄')}
                      </span>
                    )}
                    <div className={styles.pendingFileInfo}>
                      <span className={styles.pendingFileName}>{pendingFile.file.name}</span>
                      <span className={styles.pendingFileSize}>{formatFileSize(pendingFile.file.size)}</span>
                    </div>
                    {!pendingFile.file.type.startsWith('audio/') && (
                      <input
                        className={styles.pendingFileCaption}
                        placeholder="Agregar un mensaje (opcional)"
                        value={pendingFile.caption}
                        onChange={e => setPendingFile(prev => prev && { ...prev, caption: e.target.value })}
                        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); sendPendingFile(); } }}
                        disabled={sending}
                        autoFocus
                      />
                    )}
                    <button type="button" className={styles.recordDiscardBtn} onClick={discardPendingFile} disabled={sending} title="Quitar adjunto">
                      ✕
                    </button>
                    <button type="button" className={styles.replyBtn} onClick={sendPendingFile} disabled={sending}>
                      {sending ? 'Enviando…' : '📤 Enviar'}
                    </button>
                  </div>
                ) : recordedAudio ? (
                  /* ---- Preview de nota de voz grabada: escuchar antes de mandar ---- */
                  <div className={styles.recordPreviewRow}>
                    <audio className={styles.recordPreviewPlayer} controls src={recordedAudio.url} />
                    <button
                      type="button"
                      className={styles.recordDiscardBtn}
                      onClick={discardRecordedAudio}
                      disabled={sending}
                      title="Descartar grabación"
                    >
                      🗑 Descartar
                    </button>
                    <button
                      type="button"
                      className={styles.replyBtn}
                      onClick={sendRecordedAudio}
                      disabled={sending}
                    >
                      {sending ? '...' : '📤 Enviar audio'}
                    </button>
                  </div>
                ) : recording ? (
                  /* ---- Grabando nota de voz ---- */
                  <div className={styles.recordingRow}>
                    <span className={styles.recordingDot} />
                    <span className={styles.recordingTime}>Grabando… {formatRecordTime(recordSeconds)}</span>
                    <button
                      type="button"
                      className={styles.recordCancelBtn}
                      onClick={cancelRecording}
                      title="Cancelar grabación"
                    >
                      ✕
                    </button>
                    <button
                      type="button"
                      className={styles.recordStopBtn}
                      onClick={stopRecording}
                      title="Cortar grabación"
                    >
                      ⏹ Cortar
                    </button>
                  </div>
                ) : (
                <>
                {quickReplies.length > 0 && (
                  /* ---- Respuestas rápidas: 3 a mano + el selector completo ---- */
                  <div className={styles.qrRow}>
                    {quickReplies.slice(0, 3).map(qr => (
                      <button
                        type="button"
                        key={qr.id}
                        className={styles.qrChip}
                        onClick={() => setReply(qr.text)}
                        title={qr.text}
                      >
                        ⚡ {qr.title || qr.shortcut}
                      </button>
                    ))}
                    <div className={styles.qrWrap}>
                      <button
                        type="button"
                        className={styles.qrBtn}
                        onClick={() => setQrOpen(v => !v)}
                        title="Respuestas rápidas"
                        aria-expanded={qrOpen}
                      >
                        ⚡ Todas ▾
                      </button>
                      {qrOpen && (
                        <div className={styles.qrDropdown}>
                          {quickReplies.map(qr => (
                            <button
                              type="button"
                              key={qr.id}
                              className={styles.qrDropItem}
                              onClick={() => { setReply(qr.text); setQrOpen(false); }}
                            >
                              <span className={styles.qrDropTitle}>
                                {qr.shortcut && <code className={styles.qrDropShortcut}>/{qr.shortcut}</code>}
                                {qr.title || qr.shortcut}
                              </span>
                              <span className={styles.qrDropText}>{qr.text}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
                <div className={styles.replyRow}>
                  <div className={styles.emojiWrap}>
                    <button
                      type="button"
                      className={styles.mediaBtn}
                      onClick={() => setEmojiOpen(v => !v)}
                      disabled={sending}
                      title="Emojis"
                      aria-expanded={emojiOpen}
                    >
                      😊
                    </button>
                    {emojiOpen && (
                      <div className={styles.emojiPicker}>
                        {EMOJIS.map(em => (
                          <button type="button" key={em} className={styles.emojiItem} onClick={() => insertEmoji(em)}>
                            {em}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <input
                    ref={mediaInputRef}
                    type="file"
                    accept="image/*,video/*,audio/*,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    className={styles.mediaFileInput}
                    onChange={handleMediaSelect}
                    disabled={sending}
                  />
                  <button
                    type="button"
                    className={styles.mediaBtn}
                    onClick={() => mediaInputRef.current?.click()}
                    disabled={sending}
                    title="Adjuntar imagen, video, audio o documento (PDF, Word, Excel) — también podés pegar o arrastrar"
                  >
                    📎
                  </button>
                  <div className={styles.replyInputWrap}>
                    {slashSuggestions.length > 0 && (
                      <div className={styles.slashDropdown}>
                        {slashSuggestions.map(qr => (
                          <button
                            type="button"
                            key={qr.id}
                            className={styles.slashDropItem}
                            onClick={() => setReply(qr.text)}
                          >
                            <span className={styles.slashDropShortcut}>/{qr.shortcut}</span>
                            <span className={styles.slashDropTitle}>{qr.title || qr.shortcut}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    <textarea
                      ref={replyInputRef}
                      className={styles.replyInput}
                      rows={1}
                      placeholder="Escribí un mensaje (Enter para enviar)"
                      value={reply}
                      onChange={e => setReply(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendReply(e); } }}
                      onPaste={handlePaste}
                      disabled={sending}
                      spellCheck="true"
                      lang="es"
                    />
                  </div>
                  {canRecord && (
                    <button
                      type="button"
                      className={styles.micBtn}
                      onClick={startRecording}
                      disabled={sending}
                      title="Grabar nota de voz"
                    >
                      🎙️
                    </button>
                  )}
                  <button
                    type="submit"
                    className={styles.sendBtn}
                    disabled={sending || !reply.trim()}
                    title="Enviar"
                    aria-label="Enviar"
                  >
                    {sending ? '…' : '➤'}
                  </button>
                </div>
                </>
                )}
              </form>
            ) : (
              /* ---- Bot is handling the conversation ---- */
              <div className={styles.botFooter}>
                <span className={styles.botFooterDot} />
                <span className={styles.botFooterText}>{botName} está respondiendo automáticamente</span>
                <button
                  className={styles.takeOverBtn}
                  onClick={() => dispatch('take_over', { agentId: myId })}
                  disabled={updating}
                  style={{ marginLeft: 8 }}
                  title="Intervenir — el bot deja de responder"
                >
                  ✋ Tomar conversación
                </button>
              </div>
            )}
          </>
        )}
      </main>

      {forwardItems && (
        <ForwardModal
          items={forwardItems}
          conversations={conversations}
          onClose={() => setForwardItems(null)}
          onDone={handleForwardDone}
        />
      )}

      {/* ---- Profile Panel ---- */}
      {selected && (
        <>
          {showMobileProfile && (
            <div className={styles.profileBackdrop} onClick={() => setShowMobileProfile(false)} />
          )}
          <aside className={`${styles.profilePanel} ${showMobileProfile ? styles.profilePanelOpen : ''}`}>
          <div className={styles.profileHeader}>
            <button
              type="button"
              className={styles.profileCloseBtn}
              onClick={() => setShowMobileProfile(false)}
              title="Cerrar"
            >
              ✕
            </button>
            <span className={styles.profileTitle}>Perfil del cliente</span>
            <button className={styles.syncBtn} onClick={syncCustomer} disabled={syncing} title="Sincronizar con Tienda Nube">
              {syncing ? '...' : '↻ TN'}
            </button>
          </div>

          <div className={styles.profileHero}>
            <ConvAvatar conv={selected} size={64} />
            <span className={styles.profileHeroName}>{customer?.contactName || selected.contactName || selected.contactId}</span>
            {customer?.firstContactAt && (
              <span className={styles.profileHeroSince}>Cliente desde {formatMonthYear(customer.firstContactAt)}</span>
            )}
          </div>


          {customer ? (
            <>
              <div className={styles.profileSection}>
                {customer.contactName && (
                  <div className={styles.profileRow}>
                    <span className={styles.profileKey}>Nombre</span>
                    <span className={styles.profileVal}>{customer.contactName}</span>
                  </div>
                )}
                {customer.channel === 'whatsapp' && customer.id && (
                  <div className={styles.profileRow}>
                    <span className={styles.profileKey}>Teléfono</span>
                    <span className={styles.profileVal}>+{customer.id}</span>
                  </div>
                )}
                {customer.tnEmail && (
                  <div className={styles.profileRow}>
                    <span className={styles.profileKey}>Email</span>
                    <span className={styles.profileVal}>{customer.tnEmail}</span>
                  </div>
                )}
                <div className={styles.profileRow}>
                  <span className={styles.profileKey}>Canal</span>
                  <span className={styles.profileVal}>{customer.channel}</span>
                </div>
                {customer.firstContactAt && (
                  <div className={styles.profileRow}>
                    <span className={styles.profileKey}>1er contacto</span>
                    <span className={styles.profileVal}>{formatDate(customer.firstContactAt)}</span>
                  </div>
                )}
                {customer.tnCustomerId && (
                  <div className={styles.profileRow}>
                    <span className={styles.profileKey}>ID Tienda Nube</span>
                    <span className={styles.profileVal}>#{customer.tnCustomerId}</span>
                  </div>
                )}
              </div>

              {customer.tnOrders?.length > 0 ? (
                <div className={styles.profileSection}>
                  <div className={styles.profileSectionTitle}>Compras ({customer.tnOrders.length})</div>
                  {customer.tnOrders.map(o => (
                    <div key={o.number} className={styles.orderCard}>
                      <div className={styles.orderTop}>
                        <span className={styles.orderNum}>Pedido #{o.number}</span>
                        <span className={styles.orderTotal}>${o.total}</span>
                      </div>
                      <div className={styles.orderMeta}>
                        <span>{o.date ?? '?'}</span>
                        <span className={styles.orderStatus}>{o.status}</span>
                      </div>
                      {o.products?.length > 0 && (
                        <div className={styles.orderProducts}>{o.products.join(', ')}</div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className={styles.profileSection}>
                  <div className={styles.profileSectionTitle}>Compras</div>
                  <p className={styles.profileEmpty}>Sin historial en Tienda Nube</p>
                </div>
              )}

              <div className={styles.profileSection}>
                <div className={styles.summaryHeader}>
                  <span className={styles.profileSectionTitle}>Resumen IA</span>
                  <button
                    className={styles.summaryBtn}
                    onClick={generateSummary}
                    disabled={summaryGenerating}
                  >
                    {summaryGenerating ? '...' : summary ? '↻ Actualizar' : 'Generar'}
                  </button>
                </div>
                {summary ? (
                  <div className={styles.summaryBox}>
                    <p className={styles.summaryText}>{summary.text}</p>
                    <div className={styles.summaryMetrics}>
                      <span className={styles.metricChip}>💬 {summary.metrics?.totalMessages ?? '?'} msgs</span>
                      {summary.metrics?.agentMessages > 0 && (
                        <span className={styles.metricChip}>👤 {summary.metrics.agentMessages} agente</span>
                      )}
                      {summary.metrics?.assignedTo && (
                        <span className={styles.metricChip}>→ {summary.metrics.assignedTo}</span>
                      )}
                      {summary.metrics?.avgResponseTimeSec != null && (
                        <span className={styles.metricChip}>⏱ {summary.metrics.avgResponseTimeSec}s resp.</span>
                      )}
                    </div>
                    {summary.generatedAt && (
                      <span className={styles.summaryTimestamp}>
                        Generado {formatDate(summary.generatedAt)}
                      </span>
                    )}
                  </div>
                ) : (
                  <p className={styles.profileEmpty}>
                    {summaryGenerating ? 'Generando resumen...' : 'Sin resumen. Hacé click en "Generar".'}
                  </p>
                )}
              </div>

              <div className={styles.profileSection}>
                <div className={styles.profileSectionTitle}>Notas del equipo</div>
                <textarea
                  className={styles.notesInput}
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="Anotaciones internas sobre este cliente..."
                  rows={4}
                />
                <button className={styles.saveNotesBtn} onClick={saveNotes} disabled={savingNotes}>
                  {savingNotes ? 'Guardando...' : 'Guardar notas'}
                </button>
              </div>
            </>
          ) : (
            <p className={styles.profileEmpty}>Sin perfil aún.</p>
          )}
          </aside>
        </>
      )}

      {/* ---- Nueva Conversación Modal ---- */}
      {showNewConvModal && (
        <div className={styles.newConvOverlay} onClick={e => e.target === e.currentTarget && setShowNewConvModal(false)}>
          <div className={styles.newConvModal}>
            <div className={styles.newConvModalHeader}>
              <span className={styles.newConvModalTitle}>Nueva conversación</span>
              <button className={styles.newConvCloseBtn} onClick={() => setShowNewConvModal(false)}>×</button>
            </div>
            <form className={styles.newConvForm} onSubmit={handleStartConversation}>
              <div className={styles.newConvRow}>
                <div className={styles.newConvField}>
                  <label className={styles.newConvLabel}>Teléfono *</label>
                  <input
                    className={styles.newConvInput}
                    type="tel"
                    placeholder="ej: 5491112345678"
                    value={newPhone}
                    onChange={e => setNewPhone(e.target.value.replace(/[^\d]/g, '').slice(0, 15))}
                    autoFocus
                  />
                </div>
                <div className={styles.newConvField}>
                  <label className={styles.newConvLabel}>Nombre del contacto</label>
                  <input
                    className={styles.newConvInput}
                    type="text"
                    placeholder="ej: María García"
                    value={newName}
                    onChange={e => setNewName(e.target.value)}
                    maxLength={60}
                  />
                </div>
              </div>
              <div className={styles.newConvField}>
                <label className={styles.newConvLabel}>Plantilla aprobada *</label>
                {templates.length === 0 ? (
                  <p className={styles.newConvHint}>Sin plantillas. Creá una en la sección Plantillas primero.</p>
                ) : templates.every(t => t.metaStatus !== 'APPROVED') ? (
                  <p className={styles.newConvHint}>
                    Ninguna plantilla está aprobada por Meta todavía. Creá una plantilla y esperá la aprobación, o sincronizá el estado en la sección Plantillas.
                  </p>
                ) : (
                  <select
                    className={styles.newConvSelect}
                    value={newTemplate?.id ?? ''}
                    onChange={e => selectTemplate(templates.find(t => t.id === e.target.value) ?? null)}
                  >
                    <option value="">Seleccionar plantilla aprobada...</option>
                    {templates.map(t => {
                      const approved = t.metaStatus === 'APPROVED';
                      if (!approved) return null;
                      return (
                        <option key={t.id} value={t.id}>
                          ✓ {t.displayName} ({t.name})
                        </option>
                      );
                    })}
                  </select>
                )}
              </div>
              {newTemplate && (
                <div className={styles.newConvPreview}>
                  <span className={styles.newConvPreviewText}>{newTemplate.bodyText}</span>
                </div>
              )}
              {newTemplate?.params?.length > 0 && (
                <div className={styles.newConvParamsGroup}>
                  <label className={styles.newConvLabel}>Parámetros de la plantilla</label>
                  {newTemplate.params.map((desc, i) => (
                    <div key={i} className={styles.newConvParamRow}>
                      <span className={styles.newConvParamLabel}>{`{{${i + 1}}}`} {desc}</span>
                      <input
                        className={styles.newConvInput}
                        type="text"
                        placeholder={desc}
                        value={newParams[i] ?? ''}
                        onChange={e => setNewParams(prev => { const n = [...prev]; n[i] = e.target.value; return n; })}
                      />
                    </div>
                  ))}
                </div>
              )}
              {newConvError && <p className={styles.newConvError}>{newConvError}</p>}
              <div className={styles.newConvFooter}>
                <button type="button" className={styles.newConvCancelBtn} onClick={() => setShowNewConvModal(false)}>Cancelar</button>
                <button
                  className={styles.newConvSubmitBtn}
                  type="submit"
                  disabled={newConvSaving || !newPhone.trim() || !newTemplate}
                >
                  {newConvSaving ? 'Enviando...' : 'Iniciar conversación'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
