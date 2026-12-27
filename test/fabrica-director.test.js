import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gitConfigGlobalVacio } from '../test-support/git-aislado.js';
import { listarCorrecciones } from '../dist/fabrica/aprendizaje.js';
import { ejecutarCliDirector } from '../dist/fabrica/director/cli.js';
import { correr } from '../dist/fabrica/director/director.js';
import { comprobar } from '../dist/fabrica/director/comprobar.js';
import { EsquemaPlan, interrumpida, leer, mutar, rutaLatido } from '../dist/fabrica/director/estado.js';
import { nombreRepo, renombrar } from '../dist/fabrica/rastro.js';

process.env.GIT_CONFIG_GLOBAL = gitConfigGlobalVacio;
process.env.GIT_CONFIG_NOSYSTEM = '1';

const temporales = [];
test.after(() => {
  for (const dir of temporales) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const git = (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const escribir = (dir, archivo, texto) => writeFileSync(path.join(dir, archivo), texto);

const CATALOGO = {
  codex: [{ modelo: 'gpt-6.2-sol', esfuerzos: ['medium', 'high', 'xhigh'] }],
  antigravity: [{ modelo: 'gemini-4-neon-high', esfuerzos: ['high'] }],
};
const RECOMENDADO = { codex: { modelo: 'gpt-6.2-sol', esfuerzo: 'high' }, antigravity: { modelo: 'gemini-4-neon-high', esfuerzo: 'high' } };

/** `ias` son funciones (encargo, número de llamada) => cambios de la respuesta; escriben en `encargo.raiz`. */
function entorno(ias, { archivos = {} } = {}) {
  const raiz = mkdtempSync(path.join(tmpdir(), 'dir-repo-'));
  const home = mkdtempSync(path.join(tmpdir(), 'dir-home-'));
  temporales.push(raiz, home);
  git(raiz, 'init', '-q', '-b', 'main');
  git(raiz, 'config', 'user.name', 'Prueba');
  git(raiz, 'config', 'user.email', 'prueba@example.com');
  escribir(raiz, 'a.txt', 'uno\ndos\ntres\n');
  // La comprobación: falla si existe el archivo «roto».
  escribir(raiz, 'comprueba.cjs', "const fs=require('fs');fs.writeFileSync('basura.tmp','x');if(fs.existsSync('roto')){console.log('HAY UN ROTO');process.exit(1)}");
  for (const [nombre, texto] of Object.entries(archivos)) escribir(raiz, nombre, texto);
  git(raiz, 'add', '-A');
  git(raiz, 'commit', '-q', '-m', 'base');
  const conectores = {};
  const encargos = [];
  for (const [ia, hacer] of Object.entries(ias)) {
    let n = 0;
    conectores[ia] = async () => ({
      ia,
      catalogo: async () => CATALOGO[ia],
      cerrar: async () => {},
      ejecutar: async (encargo, señal) => {
        encargos.push({ ia, instrucciones: encargo.instrucciones, esfuerzo: encargo.esfuerzo });
        n += 1;
        const cambios = (await hacer(encargo, n, señal)) ?? {};
        return { estado: 'ok', informe: { hallazgos: [], resumen: 'Hecho.' }, crudo: '', modeloInformado: 'x', tokens: { entrada: 100, salida: 50, total: 150 }, denegaciones: [], ...cambios };
      },
    });
  }
  const procesos = [];
  const director = { reintentoMs: 30, vigilanciaMs: 30, encargo: { conectores, recomendar: async (ia) => RECOMENDADO[ia], graciaMs: 200 } };
  director.lanzar = (id, pieza) => {
    procesos.push(correr({ home, entorno: {}, ...director }, id, pieza));
    return null;
  };
  const e = { raiz, home, encargos, procesos, director };
  e.cli = async (...argv) => {
    let salida = '';
    let err = '';
    const codigo = await ejecutarCliDirector(argv, { out: (t) => { salida += t; }, err: (t) => { err += t; } }, { homeDirectory: home, environment: {}, cwd: raiz, sondeoMs: 20, director });
    return { codigo, salida, err };
  };
  e.empezar = async (piezas, extra = {}) => {
    const plan = path.join(home, 'plan.json');
    writeFileSync(plan, JSON.stringify({ tarea: 'Tarea de prueba', comprobaciones: ['node comprueba.cjs'], piezas, ...extra }));
    const r = await e.cli('empezar', '--plan', plan);
    assert.equal(r.codigo, 0, r.err);
    e.id = /dir-\d{8}-\d{4}-[0-9a-f]{4}/u.exec(r.salida)[0];
    return r;
  };
  e.estado = () => leer(home, e.id);
  e.pieza = (id) => e.estado().piezas.find((p) => p.id === id);
  e.orden = (orden, ...resto) => e.cli(orden, '--id', e.id, ...resto);
  return e;
}
const pieza = (id, extra = {}) => ({ id, titulo: `pieza ${id}`, tipo: 'implementar', texto: `Haz ${id}.`, ...extra });

test('recorre la tarea entera: reparte, integra, encadena dependencias y deja una rama con su resumen', async () => {
  const e = entorno({
    codex: ({ raiz }) => escribir(raiz, /Haz una\./u.test(e.encargos.at(-1).instrucciones) ? 'una.txt' : 'dos.txt', 'x\n'),
  });
  // Se quita la IA que no se usa: así las dos piezas van a Codex, una detrás de otra.
  await e.empezar([pieza('una'), pieza('dos', { depende: ['una'], tipo: 'pruebas' })]);
  assert.equal(e.pieza('dos').estado, 'esperando');
  const espera = await e.orden('esperar');
  assert.equal(espera.codigo, 0);
  assert.match(espera.salida, /Pieza una \(pieza una\): lista para revisar/u);
  assert.match(espera.salida, /director aceptar --id dir-\S+ --pieza una/u);

  const una = await e.orden('aceptar', '--pieza', 'una');
  assert.equal(una.codigo, 0, una.err);
  await e.orden('esperar');
  assert.equal(e.pieza('dos').estado, 'por-revisar', 'aceptar la primera pone en marcha la segunda');
  const dos = await e.orden('aceptar', '--pieza', 'dos');
  assert.match(dos.salida, /Revisión entre IA/u);

  // Hasta aquí el repo de la persona está intacto.
  assert.equal(git(e.raiz, 'branch', '--list'), '* main');
  const fin = await e.orden('terminar');
  assert.equal(fin.codigo, 0, fin.err);
  const { rama, copia } = e.estado();
  assert.equal(git(e.raiz, 'log', '--format=%an %s', `main..${rama}`), 'Prueba test: pieza dos\nPrueba feat: pieza una');
  assert.equal(git(e.raiz, 'ls-tree', '--name-only', rama), 'a.txt\ncomprueba.cjs\ndos.txt\nuna.txt', 'lo que generan las comprobaciones no entra');
  assert.equal(git(e.raiz, 'branch', '--show-current'), 'main');
  assert.equal(git(e.raiz, 'status', '--porcelain'), '');
  assert.equal(existsSync(copia), false);
  assert.match(fin.salida, /pieza una \| Codex \| 1 \| integrada/u);
  assert.match(fin.salida, /Revisión entre IA: no se pasó/u);
  assert.match(fin.salida, /2 encargos, 300 tokens/u);
  assert.equal(readFileSync(path.join(e.home, '.nexakit', 'director', e.id, 'resumen.md'), 'utf8').startsWith('# Tarea de prueba'), true);
  await Promise.all(e.procesos);
});

test('la persona puede seguir escribiendo y haciendo commits en su repo sin anular nada', async () => {
  let e;
  e = entorno({
    codex: ({ raiz }) => {
      escribir(e.raiz, 'a.txt', 'cambiado por la persona\n');
      git(e.raiz, 'commit', '-qam', 'trabajo de la persona');
      escribir(e.raiz, 'suelto.txt', 'x');
      escribir(raiz, 'nuevo.txt', 'x\n');
    },
  });
  await e.empezar([pieza('una')]);
  await e.orden('esperar');
  assert.equal(e.pieza('una').estado, 'por-revisar', e.pieza('una').motivo);
  await e.orden('aceptar', '--pieza', 'una');
  const fin = await e.orden('terminar');
  assert.match(fin.salida, /`main` avanzó 1 commits/u);
  assert.equal(readFileSync(path.join(e.raiz, 'suelto.txt'), 'utf8'), 'x');
});

test('dos piezas a la vez van a IA distintas, y aceptar una no estorba a la otra', async () => {
  let soltar;
  const puerta = new Promise((r) => { soltar = r; });
  const e = entorno({
    codex: ({ raiz }) => escribir(raiz, 'c.txt', 'x\n'),
    antigravity: async ({ raiz }) => { await puerta; escribir(raiz, 'g.txt', 'x\n'); },
  });
  await e.empezar([pieza('ce', { ia: 'codex' }), pieza('ge', { ia: 'antigravity' })]);
  await e.orden('esperar');
  assert.equal((await e.orden('aceptar', '--pieza', 'ce')).codigo, 0);
  soltar();
  await e.orden('esperar');
  assert.equal(e.pieza('ge').estado, 'por-revisar', e.pieza('ge').motivo);
  assert.equal((await e.orden('aceptar', '--pieza', 'ge')).codigo, 0);
});

test('con las IA ocupadas, la pieza espera su turno en vez de fallar', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, `f${Math.random()}.txt`, 'x\n') });
  await e.empezar([pieza('a1', { ia: 'codex' }), pieza('a2', { ia: 'codex' }), pieza('a3', { ia: 'codex' })]);
  await Promise.all(e.procesos);
  assert.deepEqual(e.estado().piezas.map((p) => p.estado), ['por-revisar', 'por-revisar', 'por-revisar']);
});

