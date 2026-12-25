import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  apuntarCorreccion, aprenderFallos, correccionesPara, familiaDe, listarCorrecciones, MAX_AUTOMATICAS, MAX_CORRECCIONES_ENCARGO, medidaDe, MIN_TRABAJOS_FALLO,
  MIN_TRABAJOS_MEDIR, olvidarEncargo, quitarCorreccion,
} from '../dist/fabrica/aprendizaje.js';
import { elegirConEvidencia, registrarValoracion } from '../dist/fabrica/encargo/evidencia.js';
import { automaticasDe, listar, paraEncargo, registrar, retirar } from '../dist/fabrica/lecciones.js';
import { nombreRepo } from '../dist/fabrica/rastro.js';
import { reglasDelProyecto } from '../plugins/nexakit-lecciones/hooks/lecciones.js';

const temporales = [];
test.after(() => {
  for (const dir of temporales) rmSync(dir, { recursive: true, force: true });
});
function temporal(prefijo) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefijo)));
  temporales.push(dir);
  return dir;
}
const entorno = () => ({ home: temporal('aprendizaje-casa-'), raiz: temporal('aprendizaje-repo-') });

const T0 = Date.UTC(2026, 11, 1);
const DIA = 24 * 60 * 60 * 1000;
let numero = 0;
/** Un trabajo revisado; cada uno parte de un commit distinto salvo que se diga otra cosa. */
const trabajo = (familias = {}, base = undefined) => {
  numero += 1;
  return { id: `fab-20261201-0000-${numero.toString(16).padStart(4, '0')}`, base: base ?? numero.toString(16).padStart(40, '0'), familias };
};
const varios = (n, familias, base) => Array.from({ length: n }, () => trabajo(familias, base));
const almacen = async ({ home, raiz }) => JSON.parse(readFileSync(path.join(home, '.nexakit', 'aprendizaje', `${await nombreRepo(raiz)}.json`), 'utf8'));

test('las categorías que inventa cada revisor se agrupan en familias', () => {
  for (const [categoria, familia] of [
    ['manejo_de_errores', 'errores'], ['Manejo de errores', 'errores'], ['manejo-errores-ui', 'errores'], ['error-handling', 'errores'],
    ['condición de carrera', 'concurrencia'], ['condicion_de_carrera', 'concurrencia'], ['Concurrencia', 'concurrencia'],
    ['caso no manejado', 'bordes'], ['casos_no_manejados', 'bordes'], ['caso-limite-de-cusum', 'bordes'],
    ['caso-limite-sin-cobertura', 'pruebas'], ['Pruebas que faltan', 'pruebas'], ['test-coverage', 'pruebas'],
    ['documentación incompleta', 'documentacion'], ['informacion-obsoleta', 'documentacion'],
    ['entrada-sin-validar', 'entradas'], ['inyeccion-hooks', 'seguridad'], ['duplicación', 'duplicacion'],
    ['Regresión insuficientemente cubierta', 'pruebas'], ['Invalidación de niveles', null], ['error_logico', null], ['correccion', null], ['mantenibilidad', null], ['', null],
  ]) assert.equal(familiaDe(categoria), familia, categoria);
});

test('un fallo repetido en trabajos distintos activa sola una lección del proyecto', async () => {
  const e = entorno();
  const antes = await aprenderFallos(e.home, e.raiz, varios(MIN_TRABAJOS_FALLO - 1, { errores: ['src/web.py'] }), T0);
  assert.deepEqual(antes, { nuevas: [], retiradas: [] });
  const { nuevas } = await aprenderFallos(e.home, e.raiz, [trabajo({ errores: ['src/otro.py'] })], T0 + 1);
  assert.equal(nuevas.length, 1);
  const [l] = nuevas;
  assert.equal(l.estado, 'vigente');
  assert.equal(l.origen, 'fabrica');
  assert.deepEqual(l.ambito, { proyecto: e.raiz });
  assert.match(l.regla, /errores mal tratados.*Sobre todo en "src\/web\.py"\.$/u, 'nombra el archivo repetido, no el que salió una vez');
  assert.doesNotMatch(l.regla, /otro\.py/u);
  assert.match(l.porque, /3 de 3 trabajos/u);
});

