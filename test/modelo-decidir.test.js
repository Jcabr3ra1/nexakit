import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decidir } from '../plugins/nexakit-modelo/hooks/decidir.js';
import { recomendarPorTexto } from '../plugins/nexakit-modelo/hooks/recomendar.js';

// Modo completo (0.14.0): la barra solo propone subir de modelo o de esfuerzo; nunca bajar, delegar, abrir una
// sesión nueva para ahorrar ni rebajar por el límite de uso.
const dificil = recomendarPorTexto('el login sigue fallando y no sé por qué');
const fallo = recomendarPorTexto('arregla el botón que no guarda');
const diseno = recomendarPorTexto('diseña la arquitectura del módulo de pagos');
const mecanico = recomendarPorTexto('haz commit y push');
const rutina = recomendarPorTexto('añade un botón de exportar');
const d = (extra) => decidir({ model: 'claude-sonnet-5-5', effort: 'medium', ...extra });

test('coincide o sube el esfuerzo; lo mecánico ya no se delega', () => {
  assert.equal(d({ recommendation: rutina }).accion, 'mantener');
  assert.deepEqual([d({ recommendation: fallo }).accion, d({ recommendation: fallo }).texto], ['esfuerzo', 'Sonnet · high']);
  assert.equal(d({ recommendation: mecanico }).accion, 'mantener');
  assert.equal(mecanico.delegar, undefined);
});

test('subir de modelo se propone siempre que el mensaje lo pida, sin delegar ni avisar del coste', () => {
  for (const extra of [{}, { ctx: 90 }, { tokens: 500_000 }]) {
    const r = d({ recommendation: dificil, ...extra });
    assert.deepEqual([r.accion, r.texto], ['cambiar', 'Opus · high']);
  }
  assert.deepEqual([d({ recommendation: diseno }).accion, d({ recommendation: diseno }).texto], ['cambiar', 'Opus · medium']);
});

test('nunca propone bajar de modelo ni de esfuerzo', () => {
  const enOpus = (extra) => decidir({ model: 'claude-opus-5-5', effort: 'high', recommendation: rutina, ...extra });
  assert.equal(enOpus().accion, 'mantener');
  assert.equal(enOpus({ recommendation: mecanico }).accion, 'mantener');
  assert.equal(enOpus({ recommendation: fallo }).accion, 'mantener', 'en Opus high un fallo normal ya está cubierto');
  assert.equal(enOpus({ effort: 'xhigh', recommendation: dificil }).accion, 'mantener', 'no baja de xhigh a high');
  assert.deepEqual([enOpus({ effort: 'medium', recommendation: fallo }).accion, enOpus({ effort: 'medium', recommendation: fallo }).texto], ['esfuerzo', 'high']);
});

test('sin esfuerzo conocido no inventa si coincide', () => {
  assert.equal(decidir({ model: 'claude-sonnet-5-5', effort: null, recommendation: rutina }), null);
  assert.equal(decidir({ model: 'claude-sonnet-5-5', effort: null, recommendation: dificil }).accion, 'cambiar', 'subir de modelo sí se sabe');
  assert.equal(decidir({ model: 'claude-sonnet-5-5', effort: 'medium', recommendation: null }), null);
});

test('el texto relaciona el mensaje con el anterior y no baja el esfuerzo en preguntas', () => {
  assert.deepEqual([fallo.model, fallo.effort, fallo.fallo], ['sonnet', 'high', true]);
  for (const t of ['tampoco funcionó', 'de nuevo el mismo problema', 'no se arregló', 'no quedó bien'])
    assert.deepEqual([recomendarPorTexto(t, fallo).model, recomendarPorTexto(t, fallo).delegar], ['opus', undefined], t);
  assert.equal(recomendarPorTexto('tampoco me gusta ese color', rutina).model, 'sonnet', 'sin un fallo antes no es un reintento');
  for (const t of ['¿por qué usamos zod aquí?', '¿ya están instalados los mods?', 'tengo una pregunta: ¿esa skill tiene nombre y descripción?', 'qué hace este hook?'])
    assert.deepEqual([recomendarPorTexto(t).model, recomendarPorTexto(t).effort], ['sonnet', 'medium'], t);
  assert.equal(recomendarPorTexto('¿por qué falla el login?').effort, 'high', 'una pregunta sobre un fallo sigue siendo un fallo');
});