test('una pieza auto también espera si la única IA disponible está ocupada', async () => {
  // Antigravity no está instalada: antes, la segunda pieza pasaba a la sesión en vez de esperar a Codex.
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, `f${Math.random()}.txt`, 'x\n') });
  await e.empezar([pieza('a1'), pieza('a2'), pieza('a3')]);
  await Promise.all(e.procesos);
  assert.deepEqual(e.estado().piezas.map((p) => [p.estado, p.motivo, p.intentos.length]), Array(3).fill(['por-revisar', undefined, 1]));
});

test('si una IA falla a medias y la otra está ocupada, la pieza espera a la otra y no repite con la que falló', async () => {
  let soltar;
  const puerta = new Promise((r) => { soltar = r; });
  let fallos = 0;
  const e = entorno({
    codex: () => { fallos += 1; return { estado: 'fallida', informe: undefined, motivo: 'se cortó' }; },
    antigravity: async ({ raiz }, n) => { if (n === 1) await puerta; escribir(raiz, `g${n}.txt`, 'x\n'); },
  });
  await e.empezar([pieza('ge', { ia: 'antigravity' }), pieza('auto')]);
  // Se suelta cuando el encargo que falló ya dejó escrito que la otra estaba ocupada.
  const encargos = path.join(e.home, '.nexakit', 'encargos');
  const espera = () => existsSync(encargos) && readdirSync(encargos).some((id) => {
    const informe = path.join(encargos, id, 'informe.json');
    return existsSync(informe) && JSON.parse(readFileSync(informe, 'utf8')).ocupadas !== undefined;
  });
  while (!espera()) await new Promise((r) => { setTimeout(r, 20); });
  soltar();
  await Promise.all(e.procesos);
  const { estado, motivo, intentos } = e.pieza('auto');
  assert.deepEqual([estado, fallos], ['por-revisar', 1], motivo);
  // Como un relevo sin espera: un solo intento, para no gastar el tope de la pieza.
  assert.deepEqual(intentos.map((i) => [i.ia, i.relevos.map((r) => r.ia)]), [['antigravity', ['codex']]]);
});

test('si ninguna IA está disponible ni ocupada, la pieza no espera: pasa a la sesión', async () => {
  const e = entorno({});
  await e.empezar([pieza('una')]);
  await Promise.all(e.procesos);
  assert.equal(e.pieza('una').estado, 'para-ti');
  assert.match(e.pieza('una').motivo, /no está disponible/u);
});

test('si las comprobaciones fallan no hay commit: se corrige en la copia y cuenta como corregida', async () => {
  const e = entorno({ codex: ({ raiz }) => { escribir(raiz, 'bien.txt', 'x\n'); escribir(raiz, 'roto', 'x\n'); } });
  await e.empezar([pieza('una')]);
  await e.orden('esperar');
  const r = await e.orden('aceptar', '--pieza', 'una');
  assert.equal(r.codigo, 1);
  assert.match(r.salida, /HAY UN ROTO/u);
  const { copia, base } = e.estado();
  assert.equal(e.pieza('una').estado, 'con-fallos');
  assert.equal(git(copia, 'rev-parse', 'HEAD'), base);
  rmSync(path.join(copia, 'roto'));
  assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 0);
  assert.equal(git(copia, 'show', '--name-only', '--format=', 'HEAD'), 'bien.txt');
  assert.equal(e.pieza('una').intentos[0].valoracion, 'corregido');
  assert.equal(e.pieza('una').autor, 'codex + sesión');
});

test('aceptar con nota cuenta la pieza como corregida y recuerda qué faltaba', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'bien.txt', 'x\n') });
  await e.empezar([pieza('una')]);
  await Promise.all(e.procesos);
  assert.equal((await e.orden('aceptar', '--pieza', 'una', '--nota', 'faltaba el salto final')).codigo, 0);
  assert.equal(e.pieza('una').intentos[0].valoracion, 'corregido');
  assert.deepEqual((await listarCorrecciones(e.home)).map((c) => c.nota), ['faltaba el salto final']);
});

test('una nota vacía no cambia la valoración, y una larga se recuerda recortada', async () => {
  const e = entorno({ codex: ({ raiz }, n) => escribir(raiz, `f${n}.txt`, 'x\n') });
  await e.empezar([pieza('una')]);
  await Promise.all(e.procesos);
  assert.equal((await e.orden('repetir', '--pieza', 'una', '--nota', 'palabra '.repeat(60))).codigo, 0);
  const [c] = await listarCorrecciones(e.home);
  assert.ok(c.nota.length <= 300 && c.nota.endsWith('palabra'));
  await Promise.all(e.procesos);
  assert.equal((await e.orden('aceptar', '--pieza', 'una', '--nota', ' ')).codigo, 0);
  assert.equal(e.pieza('una').intentos[1].valoracion, 'aplicado');
});

test('repetir una pieza que no llegó a entregar nada no guarda la nota para otros encargos', async () => {
  const falla = () => ({ estado: 'fallida', motivo: 'no pude' });
  const e = entorno({ codex: falla, antigravity: falla });
  await e.empezar([pieza('una')]);
  await e.orden('esperar');
  assert.equal((await e.orden('repetir', '--pieza', 'una', '--nota', 'prueba otra vez')).codigo, 0);
  assert.deepEqual(e.pieza('una').notas, ['prueba otra vez']);
  assert.deepEqual(await listarCorrecciones(e.home), []);
  await Promise.all(e.procesos);
  assert.match(e.encargos.at(-1).instrucciones, /prueba otra vez/u);
});

