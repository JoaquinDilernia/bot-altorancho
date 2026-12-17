// Notas internas del historial del chat (role 'note'): las ve solo el equipo
// en el panel, como las líneas amarillas de "X tomó la conversación". No se
// mandan al cliente, no las ve el bot y no cuentan como respuesta.

export const NOTE_ROLE = 'note';

export function isInternalNote(msg) {
  return msg?.role === NOTE_ROLE;
}

export function withoutNotes(messages) {
  return (messages ?? []).filter(m => !isInternalNote(m));
}

/**
 * Texto de la nota cuando una conversación se deriva.
 *  - by: quién derivó (nombre del agente) o null si fue el bot.
 *  - fromName / toName: sector o persona de antes y de ahora.
 *  - toIsAgent: si se le pasó a una persona en vez de a un sector.
 *  - reason: motivo (lo elige el bot al derivar).
 */
export function derivationNoteText({ by = null, fromName = null, toName, toIsAgent = false, reason = null }) {
  const who = by?.trim() || 'El bot';
  const target = toName?.trim() || 'Atención al cliente';
  const from = fromName && fromName !== target ? ` de ${fromName}` : '';
  const action = toIsAgent
    ? `le pasó la conversación${from} a ${target}`
    : `derivó la conversación${from} a ${target}`;
  return `↪ ${who} ${action}${reason ? ` · Motivo: ${reason}` : ''}`;
}
