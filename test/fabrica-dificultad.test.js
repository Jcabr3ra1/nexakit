import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { elegirConEvidencia, registrarEjecucion, registrarValoracion } from '../dist/fabrica/encargo/evidencia.js';
import { candidatosDe, deTabla, enCatalogo, masDificil, riesgoDelTipo } from '../dist/fabrica/encargo/reparto.js';
import { guardarCriterio } from '../dist/fabrica/preferencias.js';

const temporales = [];
test.after(() => {
  for (const dir of temporales) rmSync(dir, { recursive: true, force: true });
});

const todos = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const CODEX = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna'].map((modelo) => ({ modelo, esfuerzos: todos }));
const AGY = [
  ...['low', 'medium', 'high', 'xhigh'].flatMap((e) => [`gemini-4-neon-${e}`, `gemini-helium-${e}`]),
  ...['low', 'medium', 'high'].flatMap((e) => [`claude-opus-5-5-${e}`, `claude-sonnet-5-5-${e}`, `gemini-4-carbon-${e}`]),
  'gemini-pro-orchestrator-neon',
].map((modelo) => ({ modelo, esfuerzos: [] }));
const primero = (tipo, ia, dificultad) => {
  const c = candidatosDe(tipo, ia, ia === 'codex' ? CODEX : AGY, dificultad)[0];
  return [c.modelo, c.esfuerzo].filter(Boolean).join(' ');
};

test('la dificultad mueve el esfuerzo un nivel y nunca lo lleva a max', () => {
  assert.equal(primero('pruebas', 'codex', 'facil'), 'gpt-6.2-sol medium');
  assert.equal(primero('pruebas', 'codex', 'normal'), 'gpt-6.2-sol high');
  assert.equal(primero('pruebas', 'codex', 'dificil'), 'gpt-6.2-sol xhigh');
  assert.equal(primero('documentar', 'codex', 'facil'), 'gpt-6.2-sol low');
  assert.equal(primero('depurar', 'codex', 'dificil'), 'gpt-6.3-astra xhigh');
  assert.equal(primero('refactor', 'antigravity', 'facil'), 'claude-opus-5-5-medium');
  // Opus no tiene xhigh en Antigravity: se queda en lo más alto que admite.
  assert.equal(primero('refactor', 'antigravity', 'dificil'), 'claude-opus-5-5-high');
  assert.equal(primero('implementar', 'antigravity', 'dificil'), 'gemini-4-neon-xhigh');
});

test('lo fácil prueba antes el modelo rápido de Antigravity, y lo difícil el más capaz de Codex', () => {
  assert.equal(primero('implementar', 'antigravity', 'facil'), 'gemini-helium-high');
  assert.equal(primero('implementar', 'codex', 'dificil'), 'gpt-6.3-astra high');
  assert.deepEqual(candidatosDe('implementar', 'codex', CODEX, 'dificil').map((c) => c.modelo), ['gpt-6.3-astra', 'gpt-6.2-sol']);
  // Depurar y refactor no bajan al modelo rápido aunque la pieza sea fácil.
  assert.ok(candidatosDe('depurar', 'antigravity', AGY, 'facil').every((c) => !c.modelo.includes('helium')));
});

test('la versión más nueva de cada familia sale del catálogo, sin tocar la tabla', () => {
  const nuevo = [...CODEX, { modelo: 'gpt-6.10-sol', esfuerzos: todos }, { modelo: 'gpt-7-sol-mini', esfuerzos: todos }];
  assert.equal(candidatosDe('implementar', 'codex', nuevo)[0].modelo, 'gpt-6.10-sol', '6.10 es posterior a 6.2');
  const opus = [...AGY, { modelo: 'claude-opus-5-6-high', esfuerzos: [] }, { modelo: 'claude-opus-5-6-low', esfuerzos: [] }];
  assert.equal(candidatosDe('refactor', 'antigravity', opus)[0].modelo, 'claude-opus-5-6-high');
  assert.equal(enCatalogo({ ia: 'codex', modelo: 'gpt-6.1-sol', esfuerzo: 'high' }, CODEX).modelo, 'gpt-6.2-sol');
  assert.equal(enCatalogo({ ia: 'codex', modelo: 'gpt-6.2-sol', esfuerzo: 'high' }, [CODEX[0]]), null);
});