test('la dificultad decide el esfuerzo, y devolver una pieza mal hecha la sube', async () => {
  const e = entorno({ codex: ({ raiz }, n) => (n === 3 ? { estado: 'fallida', motivo: 'no pude' } : escribir(raiz, `f${n}.txt`, 'x\n')) });
  await e.empezar([pieza('una', { dificultad: 'facil' })]);
  const esperar = await e.orden('esperar');
  assert.match(esperar.salida, /La hizo: codex gpt-6\.2-sol medium/u);
  const devuelta = await e.orden('repetir', '--pieza', 'una', '--nota', 'falta un caso');
  assert.match(devuelta.salida, /Ahora se trata como normal: el siguiente intento lleva más esfuerzo/u);
  await Promise.all(e.procesos);
  await e.orden('repetir', '--pieza', 'una', '--nota', 'sigue faltando');
  await Promise.all(e.procesos);
  assert.deepEqual(e.encargos.map((x) => x.esfuerzo), ['medium', 'high', 'xhigh']);
  assert.deepEqual(e.pieza('una').intentos.map((i) => i.esfuerzo), ['medium', 'high', 'xhigh']);
  assert.equal(e.pieza('una').dificultad, 'dificil');
});

test('un encargo que no entregó nada no hace más difícil la pieza', async () => {
  const e = entorno({ codex: () => ({ estado: 'fallida', motivo: 'no pude' }) });
  await e.empezar([pieza('una')]);
  await Promise.all(e.procesos);
  assert.doesNotMatch((await e.orden('repetir', '--pieza', 'una', '--nota', 'otra vez')).salida, /Ahora se trata/u);
  assert.equal(e.pieza('una').dificultad, 'normal');
  await Promise.all(e.procesos);
});

test('una pieza a medio integrar no deja aceptar otra, y repetirla limpia la copia y explica el motivo a la IA', async () => {
  const e = entorno({
    codex: ({ raiz }, n) => escribir(raiz, n === 1 ? 'roto' : 'arreglado.txt', 'x\n'),
    antigravity: ({ raiz }) => escribir(raiz, 'g.txt', 'x\n'),
  });
  await e.empezar([pieza('ce', { ia: 'codex' }), pieza('ge', { ia: 'antigravity' })]);
  await Promise.all(e.procesos);
  assert.equal((await e.orden('aceptar', '--pieza', 'ce')).codigo, 1);
  const otra = await e.orden('aceptar', '--pieza', 'ge');
  assert.equal(otra.codigo, 1);
  assert.match(otra.err, /La pieza ce está a medio integrar/u);
  assert.equal((await e.orden('repetir', '--pieza', 'ce', '--nota', 'sobra el archivo roto')).codigo, 0);
  assert.equal(git(e.estado().copia, 'status', '--porcelain'), '');
  await Promise.all(e.procesos);
  assert.match(e.encargos.at(-1).instrucciones, /sobra el archivo roto/u);
  assert.equal(e.pieza('ce').intentos[0].valoracion, 'descartado');
  assert.deepEqual((await listarCorrecciones(e.home)).map((c) => [c.proyecto, c.nota]), [[realpathSync.native(e.raiz), 'sobra el archivo roto']], 'los encargos parecidos del repo también lo sabrán');
  assert.equal((await e.orden('aceptar', '--pieza', 'ce')).codigo, 0);
  assert.equal((await e.orden('aceptar', '--pieza', 'ge')).codigo, 0);
});

test('dos piezas que chocan dejan el conflicto a la vista y no se aceptan hasta resolverlo', async () => {
  const e = entorno({
    codex: ({ raiz }) => escribir(raiz, 'a.txt', 'uno\nCODEX\ntres\n'),
    antigravity: ({ raiz }) => escribir(raiz, 'a.txt', 'uno\nGEMINI\ntres\n'),
  });
  await e.empezar([pieza('ce', { ia: 'codex' }), pieza('ge', { ia: 'antigravity' })]);
  await Promise.all(e.procesos);
  await e.orden('aceptar', '--pieza', 'ce');
  const choque = await e.orden('aceptar', '--pieza', 'ge');
  assert.equal(choque.codigo, 1);
  assert.match(choque.salida, /choca con otra pieza ya integrada en: a\.txt/u);
  assert.match((await e.orden('aceptar', '--pieza', 'ge')).err, /Quedan conflictos sin resolver en: a\.txt/u);
  escribir(e.estado().copia, 'a.txt', 'uno\nCODEX y GEMINI\ntres\n');
  assert.equal((await e.orden('aceptar', '--pieza', 'ge')).codigo, 0);
});

test('repetir una pieza que chocó con otra no la trata como más difícil', async () => {
  const e = entorno({
    codex: ({ raiz }) => escribir(raiz, 'a.txt', 'uno\nCODEX\ntres\n'),
    antigravity: ({ raiz }) => escribir(raiz, 'a.txt', 'uno\nGEMINI\ntres\n'),
  });
  await e.empezar([pieza('ce', { ia: 'codex' }), pieza('ge', { ia: 'antigravity' })]);
  await Promise.all(e.procesos);
  await e.orden('aceptar', '--pieza', 'ce');
  assert.match((await e.orden('aceptar', '--pieza', 'ge')).salida, /choca con otra pieza/u);
  assert.doesNotMatch((await e.orden('repetir', '--pieza', 'ge', '--nota', 'parte de lo ya integrado')).salida, /Ahora se trata/u);
  assert.equal(e.pieza('ge').dificultad, 'normal');
  await Promise.all(e.procesos);
});

test('si ninguna IA entrega, la pieza pasa a la sesión con el motivo, y se integra lo que ella escriba', async () => {
  const falla = () => ({ estado: 'fallida', motivo: 'no pude' });
  const e = entorno({ codex: falla, antigravity: falla });
  await e.empezar([pieza('una')]);
  const r = await e.orden('esperar');
  assert.match(r.salida, /te toca a ti/u);
  assert.match(r.salida, /Motivo: no pude/u);
  assert.match((await e.orden('aceptar', '--pieza', 'una')).err, /No hay cambios que integrar/u);
  escribir(e.estado().copia, 'mio.txt', 'x\n');
  assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 0);
  const fin = await e.orden('terminar');
  assert.match(fin.salida, /pieza una \| sesión \| 1 \| integrada/u);
  assert.match(fin.salida, /Qué falló por el camino:/u);
});

test('las piezas de la sesión no se encargan y una pieza descartada no frena a las demás', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'dos.txt', 'x\n') });
  await e.empezar([pieza('diseno', { quien: 'sesion' }), pieza('dos', { depende: ['diseno'] })]);
  assert.equal(e.pieza('diseno').estado, 'para-ti');
  assert.equal(e.encargos.length, 0);
  await e.orden('descartar', '--pieza', 'diseno', '--nota', 'ya estaba');
  await e.orden('esperar');
  assert.equal((await e.orden('aceptar', '--pieza', 'dos')).codigo, 0);
  assert.match((await e.orden('terminar')).salida, /descartada: ya estaba/u);
});

test('una comprobación que ya fallaba antes de empezar avisa pero no bloquea', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'bien.txt', 'x\n') }, { archivos: { roto: 'x' } });
  await e.empezar([pieza('una')]);
  await e.orden('esperar');
  const r = await e.orden('aceptar', '--pieza', 'una');
  assert.equal(r.codigo, 0);
  assert.match(r.salida, /ya fallaba antes de empezar/u);
  assert.match((await e.orden('terminar')).salida, /ya fallaba antes de empezar: no demuestra que esté bien/u);
});

