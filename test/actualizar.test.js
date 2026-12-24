import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { leerEstado, renovarIA, runActualizarCommand } from '../src/actualizar.js';
import { applyReviewInstructions, planReviewInstructions } from '../src/review-instructions.js';
import { leerPreferencias } from '../src/preferencias-globales.js';
import { planStableCommand, writeStableCommand } from '../src/stable-command.js';
import { readActualVersion } from '../src/stable-install.js';
import { setupToolkit } from '../src/toolkit-setup.js';
import { fakeNpm, writeFakeInstall } from '../test-support/fake-npm.js';

const RAIZ = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const ENLACE = process.platform === 'win32' ? 'junction' : 'dir';
const DIA = 24 * 60 * 60 * 1000;
const AHORA = Date.parse('2026-12-24T12:00:00Z');

async function casa(t) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'actualizar-')));
  t.after(() => fs.rm(home, { recursive: true, force: true, maxRetries: 5 }));
  await fs.mkdir(path.join(home, '.nexakit'));
  return home;
}
// ~/.nexakit/actual -> una versión instalada de mentira.
async function conVersion(t, version) {
  const home = await casa(t);
  const dir = path.join(home, '.nexakit', 'versiones', version);
  await writeFakeInstall(dir, { version });
  await fs.writeFile(path.join(dir, '.completa'), 'x');
  await fs.symlink(path.join(dir, 'node_modules', 'nexakit'), path.join(home, '.nexakit', 'actual'), ENLACE);
  return home;
}
function npmFalso(ultima, opciones = {}) {
  const instalar = fakeNpm({ version: ultima, ...opciones });
  const npm = async (args) => (args[0] === 'view' ? { status: 0, stdout: `${ultima}\n`, stderr: '' } : instalar(args));
  return Object.assign(npm, { instalar });
}
async function lanzar(home, argv = [], opciones = {}) {
  let salida = '', error = '';
  const codigo = await runActualizarCommand(argv, { out: (m) => { salida += m; }, err: (m) => { error += m; } }, {
    homeDirectory: home, environment: { PATH: '' }, now: AHORA, renovar: async () => ({ hecho: [], fallos: [] }), ...opciones,
  });
  return { codigo, salida, error };
}

test('instala la última versión, la deja activa y renueva las IA con ella', async (t) => {
  const home = await conVersion(t, '1.0.0');
  let alRenovar;
  const r = await lanzar(home, [], { runNpm: npmFalso('1.1.0'), renovar: async (h) => { alRenovar = await readActualVersion(h); return { hecho: ['lecciones'], fallos: [] }; } });
  assert.equal(r.codigo, 0, r.error);
  assert.equal(await readActualVersion(home), '1.1.0');
  assert.equal(alRenovar, '1.1.0');
  assert.match(r.salida, /de la 1\.0\.0 a la 1\.1\.0/u);
  assert.match(r.salida, /próxima sesión/u);
  assert.match(r.salida, /Renovado: lecciones/u);
  const e = await leerEstado(home);
  assert.deepEqual([e.de, e.version, e.fallo], ['1.0.0', '1.1.0', null]);
  assert.ok((await fs.stat(path.join(home, '.nexakit', 'versiones', '1.0.0'))).isDirectory(), 'la anterior sigue ahí para las sesiones abiertas');
});

test('con la última ya puesta no instala nada, y nunca baja de versión', async (t) => {
  for (const publicada of ['1.0.0', '0.9.0']) {
    const home = await conVersion(t, '1.0.0');
    const npm = npmFalso(publicada);
    const r = await lanzar(home, [], { runNpm: npm });
    assert.equal(r.codigo, 0);
    assert.match(r.salida, /Ya tienes la última versión de nexakit \(1\.0\.0\)/u);
    assert.deepEqual(npm.instalar.calls, []);
    assert.equal(await readActualVersion(home), '1.0.0');
  }
});

test('si npm falla o el paquete viene roto, sigue la versión anterior y lo dice', async (t) => {
  for (const opciones of [{ fail: true }, { broken: 'dependencia' }]) {
    const home = await conVersion(t, '1.0.0');
    const r = await lanzar(home, [], { runNpm: npmFalso('1.1.0', opciones) });
    assert.equal(r.codigo, 1);
    assert.match(r.error, /No se pudo actualizar/u);
    assert.equal(await readActualVersion(home), '1.0.0');
    assert.ok((await leerEstado(home)).fallo);
  }
  const home = await conVersion(t, '1.0.0');
  for (const stdout of ['', 'no-es-version', '2.0.0-beta.1'])
    assert.equal((await lanzar(home, [], { runNpm: async () => ({ status: 0, stdout, stderr: '' }) })).codigo, 1);
  const vacia = await casa(t);
  assert.match((await lanzar(vacia, [], { runNpm: npmFalso('1.1.0') })).error, /npx nexakit/u);
});