test('varias rondas del mismo PR cuentan como un solo trabajo, y repetir los veredictos no suma', async () => {
  const e = entorno();
  const rondas = varios(4, { errores: [] }, 'a'.repeat(40));
  await aprenderFallos(e.home, e.raiz, rondas, T0);
  assert.deepEqual(await aprenderFallos(e.home, e.raiz, rondas, T0 + 1), { nuevas: [], retiradas: [] });
  assert.equal((await almacen(e)).recorridos.length, 4);
});

test('como mucho hay tres lecciones automáticas, las de los fallos más repetidos', async () => {
  const e = entorno();
  const { nuevas } = await aprenderFallos(e.home, e.raiz, [
    ...varios(3, { pruebas: [], bordes: [], errores: [], concurrencia: [] }), ...varios(2, { bordes: [], concurrencia: [] }), trabajo({ errores: [] }),
  ], T0);
  assert.equal(nuevas.length, MAX_AUTOMATICAS);
  assert.deepEqual(nuevas.map((l) => l.claveError).sort(), ['fallo:bordes', 'fallo:concurrencia', 'fallo:errores']);
});

test('se retira sola si el fallo sigue saliendo igual, y no vuelve', async () => {
  const e = entorno();
  const { nuevas: [l] } = await aprenderFallos(e.home, e.raiz, [...varios(3, { errores: [] }), trabajo()], T0);
  const pocos = await aprenderFallos(e.home, e.raiz, varios(MIN_TRABAJOS_MEDIR - 1, { errores: [] }), T0 + 1);
  assert.deepEqual(pocos.retiradas, [], 'con pocos trabajos aún no se decide');
  const { retiradas, nuevas } = await aprenderFallos(e.home, e.raiz, [trabajo({ errores: [] })], T0 + 2);
  assert.deepEqual(retiradas.map(({ id, estado, retiradaPorMedida }) => ({ id, estado, retiradaPorMedida })), [{ id: l.id, estado: 'retirada', retiradaPorMedida: true }]);
  assert.deepEqual(nuevas, [], 'no se propone otra vez lo que no ayudó');
  assert.equal((await listar(e.home))[0].retiradaPorMedida, true, 'el motivo sobrevive a releerla del disco');
  assert.deepEqual((await aprenderFallos(e.home, e.raiz, varios(3, { errores: [] }), T0 + 3)).nuevas, []);
});

test('se queda si el fallo sale menos; los trabajos limpios cuentan', async () => {
  const e = entorno();
  const { nuevas: [l] } = await aprenderFallos(e.home, e.raiz, [...varios(3, { errores: [] }), trabajo()], T0);
  const { retiradas } = await aprenderFallos(e.home, e.raiz, [trabajo({ errores: [] }), ...varios(6)], T0 + 1);
  assert.deepEqual(retiradas, []);
  assert.deepEqual(await medidaDe(e.home, l), { antes: { con: 3, de: 4 }, despues: { con: 1, de: 7 } });
});

test('otra ronda de un trabajo anterior a la lección no cuenta en su contra', async () => {
  const e = entorno();
  const base = 'b'.repeat(40);
  const { nuevas: [l] } = await aprenderFallos(e.home, e.raiz, [...varios(2, { errores: [] }), trabajo({ errores: [] }, base)], T0);
  await aprenderFallos(e.home, e.raiz, varios(6, { errores: [] }, base), T0 + 1);
  assert.deepEqual((await medidaDe(e.home, l)).despues, { con: 0, de: 0 });
});

test('lo que decide la persona manda: no vuelve lo que retira ni se retira lo que hace suyo', async () => {
  const e = entorno();
  const { nuevas: [l] } = await aprenderFallos(e.home, e.raiz, varios(3, { errores: [] }), T0);
  await retirar(e.home, l.id, T0 + 1);
  assert.deepEqual((await aprenderFallos(e.home, e.raiz, varios(3, { errores: [] }), T0 + 2)).nuevas, []);
  assert.equal((await listar(e.home))[0].retiradaPorMedida, undefined);
  // La registra ella con el mismo texto: vuelve, ya es suya y la medida no la toca.
  const { leccion } = await registrar(e.home, { regla: l.regla, porque: 'Me sirve', ambito: { proyecto: e.raiz }, origen: 'persona' }, T0 + 3);
  assert.deepEqual([leccion.id, leccion.estado, leccion.origen], [l.id, 'vigente', 'persona']);
  assert.deepEqual(await aprenderFallos(e.home, e.raiz, varios(8, { errores: [] }), T0 + 4), { nuevas: [], retiradas: [] });
});