test('max y ultra no entran solos, salvo que el modelo no admita otro', () => {
  const sol = (esfuerzos) => [{ modelo: 'gpt-6.2-sol', esfuerzos }];
  assert.equal(candidatosDe('pruebas', 'codex', sol(['high', 'max']), 'dificil')[0].esfuerzo, 'high');
  assert.equal(candidatosDe('pruebas', 'codex', sol(['low', 'max', 'ultra']), 'dificil')[0].esfuerzo, 'low');
  assert.equal(candidatosDe('pruebas', 'codex', sol(['max', 'ultra']))[0].esfuerzo, 'max');
  const opus = ['claude-opus-5-5-high', 'claude-opus-5-5-max'].map((modelo) => ({ modelo, esfuerzos: [] }));
  assert.equal(candidatosDe('refactor', 'antigravity', opus, 'dificil')[0].modelo, 'claude-opus-5-5-high');
});

test('riesgo y siguiente dificultad', () => {
  assert.deepEqual(['facil', 'normal', 'dificil'].map((d) => riesgoDelTipo('implementar', d)), ['bajo', 'medio', 'alto']);
  assert.deepEqual(['facil', 'normal', 'dificil'].map((d) => riesgoDelTipo('depurar', d)), ['medio', 'alto', 'alto']);
  assert.deepEqual(['facil', 'normal', 'dificil'].map(masDificil), ['normal', 'dificil', 'dificil']);
});

// ---------------------------------------------------------------------------------------------
// Con encargos ya valorados

function historial() {
  const home = mkdtempSync(path.join(tmpdir(), 'dificultad-'));
  temporales.push(home);
  let n = 0;
  const informe = (modelo, esfuerzo, extra) => ({
    id: `e-${(n += 1)}`, estado: 'ok', ia: esfuerzo === null ? 'antigravity' : 'codex', modelo, esfuerzo, tipo: 'implementar',
    tokens: { total: 100 }, segundos: 1, fecha: new Date(Date.UTC(2026, 11, 1) + n * 1000).toISOString(), ...extra,
  });
  return {
    home,
    valorar: async (veces, modelo, esfuerzo, resultado, extra = {}) => {
      for (let i = 0; i < veces; i += 1) await registrarValoracion(home, informe(modelo, esfuerzo, extra), resultado);
    },
    explorar: () => registrarEjecucion(home, informe('gpt-6.2-sol', 'high'), true),
    ejecutar: async (veces, modelo, esfuerzo, extra) => {
      for (let i = 0; i < veces; i += 1) await registrarEjecucion(home, informe(modelo, esfuerzo, extra), false);
    },
    elegir: async (tipo, dificultad = 'normal', ias = ['codex', 'antigravity']) => {
      const filas = ias.map((ia) => deTabla(tipo, ia, dificultad));
      const d = await elegirConEvidencia(home, filas.flat(), filas.map((f) => f[0]), riesgoDelTipo(tipo, dificultad), tipo, dificultad);
      return { ...d, explicacion: d.eleccion === null ? undefined : d.explicar(d.eleccion), nombre: d.eleccion === null ? null : [d.eleccion.modelo, d.eleccion.esfuerzo].filter(Boolean).join(' ') };
    },
  };
}