test('tras un corte de luz, la pieza sale como interrumpida y continuar la retoma', async () => {
  let e;
  e = entorno({ codex: ({ raiz }) => escribir(raiz, 'una.txt', 'x\n') });
  const { lanzar } = e.director;
  e.director.lanzar = () => null;
  await e.empezar([pieza('una')]);
  // El proceso murió con el equipo: su pid puede ser ya de otro programa, así que manda la fecha de arranque.
  await mutar(e.home, e.id, (x) => Object.assign(x.piezas[0], { pid: process.pid, desde: '2020-01-01T00:00:00.000Z' }));
  const r = await e.cli('estado');
  assert.match(r.salida, /una: interrumpida/u);
  assert.match(r.salida, new RegExp(`continuar --id ${e.id}`, 'u'));
  e.director.lanzar = lanzar;
  assert.match((await e.orden('continuar')).salida, /Retomadas: una/u);
  await e.orden('esperar');
  assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 0);
});

test('una aceptación cortada a medias se repite desde cero', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'una.txt', 'x\n') });
  await e.empezar([pieza('una')]);
  await e.orden('esperar');
  await mutar(e.home, e.id, (x) => { x.integrando = 'una'; });
  escribir(e.estado().copia, 'a.txt', 'a medias');
  escribir(e.estado().copia, 'resto.txt', 'a medias');
  assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 0);
  assert.equal(git(e.estado().copia, 'show', '--name-only', '--format=', 'HEAD'), 'una.txt');
});

test('interrumpida: distingue un proceso vivo, uno muerto y uno que aún arranca', () => {
  const ahora = Date.now();
  const p = (pid, haceMs) => ({ estado: 'en-curso', pid, desde: new Date(ahora - haceMs).toISOString() });
  const arranque = ahora - 3_600_000;
  assert.equal(interrumpida(p(process.pid, 1000), ahora, arranque), false);
  assert.equal(interrumpida(p(process.pid, 7_200_000), ahora, arranque), true);
  assert.equal(interrumpida(p(2 ** 30, 1000), ahora, arranque), true);
  assert.equal(interrumpida(p(null, 1000), ahora, arranque), false);
  assert.equal(interrumpida(p(null, 120_000), ahora, arranque), true);
});

test('terminar repite las comprobaciones si hubo commits tras la última pieza y no pisa una rama existente', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'una.txt', 'x\n') });
  await e.empezar([pieza('una')]);
  assert.match((await e.orden('terminar')).err, /Faltan piezas por cerrar: una/u);
  await e.orden('esperar');
  await e.orden('aceptar', '--pieza', 'una');
  const { copia, rama } = e.estado();
  escribir(copia, 'roto', 'x');
  assert.match((await e.orden('terminar')).err, /cambios sin commit/u);
  git(copia, 'add', '-A');
  git(copia, 'commit', '-qm', 'fix: tras la revisión');
  assert.match((await e.orden('terminar')).err, /falla «node comprueba\.cjs»/u);
  git(copia, 'rm', '-q', 'roto');
  git(copia, 'commit', '-qm', 'fix: quita el roto');
  git(e.raiz, 'branch', rama);
  assert.equal((await e.orden('terminar')).codigo, 0);
  assert.equal(e.estado().rama, `${rama}-2`);
  assert.equal(git(e.raiz, 'rev-parse', rama), git(e.raiz, 'rev-parse', 'main'));
});

test('cancelar para la pieza en curso y conserva lo integrado', async () => {
  const e = entorno({
    codex: ({ raiz }) => escribir(raiz, 'c.txt', 'x\n'),
    antigravity: (_encargo, _n, señal) => new Promise((resolve) => señal.addEventListener('abort', () => resolve({ estado: 'cancelada' }))),
  });
  await e.empezar([pieza('ce', { ia: 'codex' }), pieza('ge', { ia: 'antigravity' })]);
  await e.orden('esperar');
  await e.orden('aceptar', '--pieza', 'ce');
  const r = await e.orden('cancelar');
  assert.match(r.salida, /se conserva en/u);
  await Promise.all(e.procesos);
  assert.equal(existsSync(e.estado().copia), true);
  assert.match((await e.orden('aceptar', '--pieza', 'ge')).err, /ya está cancelado/u);
});

test('sin identidad de git en el repo, los commits salen a nombre de nexakit y no de otra persona', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'una.txt', 'x\n') });
  git(e.raiz, 'config', '--unset', 'user.name');
  git(e.raiz, 'config', '--unset', 'user.email');
  await e.empezar([pieza('una')]);
  await e.orden('esperar');
  await e.orden('aceptar', '--pieza', 'una');
  assert.equal(git(e.estado().copia, 'log', '-1', '--format=%an'), 'nexakit');
});

test('las dependencias instaladas se enlazan y sobreviven al director', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'una.txt', 'x\n') }, { archivos: { '.gitignore': 'node_modules\n' } });
  mkdirSync(path.join(e.raiz, 'node_modules', 'algo'), { recursive: true });
  escribir(e.raiz, 'node_modules/algo/index.js', 'module.exports = 1;');
  await e.empezar([pieza('una')], { comprobaciones: ['node -e "require(\'algo\')"'] });
  await e.orden('esperar');
  assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 0);
  assert.equal((await e.orden('terminar')).codigo, 0);
  assert.equal(existsSync(path.join(e.raiz, 'node_modules', 'algo', 'index.js')), true);
});

test('el plan se valida entero de una vez', async () => {
  const e = entorno({});
  const plan = path.join(e.home, 'malo.json');
  writeFileSync(plan, JSON.stringify({ tarea: 'x', comprobaciones: ['npm ci && npm test'], piezas: [pieza('a', { depende: ['b'] }), pieza('a'), pieza('b', { tipo: 'nada' })] }));
  const r = await e.cli('empezar', '--plan', plan);
  assert.equal(r.codigo, 2);
  assert.match(r.err, /no puede instalar dependencias/u);
  assert.match(r.err, /tipo/u);
  const { error } = EsquemaPlan.safeParse({ tarea: 'x', piezas: [pieza('a', { depende: ['b'] }), pieza('a'), pieza('b')] });
  assert.match(error.message, /a depende de b, que no es una pieza anterior/u);
  assert.match(error.message, /la pieza a está repetida/u);
  for (const orden of ['npm test', 'npm run install-check', 'python -m pytest', 'yarn test']) {
    assert.equal(EsquemaPlan.safeParse({ tarea: 'x', comprobaciones: [orden], piezas: [pieza('a')] }).success, true, orden);
  }
  for (const orden of ['npm install', 'yarn', 'pip install -r r.txt', 'pnpm i']) {
    assert.equal(EsquemaPlan.safeParse({ tarea: 'x', comprobaciones: [orden], piezas: [pieza('a')] }).success, false, orden);
  }
});

test('una pieza que rompe lo que otra acababa de arreglar no se integra', async () => {
  const e = entorno({
    codex: ({ raiz }) => {
      if (/Haz arregla\./u.test(e.encargos.at(-1).instrucciones)) rmSync(path.join(raiz, 'roto'));
      else escribir(raiz, 'roto', 'x\n');
    },
  }, { archivos: { roto: 'x' } });
  await e.empezar([pieza('arregla'), pieza('rompe', { depende: ['arregla'] })]);
  await e.orden('esperar');
  assert.equal((await e.orden('aceptar', '--pieza', 'arregla')).codigo, 0);
  await e.orden('esperar');
  assert.equal((await e.orden('aceptar', '--pieza', 'rompe')).codigo, 1);
  assert.equal(e.pieza('rompe').estado, 'con-fallos');
});

test('lo que arregló un commit de la sesión entre dos piezas también cuenta', async () => {
  const e = entorno({
    codex: ({ raiz }) => escribir(raiz, 'una.txt', 'x\n'),
  }, { archivos: { roto: 'x' } });
  await e.empezar([pieza('una'), pieza('dos', { depende: ['una'], quien: 'sesion' })]);
  await e.orden('esperar');
  await e.orden('aceptar', '--pieza', 'una');
  const { copia } = e.estado();
  git(copia, 'rm', '-q', 'roto');
  git(copia, 'commit', '-qm', 'fix: quita el roto');
  escribir(copia, 'roto', 'x');
  assert.equal((await e.orden('aceptar', '--pieza', 'dos')).codigo, 1);
  assert.equal(e.pieza('dos').estado, 'con-fallos');
});

