import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claveDeProyecto, conArchivo, conPeticion, conRespuesta, hiloNuevo } from '../plugins/nexakit-sesion/hooks/hilo.js';
import { runAntigravityHook } from '../src/antigravity-hook.js';
import { runCodexHook } from '../src/codex-hook.js';
import { leerPreferencias } from '../src/preferencias-globales.js';
import { runSesionCommand } from '../src/sesion-command.js';

const AHORA = new Date(2026, 11, 26, 18, 0).getTime();
const HORA = 60 * 60 * 1000;

async function escenario(t) {
  const raiz = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hilo-')));
  t.after(() => fs.rm(raiz, { recursive: true, force: true }));
  const homeDirectory = path.join(raiz, 'casa');
  const proyecto = path.join(raiz, 'trabajo', 'web');
  await fs.mkdir(proyecto, { recursive: true });
  await fs.mkdir(homeDirectory);
  const carpeta = (r) => path.join(homeDirectory, '.nexakit', 'hilo', claveDeProyecto(r));
  const guardar = async (h, nombre = `${h.sesion}.json`) => {
    await fs.mkdir(carpeta(h.raiz), { recursive: true });
    await fs.writeFile(path.join(carpeta(h.raiz), nombre), JSON.stringify(h));
  };
  const hilo = (sesion, r = proyecto, peticion = 'añade el buscador') =>
    conRespuesta(conPeticion(hiloNuevo(sesion, r, AHORA - HORA), peticion), 'Hecho. ¿Lo publico?');
  const orden = async (argv, cwd = proyecto) => {
    const r = { salida: '', error: '' };
    r.codigo = await runSesionCommand(argv, { out: (m) => { r.salida += m; }, err: (m) => { r.error += m; } }, { homeDirectory, cwd, now: AHORA });
    return r;
  };
  const codex = async (cwd = proyecto, mas = {}, environment = {}) =>
    (await runCodexHook({ hook_event_name: 'SessionStart', cwd, ...mas }, { homeDirectory, environment, now: AHORA })).hookSpecificOutput.additionalContext;
  return { homeDirectory, proyecto, carpeta, guardar, hilo, orden, codex };
}

test('enseña lo último que se pidió en el proyecto y qué está encendido', async (t) => {
  const e = await escenario(t);
  await e.guardar(conArchivo(e.hilo('s1'), 'src/buscador.js'));
  const { codigo, salida } = await e.orden([]);
  assert.equal(codigo, 0);
  assert.match(salida, /hilo: activado/u);
  assert.match(salida, /hoy 17:00/u);
  assert.match(salida, /- añade el buscador\nArchivos tocados: src\/buscador\.js\nEspera tu respuesta: ¿Lo publico\?/u);
  const json = JSON.parse((await e.orden(['--json'])).salida);
  assert.deepEqual(json.activo, { hilo: true, aviso: true, freno: true });
  assert.equal(json.ultimo.sesion, 's1');
});

test('sin nada guardado lo dice, y una opción desconocida da el uso', async (t) => {
  const e = await escenario(t);
  assert.match((await e.orden([])).salida, /No hay ninguna sesión guardada/u);
  for (const argv of [['--activar'], ['--activar', 'todo'], ['--borrar', 'x'], ['x']]) assert.equal((await e.orden(argv)).codigo, 2, argv.join(' '));
});

test('cada parte se apaga y se enciende sin tocar las demás preferencias', async (t) => {
  const e = await escenario(t);
  assert.match((await e.orden(['--desactivar', 'freno'])).salida, /freno: desactivado/u);
  assert.deepEqual(leerPreferencias(e), { ahorro: false, freno: false });
  await e.orden(['--desactivar', 'hilo']);
  await e.orden(['--activar', 'freno']);
  assert.deepEqual(leerPreferencias(e), { ahorro: false, hilo: false });
});

test('--borrar quita las sesiones de este proyecto y solo de este', async (t) => {
  const e = await escenario(t);
  const otro = path.join(path.dirname(e.proyecto), 'otro');
  await e.guardar(e.hilo('s1'));
  await e.guardar(e.hilo('s2'));
  await e.guardar(e.hilo('s3', otro));
  await fs.writeFile(path.join(e.carpeta(e.proyecto), 'apuntes de la persona.txt'), 'x');
  assert.match((await e.orden(['--borrar'])).salida, /: 2\./u);
  assert.deepEqual(await fs.readdir(e.carpeta(e.proyecto)), ['apuntes de la persona.txt']);
  assert.deepEqual(await fs.readdir(e.carpeta(otro)), ['s3.json']);
});

test('Codex empieza sabiendo qué se pidió; al retomar, en una revisión o apagado, no', async (t) => {
  const e = await escenario(t);
  await e.guardar(e.hilo('s1'));
  const nota = await e.codex();
  assert.match(nota, /última sesión de Claude Code en este proyecto/u);
  assert.match(nota, /«añade el buscador»/u);
  for (const otra of [e.codex(e.proyecto, { source: 'resume' }), e.codex(e.proyecto, {}, { NEXAKIT_FABRICA_REVISION: '1' })]) assert.doesNotMatch(await otra, /añade el buscador/u);
  await e.orden(['--desactivar', 'hilo']);
  assert.doesNotMatch(await e.codex(), /añade el buscador/u);
});