test('la automática viene apagada, y activada se lanza aparte una vez al día', async (t) => {
  const home = await conVersion(t, '1.0.0');
  const lanzadas = [];
  const auto = (now = AHORA, ocupado = false) => lanzar(home, ['--auto'], { now, lanzarAparte: () => lanzadas.push(now), trabajoEnMarcha: async () => ocupado });
  assert.equal((await auto()).codigo, 0);
  assert.equal(lanzadas.length, 0);
  await lanzar(home, ['--activar']);
  assert.equal(leerPreferencias({ homeDirectory: home }).actualizar, true);
  const r = await auto();
  assert.deepEqual([r.codigo, r.salida, r.error], [0, '', '']);
  await auto(AHORA + 1000);
  assert.equal(lanzadas.length, 1);
  await auto(AHORA + DIA, true);
  assert.equal(lanzadas.length, 1, 'con trabajo en marcha se deja para la siguiente');
  await auto(AHORA + DIA);
  assert.equal(lanzadas.length, 2);
  await lanzar(home, ['--desactivar']);
  await auto(AHORA + 3 * DIA);
  assert.equal(lanzadas.length, 2);
});

test('un director en marcha cuenta como trabajo; uno terminado u olvidado, no', async (t) => {
  const home = await conVersion(t, '1.0.0');
  await lanzar(home, ['--activar']);
  const id = 'dir-20261224-1200-abcd', carpeta = path.join(home, '.nexakit', 'director', id);
  await fs.mkdir(carpeta, { recursive: true });
  const guardar = (fase, inicio = '2026-12-24T12:00:00Z') => fs.writeFile(path.join(carpeta, 'estado.json'), JSON.stringify({ id, tarea: 'x', fase, inicio, repo: '/r', ramaPartida: null, base: 'a', copia: '/c', rama: 'director/x', comprobaciones: [], piezas: [] }));
  let lanzadas = 0;
  const auto = (now = AHORA) => lanzar(home, ['--auto'], { now, lanzarAparte: () => { lanzadas++; } });
  await guardar('en-curso');
  await auto();
  assert.equal(lanzadas, 0);
  await guardar('terminado');
  await auto();
  assert.equal(lanzadas, 1);
  await guardar('en-curso', '2026-12-10T12:00:00Z');
  await auto(AHORA + DIA);
  assert.equal(lanzadas, 2);
});