test('una prueba o un script que acaban de crearse y fallan no se dan por «ya fallaba»', async () => {
  const paquete = (scripts) => JSON.stringify({ name: 'x', version: '1.0.0', scripts });
  const casos = [
    ['node nueva.test.cjs', {}, (raiz) => escribir(raiz, 'nueva.test.cjs', 'process.exit(1)')],
    ['npm run nuevo', { 'package.json': paquete({}) }, (raiz) => escribir(raiz, 'package.json', paquete({ nuevo: 'node -e "process.exit(1)"' }))],
  ];
  for (const [orden, archivos, hacer] of casos) {
    const e = entorno({ codex: ({ raiz }) => hacer(raiz) }, { archivos });
    await e.empezar([pieza('una')], { comprobaciones: [orden] });
    await e.orden('esperar');
    assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 1, orden);
  }
});

test('cancelar conserva lo que la sesión escribió sin aceptar, y borra la copia si no hay nada', async () => {
  const e = entorno({});
  await e.empezar([pieza('mia', { quien: 'sesion' })]);
  const { copia } = e.estado();
  escribir(copia, 'mio.txt', 'x');
  assert.match((await e.orden('cancelar')).salida, /se conserva en/u);
  assert.equal(readFileSync(path.join(copia, 'mio.txt'), 'utf8'), 'x');

  const conCommit = entorno({});
  await conCommit.empezar([pieza('mia', { quien: 'sesion' })]);
  escribir(conCommit.estado().copia, 'mio.txt', 'x');
  git(conCommit.estado().copia, 'add', '-A');
  git(conCommit.estado().copia, 'commit', '-qm', 'mio');
  assert.match((await conCommit.orden('cancelar')).salida, /se conserva en/u);

  const vacio = entorno({});
  await vacio.empezar([pieza('mia', { quien: 'sesion' })]);
  assert.doesNotMatch((await vacio.orden('cancelar')).salida, /se conserva/u);
  assert.equal(existsSync(vacio.estado().copia), false);
});

test('un corte justo después del commit no deja la pieza atascada, ni al aceptarla ni al devolverla', async () => {
  for (const accion of ['aceptar', 'repetir']) {
    const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'roto', 'x\n') });
    await e.empezar([pieza('una')]);
    await e.orden('esperar');
    await e.orden('aceptar', '--pieza', 'una');
    const { copia, base } = e.estado();
    assert.equal(e.estado().previa, base);
    // La sesión lo corrige y el commit llega a hacerse, pero el estado no se guarda.
    rmSync(path.join(copia, 'roto'));
    escribir(copia, 'bien.txt', 'x');
    git(copia, 'add', '-A');
    git(copia, 'commit', '-qm', 'feat: pieza una');
    const hecho = git(copia, 'rev-parse', 'HEAD');
    await mutar(e.home, e.id, (x) => { x.hecho = hecho; });
    if (accion === 'aceptar') {
      const r = await e.orden('aceptar', '--pieza', 'una');
      assert.equal(r.codigo, 0, r.err);
      assert.equal(e.pieza('una').commit, hecho);
      assert.equal(e.estado().previa, null);
    } else {
      const r = await e.orden('repetir', '--pieza', 'una', '--nota', 'mal');
      assert.equal(git(copia, 'rev-parse', 'HEAD'), base);
      assert.match(readFileSync(/queda guardado en (.+)/u.exec(r.salida)[1].trim(), 'utf8'), /bien\.txt/u);
      await Promise.all(e.procesos);
    }
  }
});

test('interrumpida: un proceso vivo que no da señales desde hace rato ya es de otro programa', () => {
  const ahora = Date.now();
  const p = { estado: 'en-curso', pid: process.pid, desde: new Date(ahora - 600_000).toISOString() };
  const arranque = ahora - 3_600_000;
  assert.equal(interrumpida(p, ahora, arranque), true);
  assert.equal(interrumpida(p, ahora, arranque, ahora - 5_000), false);
});

test('el proceso de una pieza da señales de vida mientras trabaja', async () => {
  let latido;
  const e = entorno({ codex: ({ raiz }) => { latido = existsSync(rutaLatido(e.home, e.id ?? e.idDe(), 'una')); escribir(raiz, 'una.txt', 'x\n'); } });
  e.idDe = () => readdirSync(path.join(e.home, '.nexakit', 'director'))[0];
  await e.empezar([pieza('una')]);
  await Promise.all(e.procesos);
  assert.equal(latido, true);
});

test('si una pieza no se puede lanzar, pasa a la sesión y las demás siguen', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'dos.txt', 'x\n') });
  const { lanzar } = e.director;
  e.director.lanzar = (id, p) => { if (p === 'una') throw new Error('sin memoria'); return lanzar(id, p); };
  await e.empezar([pieza('una'), pieza('dos')]);
  await Promise.all(e.procesos);
  assert.equal(e.pieza('una').estado, 'para-ti');
  assert.match(e.pieza('una').motivo, /no se pudo lanzar: sin memoria/u);
  assert.equal(e.pieza('dos').estado, 'por-revisar');
});

test('con una rama llamada «director», la del resultado usa otro nombre', async () => {
  const e = entorno({});
  git(e.raiz, 'branch', 'director');
  await e.empezar([pieza('mia', { quien: 'sesion' })]);
  escribir(e.estado().copia, 'mio.txt', 'x');
  await e.orden('aceptar', '--pieza', 'mia');
  const fin = await e.orden('terminar');
  assert.equal(fin.codigo, 0, fin.err);
  assert.match(e.estado().rama, /^nexakit-director-mia-/u);
  assert.equal(git(e.raiz, 'rev-parse', '--verify', '-q', e.estado().rama).length, 40);
});

test('terminar --revision solo admite una revisión terminada y hecha desde la copia', async () => {
  const e = entorno({});
  await e.empezar([pieza('mia', { quien: 'sesion' })]);
  const { copia } = e.estado();
  escribir(copia, 'mio.txt', 'x');
  await e.orden('aceptar', '--pieza', 'mia');
  const revision = async (id, carpeta, fase) => {
    const dir = path.join(e.home, '.nexakit', 'fabrica', await nombreRepo(carpeta), id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'estado.json'), JSON.stringify({ id, dir, fase, estaciones: [{ estacion: 'codigo', estado: 'ok' }], escriturasDetectadas: [], pid: process.pid }));
    return id;
  };
  assert.equal((await e.orden('terminar', '--revision', 'fab-20260101-0000-aaaa')).codigo, 1, 'no existe');
  assert.match((await e.orden('terminar', '--revision', await revision('fab-20260101-0000-bbbb', e.raiz, 'terminado'))).err, /es de otra carpeta/u);
  assert.match((await e.orden('terminar', '--revision', await revision('fab-20260101-0000-cccc', copia, 'fallido'))).err, /está «fallido»/u);
  const fin = await e.orden('terminar', '--revision', await revision('fab-20260101-0000-dddd', copia, 'terminado'));
  assert.equal(fin.codigo, 0, fin.err);
  assert.match(fin.salida, /Revisión entre IA: 1 estaciones, 0 hallazgos \(fab-20260101-0000-dddd\)/u);
});