test('Antigravity sabe que hay un hilo, por la carpeta que abre', async (t) => {
  const e = await escenario(t);
  await e.guardar(e.hilo('s1'));
  const empezar = async (mas) =>
    (await runAntigravityHook({ hookEventName: 'SessionStart', ...mas }, { homeDirectory: e.homeDirectory, now: AHORA })).injectSteps[0].systemMessage.systemMessage;
  // Su único canal es un mensaje de sistema: se le dice que existe, sin meter ahí texto guardado.
  assert.match(await empezar({ workspacePaths: [e.proyecto] }), /nexakit sesion/u);
  assert.doesNotMatch(await empezar({ workspacePaths: [e.proyecto] }), /añade el buscador/u);
  assert.doesNotMatch(await empezar({}), /nexakit sesion/u);
});

test('--borrar olvida también lo que se veía desde una carpeta de más arriba', async (t) => {
  const e = await escenario(t);
  const arriba = path.dirname(e.proyecto);
  await e.guardar(conArchivo(e.hilo('s1', arriba), path.join(e.proyecto, 'a.js')));
  await e.guardar(conArchivo(conArchivo(e.hilo('s2', arriba, 'cosas de otro'), path.join(e.proyecto, 'a.js')), path.join(arriba, 'otro', 'b.js')));
  assert.match((await e.orden([])).salida, /abierta en .*trabajo[\s\S]*añade el buscador/u);
  assert.match((await e.orden(['--borrar'])).salida, /: 1\./u);
  assert.match((await e.orden([])).salida, /No hay ninguna/u);
  assert.deepEqual(await fs.readdir(e.carpeta(arriba)), ['s2.json']);
});

test('si no se puede borrar, lo dice sin romperse', async (t) => {
  const e = await escenario(t);
  await e.guardar(e.hilo('s1'));
  t.mock.method(fs, 'rm', async () => { throw new Error('EPERM'); });
  const r = await e.orden(['--borrar']);
  assert.equal(r.codigo, 1);
  assert.match(r.error, /no se pudieron borrar las sesiones: EPERM/u);
  t.mock.restoreAll();
});

test('sin una carpeta absoluta no se da ningún hilo', async (t) => {
  const e = await escenario(t);
  await e.guardar(e.hilo('s1'));
  t.mock.method(process, 'cwd', () => e.proyecto);
  for (const cwd of ['', '.', undefined]) assert.doesNotMatch(await e.codex(cwd ?? null), /añade el buscador/u);
});

test('desde un worktree encuentra el hilo del árbol principal, y un encargo no lo recibe', async (t) => {
  const e = await escenario(t);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=p', '-c', 'user.email=p@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: e.proyecto, stdio: 'pipe' });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'x');
  await e.guardar(e.hilo('s1'));
  const copia = path.join(path.dirname(e.proyecto), 'copia');
  git('worktree', 'add', '-q', '--detach', copia);
  assert.match(await e.codex(copia), /añade el buscador/u);
  const encargo = path.join(e.homeDirectory, '.nexakit', 'encargos', 'x', 'repo');
  git('worktree', 'add', '-q', '--detach', encargo);
  assert.doesNotMatch(await e.codex(encargo), /añade el buscador/u);
});

test('una sesión abierta más arriba cuenta solo si tocó este proyecto', async (t) => {
  const e = await escenario(t);
  const arriba = path.dirname(e.proyecto);
  await e.guardar(e.hilo('s1', arriba));
  assert.match((await e.orden([])).salida, /No hay ninguna/u);
  await e.guardar(conArchivo(e.hilo('s1', arriba), path.join(e.proyecto, 'src', 'a.js')));
  assert.match((await e.orden([])).salida, /añade el buscador/u);
  await e.guardar(conArchivo(conArchivo(e.hilo('s1', arriba), path.join(e.proyecto, 'a.js')), path.join(arriba, 'otro', 'b.js')));
  assert.match((await e.orden([])).salida, /No hay ninguna/u);
});

test('un archivo roto, viejo o enlazado no se lee', async (t) => {
  const e = await escenario(t);
  const ajeno = path.join(e.homeDirectory, 'ajeno.json');
  await fs.writeFile(ajeno, JSON.stringify(e.hilo('s9')));
  await e.guardar({ ...e.hilo('s1'), fecha: AHORA - 15 * 24 * HORA });
  await fs.writeFile(path.join(e.carpeta(e.proyecto), 's2.json'), '{');
  await fs.link(ajeno, path.join(e.carpeta(e.proyecto), 's9.json'));
  assert.match((await e.orden([])).salida, /No hay ninguna/u);
});