test('tener medido solo un esfuerzo ya no obliga a usarlo en todo', async () => {
  const h = historial();
  await h.valorar(12, 'gpt-6.2-sol', 'high', 'aplicado');
  await h.valorar(3, 'gemini-4-neon-high', null, 'descartado');
  assert.equal((await h.elegir('documentar')).nombre, 'gpt-6.2-sol medium');
  assert.equal((await h.elegir('pruebas')).nombre, 'gpt-6.2-sol high');
  assert.equal((await h.elegir('pruebas', 'dificil')).nombre, 'gpt-6.2-sol xhigh');
  const facil = await h.elegir('pruebas', 'facil');
  assert.equal(facil.nombre, 'gpt-6.2-sol medium');
  assert.match(facil.explicacion, /12 encargos valorados/u);
});

test('si un esfuerzo falla más de lo que acierta, sube al siguiente y lo dice', async () => {
  const h = historial();
  await h.valorar(12, 'gpt-6.2-sol', 'high', 'aplicado');
  await h.valorar(3, 'gemini-4-neon-high', null, 'descartado');
  await h.valorar(2, 'gpt-6.2-sol', 'medium', 'descartado', { dificultad: 'facil' });
  assert.equal((await h.elegir('implementar', 'facil', ['codex'])).nombre, 'gpt-6.2-sol medium', 'dos fallos aún no bastan');
  await h.valorar(1, 'gpt-6.2-sol', 'medium', 'descartado', { dificultad: 'facil' });
  const d = await h.elegir('implementar', 'facil', ['codex']);
  assert.equal(d.nombre, 'gpt-6.2-sol high');
  assert.match(d.explicacion, /medium falló más de lo que acertó/u);
});

test('agotar el tiempo o fallar sin entregar no sube el esfuerzo', async () => {
  for (const estado of ['tiempo-agotado', 'fallido', 'invalido']) {
    const h = historial();
    await h.ejecutar(4, 'gpt-6.2-sol', 'high', { estado });
    assert.equal((await h.elegir('implementar', 'normal', ['codex'])).nombre, 'gpt-6.2-sol high', estado);
    await h.valorar(2, 'gpt-6.2-sol', 'high', 'descartado');
    assert.equal((await h.elegir('implementar', 'normal', ['codex'])).nombre, 'gpt-6.2-sol high', 'dos entregas malas no bastan');
    await h.valorar(1, 'gpt-6.2-sol', 'high', 'descartado');
    assert.equal((await h.elegir('implementar', 'normal', ['codex'])).nombre, 'gpt-6.2-sol xhigh');
  }
});

test('lo que queda sin valorar en una versión no borra lo aprendido con las demás', async () => {
  const h = historial();
  await h.valorar(12, 'gpt-6.2-sol', 'high', 'aplicado');
  await h.valorar(4, 'gemini-4-neon-high', null, 'descartado');
  await h.ejecutar(13, 'gpt-6.1-sol', 'medium');
  assert.equal((await h.elegir('implementar')).nombre, 'gpt-6.2-sol high');
  // Si es lo propio lo que nadie valora, deja de contar.
  await h.ejecutar(13, 'gpt-6.2-sol', 'high');
  assert.equal((await h.elegir('implementar')).eleccion.ia, 'antigravity');
});

test('la explicación habla del modelo y el esfuerzo que se usan, no de los pedidos', async () => {
  const h = historial();
  await h.valorar(4, 'gpt-6.2-sol', 'high', 'descartado');
  const d = await h.elegir('implementar', 'normal', ['codex']);
  assert.equal(d.nombre, 'gpt-6.2-sol xhigh');
  const texto = d.explicar({ ia: 'codex', modelo: 'gpt-6.4-sol', esfuerzo: 'high' });
  assert.match(texto, /codex gpt-6\.4-sol high .*xhigh no está en su catálogo.*otras versiones/u);
  assert.doesNotMatch(d.explicacion, /catálogo|otras versiones/u);
});

