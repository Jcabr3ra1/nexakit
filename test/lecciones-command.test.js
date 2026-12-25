import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apuntarCorreccion, aprenderFallos } from '../dist/fabrica/aprendizaje.js';
import { runLeccionesCommand } from '../src/lecciones-command.js';

const AHORA = 1700000000000;
const DIA = 24 * 60 * 60 * 1000;

async function ejecutar(argv, contenido) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'lecciones-'));
  if (contenido !== undefined) {
    await fs.mkdir(path.join(home, '.nexakit'));
    await fs.writeFile(path.join(home, '.nexakit', 'lecciones.jsonl'), contenido);
  }
  let salida = '';
  let error = '';
  const code = await runLeccionesCommand(
    argv,
    { out: (m) => { salida += m; }, err: (m) => { error += m; } },
    { homeDirectory: home, now: AHORA },
  );
  return { code, salida, error };
}

const ev = (fecha, tipo, texto) => JSON.stringify(texto === undefined ? { fecha, tipo } : { fecha, tipo, texto });
const unir = (...l) => `${l.join('\n')}\n`;

test('sin registro explica que aún no hay datos y que lo escribe nexakit-lecciones', async () => {
  const { code, salida } = await ejecutar([]);
  assert.equal(code, 0);
  assert.match(salida, /Aún no hay lecciones registradas/u);
  assert.match(salida, /nexakit-lecciones/u);
});

test('cuenta eventos mezclados, respeta la ventana de 7 días e ignora líneas inválidas', async () => {
  const { code, salida } = await ejecutar([], unir(
    ev(AHORA - 10 * DIA, 'correccion', 'vieja'),
    ev(AHORA - 10 * DIA, 'freno'),
    'no es json',
    JSON.stringify({ fecha: 'x', tipo: 'freno' }),
    ev(AHORA - DIA, 'correccion', 'reciente'),
    ev(AHORA - DIA, 'guardada'),
    ev(AHORA - DIA, 'freno'),
    ev(AHORA - DIA, 'repeticion'),
    ev(AHORA - DIA, 'avisada'),
  ));
  assert.equal(code, 0);
  assert.match(salida, /Últimos 7 días: 1 correcciones, 1 lecciones guardadas, 1 errores frenados, 1 errores repetidos/u);
  assert.match(salida, /Total: 2 correcciones, 1 lecciones guardadas, 2 errores frenados, 1 errores repetidos/u);
});

test('pendientes son las correcciones posteriores a la última guardada; sin guardada, todas', async () => {
  const a = await ejecutar(['--json'], unir(
    ev(AHORA - 5 * DIA, 'correccion', 'antes'),
    ev(AHORA - 4 * DIA, 'guardada'),
    ev(AHORA - 3 * DIA, 'correccion', 'uno'),
    ev(AHORA - 2 * DIA, 'correccion', 'dos'),
  ));
  assert.deepEqual(JSON.parse(a.salida).pendientes, ['dos', 'uno']);
  const b = await ejecutar(['--json'], unir(ev(AHORA - 3, 'correccion', 'x'), ev(AHORA - 2, 'correccion', 'y')));
  assert.deepEqual(JSON.parse(b.salida).pendientes, ['x', 'y'].reverse());
});

test('el texto lista hasta 5 pendientes y el JSON todos', async () => {
  const filas = Array.from({ length: 7 }, (_, i) => ev(AHORA - (10 - i), 'correccion', `c${i}`));
  const t = await ejecutar([], unir(...filas));
  assert.match(t.salida, /Pendientes: 7/u);
  assert.equal(t.salida.split('\n').filter((l) => l.startsWith('  - ')).length, 5);
  assert.match(t.salida, /- c6/u);
  assert.doesNotMatch(t.salida, /- c1\n/u);
  const j = await ejecutar(['--json'], unir(...filas));
  const r = JSON.parse(j.salida);
  assert.equal(r.pendientes.length, 7);
  assert.equal(r.total.correcciones, 7);
  assert.ok(r.ultimos7Dias);
});

test('un argumento desconocido muestra el uso y devuelve 2', async () => {
  const { code, error } = await ejecutar(['--otro']);
  assert.equal(code, 2);
  assert.match(error, /Uso: nexakit lecciones \[--json \| --descartar\]/u);
});

test('las pendientes se cuentan por orden en el registro, no por hora: dos eventos del mismo milisegundo', async () => {
  // Una guardada seguida de una corrección en el mismo milisegundo deja la corrección pendiente; al revés, resuelta.
  const despues = await ejecutar(['--json'], unir(ev(AHORA, 'guardada'), ev(AHORA, 'correccion', 'posterior')));
  assert.deepEqual(JSON.parse(despues.salida).pendientes, ['posterior']);
  const antes = await ejecutar(['--json'], unir(ev(AHORA, 'correccion', 'anterior'), ev(AHORA, 'guardada')));
  assert.deepEqual(JSON.parse(antes.salida).pendientes, []);
});

