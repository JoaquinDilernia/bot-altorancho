import { describe, it, expect } from 'vitest';
import { inboxOf, businessMsBetween, isCritical, byOldestWaiting } from './bandejas.js';

// Martes 15/12/2026 en hora Argentina (UTC-3) → UTC = +3 h.
const ar = (d, h, m = 0) => Date.UTC(2026, 11, d, h + 3, m);
const H = 60 * 60 * 1000;

describe('inboxOf', () => {
  it('bot, archivada y bandejas', () => {
    expect(inboxOf({ status: 'bot', humanMode: false })).toBe('bot');
    expect(inboxOf({ status: 'resolved', humanMode: true })).toBe('archived');
    expect(inboxOf({ status: 'escalated', humanMode: true, bandeja: 'postventa_recibio' })).toBe('postventa_recibio');
    expect(inboxOf({ status: 'escalated', humanMode: true, bandeja: 'preventa', assignedTo: 'facturacion' })).toBe('facturacion');
    expect(isCritical({ status: 'escalated', humanMode: true, assignedTo: 'facturacion', critical: true })).toBe(false);
    expect(inboxOf({ status: 'escalated', humanMode: true })).toBe('preventa');
    expect(inboxOf({ status: 'escalated', humanMode: true, bandeja: 'raro' })).toBe('preventa');
  });
});

describe('businessMsBetween', () => {
  it('cuenta solo 9 a 18 de lunes a viernes', () => {
    expect(businessMsBetween(ar(15, 10), ar(15, 12))).toBe(2 * H);
    // De 17 h a las 10 h del día siguiente: 1 h + 1 h
    expect(businessMsBetween(ar(15, 17), ar(16, 10))).toBe(2 * H);
    // Viernes 18/12 17 h → lunes 21/12 10 h: 1 h + 1 h (fin de semana no cuenta)
    expect(businessMsBetween(ar(18, 17), ar(21, 10))).toBe(2 * H);
  });
  it('respeta el horario de Config', () => {
    expect(businessMsBetween(ar(15, 8), ar(15, 12), { businessHoursStart: 10, businessHoursEnd: 20 })).toBe(2 * H);
  });
});

describe('isCritical', () => {
  const esc = { status: 'escalated', humanMode: true };
  it('flag del server o del bot', () => {
    expect(isCritical({ ...esc, critical: true })).toBe(true);
    expect(isCritical({ status: 'resolved', critical: true })).toBe(false);
  });
  it('espera larga dentro del horario', () => {
    const conv = { ...esc, escalatedAt: new Date(ar(15, 10)).toISOString() };
    expect(isCritical(conv, {}, ar(15, 11, 59))).toBe(false);
    expect(isCritical(conv, {}, ar(15, 12))).toBe(true);
    expect(isCritical(conv, { criticalWaitHours: 3 }, ar(15, 12))).toBe(false);
  });
  it('si alguien contestó y el cliente no volvió a escribir, no espera', () => {
    const conv = { ...esc, escalatedAt: { _seconds: ar(15, 10) / 1000 }, firstAgentResponseAt: { _seconds: ar(15, 10, 5) / 1000 } };
    expect(isCritical(conv, {}, ar(15, 17))).toBe(false);
  });
  it('waitingSince manda', () => {
    const conv = { ...esc, waitingSince: { _seconds: ar(15, 9) / 1000 }, firstAgentResponseAt: { _seconds: 1 } };
    expect(isCritical(conv, {}, ar(15, 11, 30))).toBe(true);
  });
  it('la que entró de noche no amanece crítica', () => {
    const conv = { ...esc, escalatedAt: new Date(ar(14, 22)).toISOString() };
    expect(isCritical(conv, {}, ar(15, 9, 30))).toBe(false);
  });
});

it('byOldestWaiting', () => {
  const a = { status: 'escalated', humanMode: true, escalatedAt: new Date(ar(15, 11)).toISOString() };
  const b = { status: 'escalated', humanMode: true, escalatedAt: new Date(ar(15, 10)).toISOString() };
  const c = { status: 'escalated', humanMode: true, escalatedAt: new Date(ar(15, 9)).toISOString(), firstAgentResponseAt: 1 };
  expect([a, c, b].sort(byOldestWaiting)).toEqual([b, a, c]);
});

import { teamAreas } from './bandejas.js';
describe('teamAreas', () => {
  it('agrupa por área asignada, suma sin leer y ordena por más acumulados', () => {
    const convs = [
      { status: 'escalated', humanMode: true, assignedTo: 'facturacion', unread: 3 },
      { status: 'escalated', humanMode: true, assignedTo: 'facturacion', unread: 2 },
      { status: 'escalated', humanMode: true, assignedTo: 'logistica', unread: 0 },
      { status: 'escalated', humanMode: true, assignedTo: 'atencion', unread: 7 },
      { status: 'resolved', humanMode: true, assignedTo: 'logistica', unread: 9 },
      { status: 'bot', humanMode: false, assignedTo: null, unread: 4 },
    ];
    expect(teamAreas(convs, { facturacion: 'Facturación', atencion: 'Atención al cliente' })).toEqual([
      { key: 'atencion', label: 'Atención al cliente', chats: 1, unread: 7 },
      { key: 'facturacion', label: 'Facturación', chats: 2, unread: 5 },
      { key: 'logistica', label: 'logistica', chats: 1, unread: 0 },
    ]);
  });
});