test('una IA que acumula encargos sin entregar no recibe pruebas de modelos nuevos', async () => {
  const h = historial();
  await h.valorar(12, 'gpt-6.2-sol', 'high', 'aplicado');
  await h.ejecutar(5, 'gemini-4-neon-high', null, { estado: 'tiempo-agotado' });
  assert.equal((await h.elegir('implementar', 'facil')).avanzarExploracion, false);
  await h.valorar(6, 'gemini-4-neon-high', null, 'aplicado');
  assert.equal((await h.elegir('implementar', 'facil')).avanzarExploracion, true);
});

test('un esfuerzo menor que ya demostró bastar se aprovecha, salvo en lo difícil o buscando calidad', async () => {
  const h = historial();
  await h.valorar(20, 'gpt-6.2-sol', 'medium', 'aplicado', { tipo: 'pruebas' });
  const d = await h.elegir('pruebas', 'normal', ['codex']);
  assert.equal(d.nombre, 'gpt-6.2-sol medium');
  assert.match(d.explicacion, /medium ya demostró que basta/u);
  assert.equal((await h.elegir('pruebas', 'dificil', ['codex'])).nombre, 'gpt-6.2-sol xhigh');
  await guardarCriterio(h.home, 'calidad');
  assert.equal((await h.elegir('pruebas', 'normal', ['codex'])).nombre, 'gpt-6.2-sol high');
});

test('acertar en lo fácil prueba menos para lo difícil, y fallar en lo difícil pesa menos en lo fácil', async () => {
  const calidad = async (h, dificultad) => Number(/≥ ([\d,]+)/u.exec((await h.elegir('pruebas', dificultad, ['codex'])).explicacion)[1].replace(',', '.'));
  const facil = historial();
  await facil.valorar(10, 'gpt-6.2-sol', 'medium', 'aplicado', { tipo: 'pruebas', dificultad: 'facil' });
  assert.ok(await calidad(facil, 'dificil') < await calidad(facil, 'facil'));
  const dificil = historial();
  await dificil.valorar(10, 'gpt-6.2-sol', 'xhigh', 'descartado', { tipo: 'pruebas', dificultad: 'dificil' });
  await dificil.valorar(10, 'gpt-6.2-sol', 'high', 'aplicado', { tipo: 'pruebas' });
  assert.ok(await calidad(dificil, 'dificil') < await calidad(dificil, 'facil'));
});

test('una versión nueva hereda el historial de su familia', async () => {
  const h = historial();
  await h.valorar(12, 'gpt-6.2-astra', 'high', 'aplicado', { tipo: 'depurar' });
  await h.valorar(3, 'gemini-4-carbon-high', null, 'descartado', { tipo: 'depurar' });
  const d = await h.elegir('depurar');
  assert.equal(d.nombre, 'gpt-6.3-astra high');
  assert.match(d.explicacion, /12 encargos valorados.*otras versiones/u);
});

test('un modelo recién puesto en la tabla se prueba uno de cada cuatro turnos, nunca en lo difícil', async () => {
  const h = historial();
  await h.valorar(12, 'gpt-6.2-sol', 'high', 'aplicado');
  await h.valorar(12, 'gemini-4-neon-high', null, 'aplicado');
  for (let i = 0; i < 3; i += 1) {
    const d = await h.elegir('implementar', 'facil');
    assert.doesNotMatch(d.nombre, /helium/u);
    assert.equal(d.avanzarExploracion, true);
    await h.explorar();
  }
  const d = await h.elegir('implementar', 'facil');
  assert.equal(d.nombre, 'gemini-helium-high');
  assert.match(d.explicacion, /se prueba gemini-helium-high a propósito/u);
  const refactor = await h.elegir('refactor', 'dificil');
  assert.equal(refactor.exploracion, undefined);
  assert.equal(refactor.avanzarExploracion, false);
  await h.valorar(3, 'gemini-helium-high', null, 'aplicado');
  assert.equal((await h.elegir('implementar', 'facil')).exploracion, undefined, 'con tres resultados ya compite como los demás');
});