test('empezar sin comprobaciones usa las del proyecto, y avisa de lo que no entra', async () => {
  const conScripts = entorno({}, { archivos: { 'package.json': JSON.stringify({ scripts: { test: 'node comprueba.cjs', build: 'x' } }) } });
  await conScripts.empezar([pieza('mia', { quien: 'sesion' })], { comprobaciones: undefined });
  assert.deepEqual(conScripts.estado().comprobaciones, ['npm test']);
  const sinNada = entorno({});
  escribir(sinNada.raiz, 'a.txt', 'sin commit');
  const r = await sinNada.empezar([pieza('mia', { quien: 'sesion' })], { comprobaciones: undefined });
  assert.match(r.salida, /No hay comprobaciones/u);
  assert.match(r.salida, /cambios sin commit en tu repo/u);
});

test('repetir tiene tope y valida la IA; esperar avisa si se agota el tiempo', async () => {
  const e = entorno({ codex: ({ raiz }, n) => escribir(raiz, `f${n}.txt`, 'x\n'), antigravity: ({ raiz }) => escribir(raiz, 'g.txt', 'x\n') });
  await e.empezar([pieza('una', { ia: 'codex' })]);
  assert.equal((await e.orden('repetir', '--pieza', 'una', '--nota', 'x', '--ia', 'otra')).codigo, 2);
  for (const ia of ['codex', 'antigravity']) {
    await Promise.all(e.procesos);
    assert.equal((await e.orden('repetir', '--pieza', 'una', '--nota', 'mal', '--ia', ia)).codigo, 0);
  }
  await Promise.all(e.procesos);
  assert.deepEqual(e.pieza('una').intentos.map((i) => i.ia), ['codex', 'codex', 'antigravity']);
  assert.match((await e.orden('repetir', '--pieza', 'una', '--nota', 'mal')).err, /ya se encargó 3 veces/u);

  const lento = entorno({ codex: (_e, _n, señal) => new Promise((r) => señal.addEventListener('abort', () => r({ estado: 'cancelada' }))) });
  await lento.empezar([pieza('una')]);
  assert.equal((await lento.orden('esperar', '--tiempo', '0')).codigo, 2);
  assert.equal(await ejecutarCliDirector(['esperar', '--id', lento.id, '--tiempo', '1'], { out: () => {}, err: () => {} }, { homeDirectory: lento.home, environment: {}, cwd: lento.raiz, sondeoMs: 20, minutoMs: 50, director: lento.director }), 3);
  await lento.orden('cancelar');
  await Promise.all(lento.procesos);
  assert.equal(lento.pieza('una').estado, 'en-curso', 'cancelado, el proceso ya no toca la pieza');
});

test('comprobar: corta por tiempo, guarda el final de la salida y no espera a un proceso que quedó suelto', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dir-comprobar-'));
  temporales.push(dir);
  escribir(dir, 'larga.cjs', "process.stdout.write('A'.repeat(20000) + 'FIN')");
  escribir(dir, 'suelto.cjs', "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},12000)'], { stdio: 'inherit', detached: true, cwd: require('os').tmpdir() }).unref();console.log('listo')");
  const [corte, larga, suelto] = await Promise.all([
    comprobar('node -e "setTimeout(()=>{},60000)"', dir, 1_000),
    comprobar('node larga.cjs', dir),
    comprobar('node suelto.cjs', dir),
  ]);
  assert.equal(corte.pasa, false);
  assert.match(corte.salida, /cortada/u);
  assert.equal(larga.pasa, true);
  assert.equal(larga.salida.length <= 12_000 && larga.salida.endsWith('FIN'), true);
  assert.equal(suelto.pasa, true);
  assert.equal(suelto.salida, 'listo');
  assert.ok(suelto.segundos < 9, `${suelto.segundos} s`);
});

test('lo que la sesión escribe en la copia mientras se comprueba una pieza no se pierde', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'una.txt', 'x\n') });
  await e.empezar([pieza('una'), pieza('mia', { quien: 'sesion' })], { comprobaciones: ['node -e "setTimeout(()=>{},1500)"'] });
  await e.orden('esperar');
  await Promise.all(e.procesos);
  const { copia } = e.estado();
  const escribirAlComprobar = async () => {
    while (!readdirSync(path.dirname(copia)).some((n) => n.startsWith('prueba-'))) await new Promise((r) => setTimeout(r, 20));
    escribir(copia, 'mia.txt', 'x');
    escribir(copia, 'a.txt', 'editado');
  };
  const [r] = await Promise.all([e.orden('aceptar', '--pieza', 'una'), escribirAlComprobar()]);
  assert.equal(r.codigo, 0, r.err);
  assert.equal(git(copia, 'show', '--name-only', '--format=', 'HEAD'), 'una.txt', 'se integra justo lo que se probó');
  assert.equal(readFileSync(path.join(copia, 'a.txt'), 'utf8'), 'editado');
  assert.equal((await e.orden('aceptar', '--pieza', 'mia')).codigo, 0);
  assert.equal(git(copia, 'show', '--name-only', '--format=', 'HEAD'), 'a.txt\nmia.txt');

  // Al terminar, lo escrito mientras tanto no está en la rama: la copia se conserva y se dice.
  escribir(copia, 'extra.txt', 'x');
  git(copia, 'add', '-A');
  git(copia, 'commit', '-qm', 'extra');
  const antes = new Set(readdirSync(path.dirname(copia)).filter((n) => n.startsWith('prueba-')));
  const tarde = async () => {
    while (!readdirSync(path.dirname(copia)).some((n) => n.startsWith('prueba-') && !antes.has(n))) await new Promise((x) => setTimeout(x, 20));
    escribir(copia, 'tarde.txt', 'x');
  };
  const [fin] = await Promise.all([e.orden('terminar'), tarde()]);
  assert.equal(fin.codigo, 0, fin.err);
  assert.match(fin.salida, /se conserva: tiene cambios/u);
  assert.equal(existsSync(path.join(copia, 'tarde.txt')), true);
});

test('repetir una pieza no se lleva los commits de la sesión que son de otra', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, /Haz una\./u.test(e.encargos.at(-1).instrucciones) ? 'una.txt' : 'roto', 'x\n') });
  await e.empezar([pieza('una'), pieza('dos', { depende: ['una'] })]);
  await e.orden('esperar');
  await e.orden('aceptar', '--pieza', 'una');
  await e.orden('esperar');
  assert.equal((await e.orden('aceptar', '--pieza', 'dos')).codigo, 1);
  const { copia } = e.estado();
  escribir(copia, 'una.txt', 'corregida\n');
  git(copia, 'commit', '-qm', 'fix: corrige una', '--', 'una.txt');
  const r = await e.orden('repetir', '--pieza', 'dos', '--nota', 'mal');
  assert.match(r.salida, /queda guardado en/u);
  assert.equal(git(copia, 'log', '-1', '--format=%s'), 'fix: corrige una');
  assert.equal(readFileSync(path.join(copia, 'una.txt'), 'utf8'), 'corregida\n');
  assert.equal(existsSync(path.join(copia, 'roto')), false);
  await Promise.all(e.procesos);
});

test('las primeras pruebas del proyecto, si fallan, no se dan por «ya fallaba»', async () => {
  const paquete = (orden) => JSON.stringify({ name: 'x', version: '1.0.0', scripts: { test: orden } });
  const e = entorno({
    codex: ({ raiz }) => (/Haz una\./u.test(e.encargos.at(-1).instrucciones) ? escribir(raiz, 'una.txt', 'x\n') : escribir(raiz, 'package.json', paquete('node -e "process.exit(1)"'))),
  }, { archivos: { 'package.json': paquete('echo "Error: no test specified" && exit 1') } });
  await e.empezar([pieza('una'), pieza('dos', { depende: ['una'] })], { comprobaciones: undefined });
  await e.orden('esperar');
  assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 0, 'sin pruebas todavía, avisa y sigue');
  await e.orden('esperar');
  assert.equal((await e.orden('aceptar', '--pieza', 'dos')).codigo, 1);
});