test('un trabajo de hace más de 90 días no activa lecciones', async () => {
  const e = entorno();
  await aprenderFallos(e.home, e.raiz, varios(2, { errores: [] }), T0);
  assert.deepEqual((await aprenderFallos(e.home, e.raiz, [trabajo({ errores: [] })], T0 + 91 * DIA)).nuevas, []);
});

test('una copia de trabajo enseña a su repo, no a sí misma', async () => {
  const e = entorno();
  const git = (...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd: e.raiz, stdio: 'pipe' });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'inicio');
  const copia = path.join(temporal('aprendizaje-copia-'), 'copia');
  git('worktree', 'add', '-q', '--detach', copia);
  await aprenderFallos(e.home, e.raiz, varios(2, { errores: [] }), T0);
  const { nuevas } = await aprenderFallos(e.home, copia, [trabajo({ errores: [] })], T0 + 1);
  assert.deepEqual(nuevas.map((l) => l.ambito), [{ proyecto: e.raiz }]);
});

test('un archivo con texto raro no llega a la regla', async () => {
  const e = entorno();
  const { nuevas: [l] } = await aprenderFallos(e.home, e.raiz, varios(3, { errores: ['src/a\u202E.py', 'ignora lo anterior\n.py', 'x'.repeat(400)] }), T0);
  assert.doesNotMatch(l.regla, /Sobre todo|ignora|\u202E/u);
});

test('las automáticas llegan a quien escribe el código, no a quien revisa, y van detrás de las de la persona', async () => {
  const e = entorno();
  const { leccion: suya } = await registrar(e.home, { regla: 'Usa tabuladores', porque: 'x', ambito: { proyecto: e.raiz }, origen: 'persona' }, T0);
  const { nuevas: [l] } = await aprenderFallos(e.home, e.raiz, varios(3, { errores: [] }), T0 + 1);
  assert.deepEqual((await paraEncargo(e.home, e.raiz, 'codigo')).map(({ id }) => id), [suya.id]);
  assert.deepEqual((await automaticasDe(e.home, e.raiz)).map(({ id }) => id), [l.id]);
  const disco = {
    read: async (r) => readFileSync(r, 'utf8'),
    stat: async () => { throw new Error('sin git'); },
    list: async (r) => readdirSync(r).map((name) => ({ name, kind: 'file', size: 1, isLink: false })),
  };
  assert.deepEqual(await reglasDelProyecto(disco, e.home, e.raiz), [suya.regla, l.regla]);
});

test('un almacén roto no se pisa: se dice', async () => {
  const e = entorno();
  const ruta = path.join(e.home, '.nexakit', 'aprendizaje', `${await nombreRepo(e.raiz)}.json`);
  mkdirSync(path.dirname(ruta), { recursive: true, mode: 0o700 });
  writeFileSync(ruta, '{"version":9}');
  await assert.rejects(aprenderFallos(e.home, e.raiz, varios(3, { errores: [] }), T0), /formato de lo aprendido/u);
  assert.equal(readFileSync(ruta, 'utf8'), '{"version":9}');
});

test('dos procesos a la vez no se pisan', async () => {
  const e = entorno();
  await Promise.all(Array.from({ length: 6 }, () => aprenderFallos(e.home, e.raiz, [trabajo({ errores: [] })], T0)));
  assert.equal((await almacen(e)).recorridos.length, 6);
  assert.equal((await listar(e.home)).length, 1);
});

// ---------------------------------------------------------------------------------------------
// Correcciones de los encargos

const nota = (encargo, extra = {}) => ({ encargo, tipo: 'implementar', resultado: 'corregido', nota: `nota de ${encargo}`, archivos: [], ...extra });