test('cada guardada resuelve una corrección y --descartar deja el registro sin pendientes', async () => {
  const contenido = unir(ev(AHORA - 3, 'correccion', 'a'), ev(AHORA - 2, 'correccion', 'b'), ev(AHORA - 1, 'guardada'));
  const antes = await ejecutar(['--json'], contenido);
  assert.deepEqual(JSON.parse(antes.salida).pendientes, ['a']);

  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'lecciones-'));
  await fs.mkdir(path.join(home, '.nexakit'));
  const registro = path.join(home, '.nexakit', 'lecciones.jsonl');
  await fs.writeFile(registro, contenido);
  let salida = '';
  const io = { out: (m) => { salida += m; }, err: () => {} };
  assert.equal(await runLeccionesCommand(['--descartar'], io, { homeDirectory: home, now: AHORA }), 0);
  assert.match(salida, /1 corrección descartada/u);
  const lineas = (await fs.readFile(registro, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lineas.at(-1), { fecha: AHORA, tipo: 'descartada' });
  assert.equal(lineas.length, 4, 'conserva el historial');
  salida = '';
  assert.equal(await runLeccionesCommand(['--json'], io, { homeDirectory: home, now: AHORA }), 0);
  assert.deepEqual(JSON.parse(salida).pendientes, []);
  salida = '';
  assert.equal(await runLeccionesCommand(['--descartar'], io, { homeDirectory: home, now: AHORA }), 0);
  assert.match(salida, /No hay correcciones pendientes/u);
  assert.equal((await fs.readFile(registro, 'utf8')).trim().split('\n').length, 4, 'sin pendientes no escribe');
});

test('no cuenta como correcciones los informes de subagentes ni lo pegado que se apuntó antes de la 0.15.7', async () => {
  const { salida } = await ejecutar([], unir(
    ev(AHORA - DIA, 'correccion', 'te dije que en español'),
    ev(AHORA - DIA, 'correccion', '<agent-message from="a7e0"> [Subagent hand-back] The text below'),
    ev(AHORA - DIA, 'correccion', '<pasted_content id="4296"> INFORME'),
  ));
  assert.match(salida, /Total: 1 correcciones/u);
  assert.doesNotMatch(salida, /Subagent|INFORME/u);
});

test('enseña y quita lo que nexakit aprende solo: lecciones activas, retiradas por no ayudar y correcciones', async () => {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'lecciones-solas-')));
  const raiz = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'lecciones-repo-')));
  const orden = async (...argv) => {
    let salida = '';
    const code = await runLeccionesCommand(argv, { out: (m) => { salida += m; }, err: (m) => { salida += m; } }, { homeDirectory: home, now: AHORA + 10, environment: {} });
    return { code, salida };
  };
  const trabajos = (desde, n, familias) => Array.from({ length: n }, (_, i) => ({ id: `fab-${desde + i}`, base: String(desde + i).padStart(40, '0'), familias }));
  const { nuevas } = await aprenderFallos(home, raiz, trabajos(1, 3, { errores: [], bordes: [] }), AHORA);
  await aprenderFallos(home, raiz, trabajos(10, 5, { errores: [] }), AHORA + 1);
  const correccion = await apuntarCorreccion(home, raiz, { encargo: 'uno-aaaaaa', tipo: 'pruebas', resultado: 'corregido', nota: 'Faltaba el caso vacío', archivos: [] }, AHORA);
  const { salida } = await orden();
  const de = (familia) => nuevas.find((l) => l.claveError === `fallo:${familia}`);
  assert.match(salida, new RegExp(`Vigentes: 1 .*\\n  - ${de('bordes').id} · .*activada sola; el fallo salió en 3 de 3 trabajos antes y en 0 de 5 después`, 'u'));
  assert.match(salida, new RegExp(`Retiradas solas porque no ayudaban: 1\\n  - ${de('errores').id}`, 'u'));
  assert.match(salida, new RegExp(`${correccion.id} · Faltaba el caso vacío \\[`, 'u'));
  const quitada = await orden('retirar', correccion.id);
  assert.deepEqual([quitada.code, quitada.salida], [0, `Corrección ${correccion.id} quitada: Faltaba el caso vacío\n`]);
  assert.equal((await orden('retirar', de('bordes').id)).code, 0);
  const json = JSON.parse((await orden('--json')).salida);
  assert.deepEqual([json.vigentes.length, json.correcciones.length, json.retiradasPorMedida.length], [0, 0, 1]);
});