test('cancelar ve los archivos nuevos aunque git esté configurado para no enseñarlos, y los stash', async () => {
  for (const [nombre, hacer] of [
    ['oculto', (copia) => { git(copia, 'config', 'status.showUntrackedFiles', 'no'); escribir(copia, 'mio.txt', 'x'); }],
    ['stash', (copia) => { escribir(copia, 'a.txt', 'cambio'); git(copia, 'stash', '-q'); }],
    ['rama', (copia) => { git(copia, 'switch', '-qc', 'otra'); git(copia, 'commit', '-q', '--allow-empty', '-m', 'x'); git(copia, 'switch', '-q', '-'); }],
  ]) {
    const e = entorno({});
    await e.empezar([pieza('mia', { quien: 'sesion' })]);
    hacer(e.estado().copia);
    assert.match((await e.orden('cancelar')).salida, /se conserva en/u, nombre);
    assert.equal(existsSync(e.estado().copia), true, nombre);
  }
});

test('repetir en el tope de encargos no toca lo que la sesión llevaba escrito', async () => {
  let n = 0;
  const e = entorno({ codex: ({ raiz }) => { n += 1; escribir(raiz, 'roto', `x${n}\n`); } });
  await e.empezar([pieza('una', { ia: 'codex' })]);
  for (let i = 0; i < 2; i += 1) {
    await Promise.all(e.procesos);
    assert.equal((await e.orden('repetir', '--pieza', 'una', '--nota', 'mal')).codigo, 0);
  }
  await Promise.all(e.procesos);
  assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 1);
  const { copia } = e.estado();
  escribir(copia, 'arreglo.txt', 'horas de trabajo\n');
  const r = await e.orden('repetir', '--pieza', 'una', '--nota', 'mal');
  assert.equal(r.codigo, 1);
  assert.match(r.err, /ya se encargó 3 veces/u);
  assert.equal(readFileSync(path.join(copia, 'arreglo.txt'), 'utf8'), 'horas de trabajo\n');
  rmSync(path.join(copia, 'roto'));
  assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 0, 'y se puede acabar a mano');
  assert.equal(git(copia, 'show', 'HEAD:arreglo.txt'), 'horas de trabajo');
});

test('descartar avisa del código de la pieza que entró en un commit de la sesión', async () => {
  const e = entorno({
    codex: ({ raiz }) => {
      if (/Haz una\./u.test(e.encargos.at(-1).instrucciones)) return escribir(raiz, 'una.txt', 'x\n');
      escribir(raiz, 'rechazado.txt', 'x\n');
      return escribir(raiz, 'roto', 'x\n');
    },
  });
  await e.empezar([pieza('una'), pieza('dos', { depende: ['una'] })]);
  await e.orden('esperar');
  await e.orden('aceptar', '--pieza', 'una');
  await e.orden('esperar');
  assert.equal((await e.orden('aceptar', '--pieza', 'dos')).codigo, 1);
  const { copia } = e.estado();
  escribir(copia, 'una.txt', 'arreglo\n');
  git(copia, 'commit', '-qam', 'fix: corrige una');
  const r = await e.orden('descartar', '--pieza', 'dos', '--nota', 'no hace falta');
  assert.equal(r.codigo, 0);
  const aviso = r.salida.split('\n').find((l) => l.startsWith('Aviso: estos archivos'));
  assert.match(aviso, /rechazado\.txt/u);
  assert.match(aviso, /roto/u);
  assert.doesNotMatch(aviso, /una\.txt/u);
  assert.match(r.salida, /también entraron con commits tuyos: una\.txt/u);
});

test('el respaldo de lo descartado se puede aplicar sea cual sea la configuración de git', async () => {
  for (const [clave, valor] of [['diff.external', 'echo vista bonita'], ['diff.noprefix', 'true'], ['color.diff', 'always'], ['diff.context', '0']]) {
    const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'roto', 'x\n') });
    await e.empezar([pieza('una')]);
    await e.orden('esperar');
    await e.orden('aceptar', '--pieza', 'una');
    const { copia } = e.estado();
    git(copia, 'config', clave, valor);
    escribir(copia, 'arreglo.txt', 'horas de trabajo\n');
    const r = await e.orden('descartar', '--pieza', 'una', '--nota', 'x');
    const ruta = /queda guardado en (.+\.diff)/u.exec(r.salida)[1];
    assert.equal(existsSync(path.join(copia, 'arreglo.txt')), false, clave);
    git(copia, 'apply', ruta);
    assert.equal(readFileSync(path.join(copia, 'arreglo.txt'), 'utf8'), 'horas de trabajo\n', clave);
  }
});

test('tras un corte, corregir sin commit una pieza que falla también se integra', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'una.txt', 'x\n') });
  await e.empezar([pieza('una')]);
  await e.orden('esperar');
  const { copia, base } = e.estado();
  escribir(copia, 'roto', 'x\n');
  git(copia, 'add', '-A');
  git(copia, 'commit', '-qm', 'feat: pieza una');
  const hecho = git(copia, 'rev-parse', 'HEAD');
  await mutar(e.home, e.id, (x) => {
    Object.assign(x, { integrando: 'una', previa: base, hecho });
  });
  assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 1);
  rmSync(path.join(copia, 'roto'));
  assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 0);
  assert.equal(git(copia, 'status', '--porcelain'), '');
  assert.equal(git(copia, 'ls-files', 'roto'), '');
});

test('una aceptación cortada enseña dónde queda lo que había en la copia', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'una.txt', 'x\n') });
  await e.empezar([pieza('una')]);
  await e.orden('esperar');
  const { copia, base } = e.estado();
  escribir(copia, 'mia.txt', 'de la sesión\n');
  await mutar(e.home, e.id, (x) => {
    Object.assign(x, { integrando: 'una', previa: base });
  });
  const r = await e.orden('aceptar', '--pieza', 'una');
  assert.equal(r.codigo, 0);
  assert.match(readFileSync(/queda guardado en (.+\.diff)/u.exec(r.salida)[1], 'utf8'), /de la sesión/u);
});

test('si aceptar falla después de vaciar la copia, también enseña el respaldo', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'una.txt', 'x\n') });
  await e.empezar([pieza('una')]);
  await e.orden('esperar');
  const { copia, base } = e.estado();
  escribir(copia, 'mia.txt', 'de la sesión\n');
  writeFileSync(e.pieza('una').rutaDiff, 'esto no es un diff\n');
  await mutar(e.home, e.id, (x) => {
    Object.assign(x, { integrando: 'una', previa: base });
  });
  const r = await e.orden('aceptar', '--pieza', 'una');
  assert.equal(r.codigo, 1);
  assert.match(r.err, /no se puede aplicar/u);
  assert.match(readFileSync(/queda guardado en (.+\.diff)/u.exec(r.salida)[1], 'utf8'), /de la sesión/u);
});

test('descartar una pieza de la sesión no borra lo escrito, pero avisa de que sigue en la copia', async () => {
  const e = entorno({});
  await e.empezar([pieza('una', { quien: 'sesion' }), pieza('dos', { quien: 'sesion' })]);
  const { copia } = e.estado();
  assert.doesNotMatch((await e.orden('descartar', '--pieza', 'dos', '--nota', 'x')).salida, /cambios sin integrar/u);
  escribir(copia, 'mio.txt', 'x\n');
  const r = await e.orden('descartar', '--pieza', 'una', '--nota', 'x');
  assert.equal(r.codigo, 0);
  assert.match(r.salida, /cambios sin integrar y no se han tocado/u);
  assert.equal(readFileSync(path.join(copia, 'mio.txt'), 'utf8'), 'x\n');
});