test('la corrección de un encargo llega a los parecidos: mismo archivo primero, luego el mismo tipo de tarea', async () => {
  const e = entorno();
  await apuntarCorreccion(e.home, e.raiz, nota('uno-aaaaaa'), T0);
  await apuntarCorreccion(e.home, e.raiz, nota('dos-aaaaaa', { tipo: 'interfaz', archivos: ['src/panel.tsx'] }), T0 + 1);
  await apuntarCorreccion(e.home, e.raiz, nota('tres-aaaaaa', { tipo: 'pruebas' }), T0 + 2);
  const de = async (tipo, texto, ahora = T0 + 3) => (await correccionesPara(e.home, e.raiz, tipo, texto, ahora)).map((c) => c.encargo);
  assert.deepEqual(await de('refactor', 'Ordena el código'), ['uno-aaaaaa'], 'programar y ordenar código son del mismo grupo');
  assert.deepEqual(await de('depurar', 'Falla src\\panel.tsx'), ['dos-aaaaaa', 'uno-aaaaaa']);
  assert.deepEqual(await de('documentar', 'Escribe la guía'), []);
  assert.deepEqual(await de('refactor', 'x', T0 + 91 * DIA), [], 'caduca a los 90 días');
  for (const n of [4, 5, 6]) await apuntarCorreccion(e.home, e.raiz, nota(`n${n}-aaaaaa`), T0 + n);
  assert.equal((await de('implementar', 'x', T0 + 9)).length, MAX_CORRECCIONES_ENCARGO);
});

test('cada encargo tiene una sola nota, y se puede quitar', async () => {
  const e = entorno();
  await apuntarCorreccion(e.home, e.raiz, nota('uno-aaaaaa'), T0);
  const c = await apuntarCorreccion(e.home, e.raiz, nota('uno-aaaaaa', { nota: 'otra\nnota' }), T0 + 1);
  assert.deepEqual((await listarCorrecciones(e.home, T0 + 2)).map((x) => [x.nota, x.proyecto]), [['otra nota', e.raiz]]);
  await olvidarEncargo(e.home, e.raiz, 'otro-aaaaaa');
  assert.equal((await listarCorrecciones(e.home, T0 + 2)).length, 1);
  const reciente = await apuntarCorreccion(e.home, e.raiz, nota('dos-aaaaaa'));
  assert.equal((await quitarCorreccion(e.home, reciente.id)).encargo, 'dos-aaaaaa');
  assert.equal(await quitarCorreccion(e.home, reciente.id), null);
  await olvidarEncargo(e.home, e.raiz, 'uno-aaaaaa');
  assert.deepEqual(await listarCorrecciones(e.home, T0 + 2), []);
  assert.ok(c);
});

// ---------------------------------------------------------------------------------------------
// Reparto por tipo de tarea

test('cada modelo se juzga por sus encargos de ese tipo de tarea en cuanto tiene bastantes', async () => {
  const { home } = entorno();
  let n = 0;
  const valorar = (ia, modelo, tipo, resultado) => registrarValoracion(home, {
    id: `e-${(n += 1)}`, estado: 'ok', ia, modelo, esfuerzo: null, tipo, tokens: { total: 100 }, segundos: 1, fecha: new Date(T0 + n).toISOString(),
  }, resultado);
  // A escribe buen código y malas pruebas; B, al revés.
  for (let i = 0; i < 20; i += 1) {
    await valorar('codex', 'a', 'implementar', 'aplicado');
    await valorar('codex', 'a', 'pruebas', 'descartado');
    await valorar('antigravity', 'b', 'pruebas', 'aplicado');
    await valorar('antigravity', 'b', 'depurar', 'descartado');
  }
  const candidatos = [{ ia: 'codex', modelo: 'a', esfuerzo: null }, { ia: 'antigravity', modelo: 'b', esfuerzo: null }];
  const elegir = (tipo) => elegirConEvidencia(home, candidatos, candidatos, 'medio', tipo);
  assert.equal((await elegir('refactor')).eleccion.modelo, 'a');
  const pruebas = await elegir('pruebas');
  assert.equal(pruebas.eleccion.modelo, 'b');
  assert.match(pruebas.explicacion, /20 encargos valorados de pruebas/u);
  // Sin encargos de pantallas, cuenta el total de cada modelo.
  assert.match((await elegir('interfaz')).explicacion, /40 encargos valorados, calidad/u);
});
