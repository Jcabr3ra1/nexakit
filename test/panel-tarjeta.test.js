import assert from 'node:assert/strict';
import test from 'node:test';
import { agotamiento, SEPARACION, tarjeta } from '../plugins/nexakit-modelo/hooks/panel.js';

const ahora = new Date(2026, 11, 27, 13, 0).getTime();
const dentroDe = (horas) => new Date(ahora + horas * 60 * 60 * 1000).toISOString();
const texto = (segmentos) => segmentos.map((s) => s.text).join('');
const cinco = (percentUsed, horas = 2.5) => ({ kind: 'five_hour', percentUsed, resetsAt: dentroDe(horas) });
const semana = (percentUsed, horas = 96) => ({ kind: 'seven_day', percentUsed, resetsAt: dentroDe(horas) });
const estado = (extra = {}) => ({
  model: 'claude-opus-5-6', effort: 'high', cache: { read: 94, creation: 4, input: 2, turnos: 3 }, ahora, columnas: 110, filas: 30,
  usage: { context: { window: 200000, tokens: 84000, percent: 42 }, rateLimits: [cinco(18), semana(31)] }, ...extra,
});

test('una columna por medida, con su cifra, su medidor y su nota', () => {
  const t = tarjeta(estado());
  assert.deepEqual(t.medidas.map((m) => [m.titulo.text, m.valor.text, m.nota.text]), [
    ['Contexto', '42%', '84k de 200k'], ['5 horas', '18%', 'se reinicia 15:30'], ['Semana', '31%', 'se reinicia jue 13:00'],
  ]);
  assert.match(texto(t.cabecera.izquierda), /Opus 5\.6.*high/u);
  assert.equal(texto(t.cabecera.derecha), '● caché 94%');
  assert.equal(t.borde, 'promptBorder');
});

test('las columnas y sus medidores llegan justo al borde a cualquier ancho', () => {
  for (let columnas = 72; columnas <= 240; columnas += 1) {
    const { medidas, cabecera } = tarjeta(estado({ columnas }));
    assert.equal(medidas.reduce((n, m) => n + m.celdas, 0) + SEPARACION * 2, columnas - 4);
    for (const m of medidas) {
      assert.equal(texto(m.barra).length, m.celdas);
      assert.ok(m.nota.text.length <= m.celdas, `${columnas}: ${m.nota.text}`);
    }
    assert.ok(texto(cabecera.izquierda).length + texto(cabecera.derecha).length <= columnas - 4);
  }
});

test('avisa de cuándo se acaba un límite si se sigue al mismo ritmo', () => {
  // Lleva 2 h 30 min y el 60 %: el 40 % que queda dura 1 h 40 min, antes del reinicio de las 15:30.
  const usage = { context: { window: 200000, percent: 10 }, rateLimits: [cinco(60), semana(31)] };
  assert.deepEqual(tarjeta(estado({ usage })).medidas[1].nota, { text: 'a este ritmo se acaba 14:40', color: 'warning' });
  assert.equal(tarjeta(estado({ usage, columnas: 80 })).medidas[1].nota.text, 'se acaba ~14:40');
});

test('no calcula el ritmo con datos que no lo permiten', () => {
  assert.equal(agotamiento(cinco(50), ahora), null, 'llega justo al reinicio');
  assert.equal(agotamiento(cinco(60, 4.8), ahora), null, 'la ventana acaba de empezar');
  assert.equal(agotamiento(cinco(5, 4), ahora), null, 'casi no se ha gastado');
  assert.equal(agotamiento(cinco(60, -1), ahora), null, 'el reinicio ya pasó');
  assert.equal(agotamiento({ kind: 'five_hour', percentUsed: 60 }, ahora), null, 'no se sabe el reinicio');
  assert.equal(agotamiento({ ...cinco(60), kind: 'spend_limit' }, ahora), null, 'otro tipo de límite');
});

test('un límite agotado lo dice, con su hora si se sabe, y el borde toma el color de lo peor', () => {
  const con = (...rateLimits) => tarjeta(estado({ usage: { context: { window: 200000, percent: 65 }, rateLimits } }));
  assert.deepEqual(con(cinco(100)).medidas[1].nota, { text: 'agotado · vuelve 15:30', color: 'error' });
  assert.equal(con({ kind: 'five_hour', percentUsed: 100 }).medidas[1].nota.text, 'agotado');
  assert.equal(con(cinco(100)).borde, 'error');
  assert.equal(con(cinco(18)).borde, 'warning');
});

test('sin sitio o sin cifras se queda la línea de siempre', () => {
  assert.equal(tarjeta(estado({ columnas: 60 })), null);
  assert.equal(tarjeta(estado({ columnas: undefined })), null);
  assert.equal(tarjeta(estado({ filas: 8 })), null);
  assert.equal(tarjeta(estado({ usage: null })), null);
  assert.equal(tarjeta(estado({ usage: { context: { window: 200000 }, rateLimits: [] } })), null);
  assert.equal(tarjeta(estado({ filas: 9 })).conNotas, false);
  assert.equal(tarjeta(estado({ filas: 10 })).conNotas, true);
});

test('sin suscripción queda el contexto solo, sin estirarse', () => {
  const t = tarjeta(estado({ usage: { context: { window: 200000, tokens: 20000, percent: 10 }, rateLimits: [] } }));
  assert.equal(t.medidas.length, 1);
  assert.equal(t.medidas[0].celdas, 48);
});

test('la propuesta de subir va en la cabecera y, si no cabe todo, se va antes la caché', () => {
  const recommendation = { model: 'claude-opus-5-6', effort: 'max', reason: 'x' };
  assert.match(texto(tarjeta(estado({ recommendation })).cabecera.izquierda), /→ Opus 5\.6 · max/u);
  const usage = { context: { window: 200000, percent: 10 }, rateLimits: [] };
  const estrecha = tarjeta(estado({ recommendation, usage, columnas: 50 })).cabecera;
  assert.match(texto(estrecha.izquierda), /→/u);
  assert.deepEqual(estrecha.derecha, []);
});