test('tras un corte, un commit de otra cosa no hace pasar por integrada una pieza sin aplicar', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'una.txt', 'x\n') });
  await e.empezar([pieza('una')]);
  await e.orden('esperar');
  const { copia, base } = e.estado();
  await mutar(e.home, e.id, (x) => {
    Object.assign(x, { integrando: 'una', previa: base });
  });
  escribir(copia, 'a.txt', 'otra cosa\n');
  git(copia, 'commit', '-qam', 'fix: otra cosa');
  assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 0);
  assert.equal(git(copia, 'show', 'HEAD:una.txt'), 'x');
  assert.equal(git(copia, 'show', 'HEAD:a.txt'), 'otra cosa');
});

test('un commit de la sesión con marcas de conflicto no se integra', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, 'a.txt', 'codex\n'), antigravity: ({ raiz }) => escribir(raiz, 'a.txt', 'agy\n') });
  await e.empezar([pieza('ce', { ia: 'codex' }), pieza('ge', { ia: 'antigravity' })]);
  await Promise.all(e.procesos);
  assert.equal((await e.orden('aceptar', '--pieza', 'ce')).codigo, 0);
  assert.equal((await e.orden('aceptar', '--pieza', 'ge')).codigo, 1);
  const { copia } = e.estado();
  git(copia, 'commit', '-qam', 'wip');
  const r = await e.orden('aceptar', '--pieza', 'ge');
  assert.equal(r.codigo, 1);
  assert.match(r.err, /conflictos sin resolver en: a\.txt/u);
  escribir(copia, 'a.txt', 'los dos\n');
  assert.equal((await e.orden('aceptar', '--pieza', 'ge')).codigo, 0);
  assert.equal(git(copia, 'show', 'HEAD:a.txt'), 'los dos');
});

test('en Windows, reemplazar un archivo que otro tiene abierto se reintenta; en los demás, y con otros errores, no', async () => {
  const fallando = (veces, code) => {
    const hacer = async () => { hacer.llamadas += 1; if (hacer.llamadas <= veces) throw Object.assign(new Error(code), { code }); };
    hacer.llamadas = 0;
    return hacer;
  };
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const h = fallando(3, code);
    await renombrar('a', 'b', h, 'win32');
    assert.equal(h.llamadas, 4, code);
  }
  for (const [code, plataforma] of [['EPERM', 'linux'], ['ENOENT', 'win32']]) {
    const h = fallando(1, code);
    await assert.rejects(renombrar('a', 'b', h, plataforma), { code });
    assert.equal(h.llamadas, 1);
  }
  await assert.rejects(renombrar('a', 'b', fallando(Infinity, 'EPERM'), 'win32', 60), { code: 'EPERM' }, 'no espera para siempre');
});

const PAQUETE_NODE = JSON.stringify({ type: 'module', scripts: { test: 'node --test "test/*.test.js"' } });
const pruebaDe = (cuerpo) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { mayor } from '../src/a.js';\ntest('x', () => { ${cuerpo} });\n`;
const conCodigo = (cuerpo, opciones = {}) => {
  const e = entorno({
  codex: ({ raiz }) => {
    mkdirSync(path.join(raiz, 'test'), { recursive: true });
    mkdirSync(path.join(raiz, 'src'), { recursive: true });
    escribir(raiz, 'src/a.js', 'export const mayor = (n) => n >= 18;\n');
    escribir(raiz, 'test/a.test.js', pruebaDe(cuerpo));
  },
}, { archivos: { 'package.json': PAQUETE_NODE } });
  Object.assign(e.director, opciones);
  return e;
};

test('al cerrar la última pieza dice qué líneas no vigila ninguna prueba, y el resumen también', async () => {
  const e = conCodigo('assert.equal(mayor(30), true);');
  await e.empezar([pieza('una')]);
  await Promise.all(e.procesos);
  const r = await e.orden('aceptar', '--pieza', 'una');
  assert.equal(r.codigo, 0, r.err);
  assert.match(r.salida, /src\/a\.js:1: «export const mayor = \(n\) => n >= 18;»/u);
  assert.match(r.salida, /Añade en .* la prueba que falta/u);
  const fin = await e.orden('terminar');
  assert.match(fin.salida, /src\/a\.js:1/u);
});

test('si medir las pruebas falla, la pieza queda integrada, se avisa y se puede terminar', async () => {
  const e = conCodigo('assert.equal(mayor(30), true);', { medir: () => Promise.reject(new Error('disco lleno')) });
  await e.empezar([pieza('una')]);
  await Promise.all(e.procesos);
  const r = await e.orden('aceptar', '--pieza', 'una');
  assert.equal(r.codigo, 0, r.err);
  assert.match(r.salida, /Aviso: No se pudo comprobar si las pruebas vigilan el cambio: disco lleno/u);
  assert.equal(e.estado().piezas[0].estado, 'integrada');
  const fin = await e.orden('terminar');
  assert.equal(fin.codigo, 0, fin.err);
});

test('mientras se miden las pruebas, terminar espera su turno y no borra la copia', async () => {
  let durante;
  const e = conCodigo('assert.equal(mayor(30), true);', { medir: async () => { durante ??= await e.orden('terminar'); return null; } });
  await e.empezar([pieza('una')]);
  await Promise.all(e.procesos);
  assert.equal((await e.orden('aceptar', '--pieza', 'una')).codigo, 0);
  assert.notEqual(durante.codigo, 0);
  assert.equal(e.estado().fase, 'en-curso');
});

test('si la sesión añade la prueba que faltaba, terminar vuelve a medir', async () => {
  const e = conCodigo('assert.equal(mayor(30), true);');
  await e.empezar([pieza('una')]);
  await Promise.all(e.procesos);
  await e.orden('aceptar', '--pieza', 'una');
  const { copia } = e.estado();
  escribir(copia, 'test/a.test.js', pruebaDe('assert.equal(mayor(18), true); assert.equal(mayor(17), false);'));
  git(copia, 'commit', '-qam', 'test: cubre el límite');
  const fin = await e.orden('terminar');
  assert.match(fin.salida, /1 de 1 detectadas/u);
  assert.doesNotMatch(fin.salida, /se entera de/u);
});

test('si no se puede guardar la nota de una pieza, avisa y la integra igual', async () => {
  const e = entorno({ codex: ({ raiz }) => escribir(raiz, `f${e.encargos.length}.txt`, 'x\n') });
  // Un archivo donde iría la carpeta de lo aprendido: no se puede escribir dentro.
  mkdirSync(path.join(e.home, '.nexakit'), { recursive: true });
  escribir(e.home, '.nexakit/aprendizaje', '');
  await e.empezar([pieza('una', { ia: 'codex' }), pieza('dos', { ia: 'codex' }), pieza('tres', { ia: 'codex' })]);
  await Promise.all(e.procesos);
  assert.deepEqual(e.estado().piezas.map((p) => p.motivo), [undefined, undefined, undefined]);
  const con = await e.orden('aceptar', '--pieza', 'una', '--nota', 'faltaba el salto final');
  assert.equal(con.codigo, 0, con.err);
  assert.match(con.salida, /Aviso: .*no la nota/u);
  assert.match((await e.orden('repetir', '--pieza', 'dos', '--nota', 'no hace lo pedido')).salida, /Aviso: .*no la nota/u);
  // Con la dos ya repetida, la respuesta sugiere una orden con «--nota»: eso no es el aviso.
  await Promise.all(e.procesos);
  const sin = await e.orden('aceptar', '--pieza', 'tres');
  assert.equal(sin.codigo, 0, sin.err);
  assert.match(sin.salida, /Pieza tres integrada/u);
  assert.doesNotMatch(sin.salida, /Aviso: .*no la nota/u);
  await Promise.all(e.procesos);
});
