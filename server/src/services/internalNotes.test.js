import { test } from 'node:test';
import assert from 'node:assert/strict';
import { derivationNoteText, withoutNotes, isInternalNote } from './internalNotes.js';

test('derivación a mano entre sectores', () => {
  assert.equal(
    derivationNoteText({ by: 'Juan', fromName: 'Atención al cliente', toName: 'Logística' }),
    '↪ Juan derivó la conversación de Atención al cliente a Logística',
  );
});

test('pase a una persona y sin sector anterior', () => {
  assert.equal(derivationNoteText({ by: 'Juan', toName: 'Pedro', toIsAgent: true }), '↪ Juan le pasó la conversación a Pedro');
});

test('derivación del bot con motivo; mismo sector no repite el "de"', () => {
  assert.equal(
    derivationNoteText({ fromName: 'Logística', toName: 'Logística', reason: 'Cambio, devolución o garantía' }),
    '↪ El bot derivó la conversación a Logística · Motivo: Cambio, devolución o garantía',
  );
});

test('withoutNotes saca solo las notas', () => {
  const msgs = [{ role: 'user' }, { role: 'note' }, { role: 'assistant' }];
  assert.deepEqual(withoutNotes(msgs).map(m => m.role), ['user', 'assistant']);
  assert.equal(isInternalNote(msgs[1]), true);
  assert.deepEqual(withoutNotes(undefined), []);
});