test('renovar solo toca lo que nexakit ya tenía: ni una IA nueva, ni un mod que no estaba, ni un texto editado', async (t) => {
  const home = await casa(t);
  await fs.symlink(RAIZ, path.join(home, '.nexakit', 'actual'), ENLACE);
  const environment = { PATH: '' };
  await setupToolkit({ agent: 'claude', apply: true, homeDirectory: home, toolkitRoot: RAIZ, environment });
  // Una skill que la versión anterior no traía: el registro no la conoce.
  const nueva = path.join(home, '.claude', 'skills', 'director');
  await fs.rm(nueva, { recursive: true });
  const registro = path.join(home, '.nexakit', 'instalaciones.json');
  const dato = JSON.parse(await fs.readFile(registro, 'utf8'));
  dato.entradas = dato.entradas.filter((e) => e.destino !== nueva);
  await fs.writeFile(registro, JSON.stringify(dato));
  // Instrucciones: un bloque de una versión anterior en Claude; en Codex, uno que la persona editó; en Antigravity, nada.
  const lock = { assertHeld: async () => {} };
  await applyReviewInstructions(await planReviewInstructions({ homeDirectory: home, agents: ['codex'] }), lock);
  const codex = path.join(home, '.codex', 'AGENTS.md'), claude = path.join(home, '.claude', 'CLAUDE.md');
  await fs.writeFile(codex, (await fs.readFile(codex, 'utf8')).replace('Método de trabajo', 'Mi método'));
  const editado = await fs.readFile(codex, 'utf8');
  await fs.writeFile(claude, `MIS REGLAS\n\n${(await fs.readFile(new URL('./fixtures/review-instructions-0.14.0.txt', import.meta.url), 'utf8')).trim()}\n`);

  const version = async (m) => JSON.parse(await fs.readFile(path.join(RAIZ, 'plugins', m, '.claude-plugin', 'plugin.json'), 'utf8')).version;
  // La orden apuntaba a la carpeta de una versión y con un node que ya no está.
  const orden = path.join(home, '.nexakit', process.platform === 'win32' ? 'nexakit.cmd' : 'nexakit');
  await writeStableCommand(await planStableCommand({ homeDirectory: home, nodePath: path.join(home, 'fnm_123', 'node'), toolkitRoot: path.join(home, '.nexakit', 'versiones', '0.1.0') }), lock);
  const ordenes = [];
  let modelo = '0.0.1';
  const runCommand = async (_programa, args) => {
    ordenes.push(args.join(' '));
    if (args[1] === 'update') modelo = '99.0.0';
    return { status: 0, stderr: '', stdout: args[1] === 'list' ? JSON.stringify([
      { id: 'nexakit-modelo@agent-toolkit', enabled: true, version: modelo },
      { id: 'nexakit-lecciones@agent-toolkit', enabled: true, version: await version('nexakit-lecciones') },
      { id: 'nexakit-ahorro@agent-toolkit', enabled: false, version: '0.0.1' },
    ]) : '' };
  };
  const r = await renovarIA({ homeDirectory: home, environment, runCommand });
  assert.deepEqual(r.fallos, []);
  assert.deepEqual(r.hecho, ['orden nexakit', 'skills base de Claude Code', 'reglas de trabajo', 'mod nexakit-modelo']);
  assert.equal(await fs.realpath(nueva), await fs.realpath(path.join(RAIZ, 'skills', 'director')));
  assert.ok(path.resolve(path.dirname(nueva), await fs.readlink(nueva)).startsWith(path.join(home, '.nexakit', 'actual')), 'enlaza a «actual», no a la carpeta de una versión');
  await assert.rejects(fs.access(path.join(home, '.agents')), { code: 'ENOENT' });
  await assert.rejects(fs.access(path.join(home, '.gemini')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(codex, 'utf8'), editado);
  const texto = await fs.readFile(claude, 'utf8');
  assert.ok(texto.startsWith('MIS REGLAS\n\n'));
  assert.match(texto, /skill director/u);
  assert.deepEqual(ordenes, ['plugin list --json', 'plugin marketplace update agent-toolkit', 'plugin update nexakit-modelo@agent-toolkit', 'plugin list --json']);
  assert.ok((await fs.readFile(orden, 'utf8')).includes(process.execPath));
  assert.deepEqual((await renovarIA({ homeDirectory: home, environment, runCommand: async () => ({ status: 0, stdout: '[]', stderr: '' }) })).hecho, [], 'repetir no cambia nada');
});

test('un mod que no se pudo actualizar queda dicho y no oculta lo demás', async (t) => {
  const home = await casa(t);
  await fs.symlink(RAIZ, path.join(home, '.nexakit', 'actual'), ENLACE);
  const runCommand = async (_p, args) => (args[1] === 'list'
    ? { status: 0, stdout: JSON.stringify([{ id: 'nexakit-modelo@agent-toolkit', enabled: true, version: '0.0.1' }]), stderr: '' }
    : estropeado(args));
  const renovar = () => renovarIA({ homeDirectory: home, environment: { PATH: '' }, runCommand });
  let estropeado = () => ({ status: 1, stdout: '', stderr: 'sin red' });
  assert.match((await renovar()).fallos.join(), /catálogo: sin red/u);
  estropeado = (args) => (args[1] === 'update' ? { status: 1, stdout: '', stderr: 'roto' } : { status: 0, stdout: '', stderr: '' });
  assert.match((await renovar()).fallos.join(), /mod nexakit-modelo: .*roto/u);
  estropeado = () => ({ status: 0, stdout: 'ya al día', stderr: '' });
  const r = await renovar();
  assert.deepEqual(r.hecho, []);
  assert.match(r.fallos.join(), /mod nexakit-modelo: sigue en la versión anterior/u);
});

test('la orden que apunta a un clon no se toca, y la que ya tiene un buen node lo conserva', async (t) => {
  const home = await casa(t);
  await fs.symlink(RAIZ, path.join(home, '.nexakit', 'actual'), ENLACE);
  const lock = { assertHeld: async () => {} };
  const opciones = { homeDirectory: home, environment: { PATH: path.join(home, 'otro-node') }, runCommand: async () => ({ status: 0, stdout: '[]', stderr: '' }) };
  for (const toolkitRoot of [path.join(home, 'mi-clon'), path.join(home, '.nexakit', 'actual')]) {
    const plan = await planStableCommand({ homeDirectory: home, nodePath: process.execPath, toolkitRoot });
    await writeStableCommand(plan, lock);
    assert.deepEqual((await renovarIA(opciones)).hecho, []);
    assert.equal(await fs.readFile(plan.path, 'utf8'), plan.content);
  }
});

test('en segundo plano, si empieza un trabajo durante la descarga, no cambia de versión', async (t) => {
  const home = await conVersion(t, '1.0.0');
  const r = await lanzar(home, ['--en-segundo-plano'], { runNpm: npmFalso('1.1.0'), trabajoEnMarcha: async () => true });
  assert.equal(r.codigo, 1);
  assert.equal(await readActualVersion(home), '1.0.0');
  assert.equal((await lanzar(home, [], { runNpm: npmFalso('1.1.0'), trabajoEnMarcha: async () => true })).codigo, 0, 'si la persona lo pide, se hace');
});

test('estado y argumentos', async (t) => {
  const home = await conVersion(t, '1.0.0');
  assert.deepEqual(JSON.parse((await lanzar(home, ['--estado', '--json'])).salida), { activa: false, version: '1.0.0' });
  assert.equal((await lanzar(home, ['--help'])).codigo, 0);
  for (const argv of [['x'], ['--json'], ['--activar', '--json'], ['--estado', '--json', 'x']]) assert.equal((await lanzar(home, argv)).codigo, 2);
});
