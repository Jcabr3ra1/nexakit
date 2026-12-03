import { test } from 'node:test';
import assert from 'node:assert/strict';
import { esRebajado, rebajaLaRevision, seMideAPlenaCapacidad } from '../dist/fabrica/plena-capacidad.js';
import { planificarBanco } from '../dist/fabrica/banco/ejecutar.js';
import { evidenciaVacia, actualizar } from '../dist/fabrica/evidencia.js';

test('rebajaLaRevision: familias ligeras y esfuerzo bajo fuera; Claude y los ids de Antigravity sin sufijo, dentro', () => {
  const r = (ia, modelo, esfuerzo = null) => rebajaLaRevision({ ia, modelo, esfuerzo });
  assert.equal(r('claude', 'revisor-de-calidad'), false);
  assert.equal(r('codex', 'gpt-6.2-sol', 'high'), false);
  assert.equal(r('codex', 'gpt-6.2-sol', 'xhigh'), false);
  assert.equal(r('codex', 'gpt-6.1-terra', 'medium'), true);
  assert.equal(r('codex', 'gpt-6.2-sol', null), true);
  assert.equal(r('codex', 'gpt-6-luna', 'max'), true);
  assert.equal(r('antigravity', 'gemini-4-neon-high'), false);
  assert.equal(r('antigravity', 'gemini-4-neon-medium'), true);
  assert.equal(r('antigravity', 'gemini-4-hydrogen-high'), true);
  assert.equal(r('antigravity', 'gemini-3.8-flash-high'), true);
  assert.equal(r('antigravity', 'claude-haiku-5-high'), true);
  // Sin sufijo de esfuerzo el modelo usa su nivel propio: se admite (en un encargo, no).
  assert.equal(r('antigravity', 'gemini-pro-orchestrator-neon'), false);
  assert.equal(esRebajado({ ia: 'antigravity', modelo: 'gemini-pro-orchestrator-neon', esfuerzo: null }), true);
});

const CATALOGOS = {
  codex: [
    { modelo: 'gpt-6.2-sol', esfuerzos: ['low', 'medium', 'high', 'xhigh'] },
    { modelo: 'gpt-6-luna', esfuerzos: ['low', 'medium', 'high'] },
    { modelo: 'gpt-6.1-terra', esfuerzos: ['low', 'medium'] },
  ],
  antigravity: ['gemini-4-neon-low', 'gemini-4-neon-high', 'gemini-4-neon-xhigh', 'gemini-4-hydrogen-high', 'gemini-3.8-flash-medium', 'gemini-pro-orchestrator-neon']
    .map((modelo) => ({ modelo, esfuerzos: [] })),
};

test('banco fase 1: no mide modelos rebajados y empieza en el esfuerzo pleno más bajo', () => {
  const plan = planificarBanco({ fase: 1, catalogos: CATALOGOS, evidencia: evidenciaVacia(), estaciones: ['seguridad'] });
  assert.deepEqual(
    plan.ejecuciones.map((e) => [e.ia, e.modelo, e.esfuerzo]),
    [
      ['codex', 'gpt-6.2-sol', 'high'],
      ['antigravity', 'gemini-4-neon-high', null],
      ['antigravity', 'gemini-pro-orchestrator-neon', null],
    ],
  );
  assert.ok(plan.avisos.some((a) => /gpt-6-luna/u.test(a) && /plena capacidad/u.test(a)), plan.avisos.join('\n'));
  assert.ok(plan.avisos.some((a) => /gpt-6\.1-terra/u.test(a)), plan.avisos.join('\n'));
});

test('banco fase 2: los finalistas se miden con high y xhigh, y un finalista rebajado no pasa', () => {
  let ev = evidenciaVacia();
  for (const [ia, modelo, esfuerzo] of [['codex', 'gpt-6.2-sol', 'high'], ['codex', 'gpt-6-luna', 'high'], ['antigravity', 'gemini-4-neon-high', null]]) {
    ev = actualizar(ev, { ia, modelo, esfuerzo, estacion: 'seguridad' }, { aciertos: 9, fallos: 1, tokens: 1000, segundos: 1, fuente: 'banco' });
  }
  const plan = planificarBanco({ fase: 2, catalogos: CATALOGOS, evidencia: ev, estaciones: ['seguridad'] });
  const pares = [...new Set(plan.ejecuciones.map((e) => `${e.modelo} ${e.esfuerzo ?? ''}`.trim()))].sort();
  assert.deepEqual(pares, ['gemini-4-neon-high', 'gemini-4-neon-xhigh', 'gpt-6.2-sol high', 'gpt-6.2-sol xhigh']);
});

test('seMideAPlenaCapacidad: el banco solo mide entradas con una variante plena y de familia no rebajada', () => {
  const m = (ia, modelo, esfuerzos = []) => seMideAPlenaCapacidad(ia, { modelo, esfuerzos });
  assert.equal(m('codex', 'gpt-6.2-sol', ['low', 'high']), true);
  assert.equal(m('codex', 'gpt-6.1-terra', ['low', 'medium']), false);
  assert.equal(m('codex', 'gpt-6-luna', ['high', 'xhigh']), false);
  assert.equal(m('codex', 'gpt-sin-esfuerzos'), false);
  assert.equal(m('antigravity', 'gemini-4-neon-high'), true);
  assert.equal(m('antigravity', 'gemini-4-neon-medium'), false);
  assert.equal(m('antigravity', 'gemini-pro-orchestrator-neon'), true);
  assert.equal(m('antigravity', 'gemini-4-hydrogen-high'), false);
  assert.equal(m('antigravity', 'gemini-3.8-flash-xhigh'), false);
  assert.equal(m('claude', 'claude-haiku-5-5'), true);
});
