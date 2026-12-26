import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gitConfigGlobalVacio } from '../test-support/git-aislado.js';
import { aplicarCambios, comprobarHuella, proponer as proponerReal } from '../dist/fabrica/enrutador.js';
import { actualizar, evidenciaVacia, guardar } from '../dist/fabrica/evidencia.js';
import { guardarPreferencias } from '../dist/fabrica/preferencias.js';

process.env.GIT_CONFIG_GLOBAL = gitConfigGlobalVacio;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 'Prueba';
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = 'prueba@example.com';

const temporales = [];
test.after(() => {
  for (const dir of temporales) rmSync(dir, { recursive: true, force: true });
});
const temporal = (nombre) => {
  const dir = mkdtempSync(path.join(tmpdir(), nombre));
  temporales.push(dir);
  return dir;
};
const git = (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' }).trim();
function escribir(dir, ruta, contenido) {
  const destino = path.join(dir, ...ruta.split('/'));
  mkdirSync(path.dirname(destino), { recursive: true });
  writeFileSync(destino, contenido);
}
const lineas = (n, prefijo = 'const v') => Array.from({ length: n }, (_, i) => `${prefijo}${i} = ${i};\n`).join('');

/** Repo con código, pruebas y documentos ya confirmados en `main`, en la rama `trabajo`. */
function crearRepo({ config } = {}) {
  const dir = temporal('fabrica-tamano-');
  git(dir, 'init', '-q');
  git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  escribir(dir, 'src/a.js', lineas(5));
  escribir(dir, 'src/viejo.js', lineas(60, 'const w'));
  escribir(dir, 'test/a.test.js', lineas(5));
  escribir(dir, 'docs/guia.md', 'guía\n');
  escribir(dir, 'package.json', '{}\n');
  if (config !== undefined) escribir(dir, '.nexakit/fabrica.json', JSON.stringify(config));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'trabajo');
  return dir;
}

const HOME = temporal('fabrica-tamano-home-');
const CATALOGOS = {
  codex: [
    { modelo: 'gpt-6.1-sol', esfuerzos: ['high', 'medium'] },
    { modelo: 'gpt-6.1-terra', esfuerzos: ['medium', 'low'] },
    { modelo: 'gpt-6-luna', esfuerzos: ['medium'] },
  ],
  antigravity: [
    { modelo: 'gemini-4-argon-high', esfuerzos: [] },
    { modelo: 'gemini-4-neon-high', esfuerzos: [] },
  ],
};
const proponer = (raiz, mas = {}) => proponerReal({ raiz, base: 'main', catalogos: CATALOGOS, home: HOME, ...mas });
const claves = (r) => r.estaciones.filter((e) => e.estado === 'propuesta').map((e) => (e.revisionDe ? `${e.estacion}-${e.revisionDe}` : e.estacion));
const esCorta = (r) => r.avisos.some((a) => /^Cambio pequeño/u.test(a));

async function conEvidencia(filas) {
  const home = temporal('fabrica-tamano-ev-');
  const ahora = new Date();
  let ev = evidenciaVacia(ahora);
  for (const [ia, modelo, esfuerzo, tokens] of filas) {
    ev = actualizar(ev, { ia, modelo, esfuerzo, estacion: 'codigo' }, { aciertos: 200, fallos: 1, tokens, segundos: 10, fuente: 'banco', ahora });
  }
  await guardar(home, ev, ahora);
  return home;
}

test('un cambio pequeño lleva a Claude y una sola revisión externa, y lo explica', async () => {
  const dir = crearRepo();
  escribir(dir, 'src/a.js', `${lineas(5)}const nuevo = 1;\n`);
  escribir(dir, 'test/a.test.js', lineas(90));
  escribir(dir, 'docs/guia.md', 'guía nueva\n');
  const r = await proponer(dir);
  assert.equal(claves(r).length, 2);
  assert.equal(claves(r)[0], 'codigo');
  assert.deepEqual(r.coste, { llamadasExternas: 1, subagentesClaude: 1 });
  assert.match(r.avisos[0], /^Cambio pequeño \(1 línea de código\).*--completa/u);
  assert.match(r.estaciones.find((e) => e.estacion === 'pruebas').motivo, /cambio pequeño/u);
  await comprobarHuella(r, dir);
});

test('la externa que queda es la más barata que basta', async () => {
  const dir = crearRepo();
  escribir(dir, 'src/a.js', `${lineas(5)}const nuevo = 1;\n`);
  const caraCodex = await conEvidencia([['codex', 'gpt-6.1-sol', 'high', 200_000], ['antigravity', 'gemini-4-neon-high', null, 80_000]]);
  assert.deepEqual(claves(await proponer(dir, { home: caraCodex })), ['codigo', 'codigo-antigravity']);
  const caraGemini = await conEvidencia([['codex', 'gpt-6.1-sol', 'high', 80_000], ['antigravity', 'gemini-4-neon-high', null, 200_000]]);
  assert.deepEqual(claves(await proponer(dir, { home: caraGemini })), ['codigo', 'codigo-codex']);
});

test('si toca hooks conserva seguridad y la otra revisión la hace otra IA', async () => {
  const dir = crearRepo();
  escribir(dir, 'src/hooks/x.js', 'export const x = 1;\n');
  const home = await conEvidencia([['codex', 'gpt-6.1-sol', 'high', 1_000], ['antigravity', 'gemini-4-neon-high', null, 200_000]]);
  const r = await proponer(dir, { home });
  assert.equal(r.estaciones.find((e) => e.estacion === 'seguridad').ia, 'codex');
  assert.deepEqual(claves(r), ['seguridad', 'codigo', 'codigo-antigravity']);
});

test('un cambio pequeño solo de documentos lleva a Claude y la estación de documentación', async () => {
  const dir = crearRepo();
  escribir(dir, 'docs/guia.md', 'guía nueva\n');
  assert.deepEqual(claves(await proponer(dir)), ['codigo', 'documentacion']);
  // Sin modelo para documentación, la externa es una revisión cruzada.
  const sinLuna = { ...CATALOGOS, codex: CATALOGOS.codex.slice(0, 2) };
  assert.equal((await proponer(dir, { catalogos: sinLuna })).coste.llamadasExternas, 1);
});

const completas = {
  'más de 40 líneas de código': (d) => escribir(d, 'src/a.js', lineas(46)),
  'un archivo nuevo de más de 40 líneas': (d) => escribir(d, 'src/nuevo.js', lineas(41)),
  'borrar mucho código': (d) => rmSync(path.join(d, 'src/viejo.js')),
  'un documento enorme': (d) => escribir(d, 'docs/guia.md', lineas(3000)),
  'dependencias': (d) => escribir(d, 'package.json', '{"dependencies":{"x":"1"}}\n'),
  'la CI': (d) => escribir(d, '.github/workflows/ci.yml', 'on: push\n'),
  'una ruta de permisos': (d) => escribir(d, 'src/permisos.js', 'export const x = 1;\n'),
  'una línea que habla de contraseñas': (d) => escribir(d, 'src/a.js', `${lineas(5)}const ok = password === guardada;\n`),
  'quitar una comprobación de sesión': (d) => {
    escribir(d, 'src/a.js', `${lineas(5)}if (!isAuthorized(u)) throw 1;\n`);
    git(d, 'commit', '-qam', 'x');
    git(d, 'branch', '-f', 'main');
    escribir(d, 'src/a.js', lineas(5));
  },
  'lanzar procesos': (d) => escribir(d, 'src/a.js', `${lineas(5)}execSync(orden);\n`),
  'borrar una prueba': (d) => rmSync(path.join(d, 'test/a.test.js')),
  'mover un archivo': (d) => {
    renameSync(path.join(d, 'src/viejo.js'), path.join(d, 'docs/viejo.md'));
    git(d, 'add', '-A');
  },
  'un binario': (d) => escribir(d, 'src/x.bin', Buffer.from([1, 0, 2])),
  'un binario ya seguido': (d) => {
    escribir(d, 'src/x.bin', Buffer.from([1, 0, 2]));
    git(d, 'add', '-A');
  },
};
for (const [caso, cambiar] of Object.entries(completas)) {
  test(`pasa por la revisión completa: ${caso}`, async () => {
    const dir = crearRepo();
    cambiar(dir);
    const r = await proponer(dir);
    assert.equal(esCorta(r), false);
    assert.ok(claves(r).includes('codigo-codex') && claves(r).includes('codigo-antigravity'), claves(r).join());
  });
}

test('las rutas críticas y calientes de la configuración pasan por la revisión completa', async () => {
  for (const config of [{ rutasCriticas: ['src/**'] }, { rutasCalientes: ['src/**'] }]) {
    const dir = crearRepo({ config });
    escribir(dir, 'src/a.js', `${lineas(5)}const nuevo = 1;\n`);
    assert.equal(esCorta(await proponer(dir)), false);
  }
});

test('se puede pedir la revisión completa', async () => {
  const dir = crearRepo();
  escribir(dir, 'src/a.js', `${lineas(5)}const nuevo = 1;\n`);
  const r = await proponer(dir, { completa: true });
  assert.deepEqual(claves(r), ['pruebas', 'codigo', 'codigo-codex', 'codigo-antigravity']);
  assert.equal(esCorta(r), false);
});

test('una estación que la configuración pide no se quita', async () => {
  const dir = crearRepo({ config: { estaciones: { pruebas: { activa: true } } } });
  escribir(dir, 'src/a.js', `${lineas(5)}const nuevo = 1;\n`);
  assert.ok(claves(await proponer(dir)).includes('pruebas'));
});

test('sin otra IA que revise el código no se recorta nada', async () => {
  const dir = crearRepo();
  escribir(dir, 'src/a.js', `${lineas(5)}const nuevo = 1;\n`);
  const home = temporal('fabrica-tamano-pref-');
  await guardarPreferencias(home, { revisionCruzada: false });
  const r = await proponer(dir, { home });
  assert.deepEqual(claves(r), ['pruebas', 'codigo']);
  assert.equal(esCorta(r), false);
});

test('los avisos de las estaciones quitadas no salen y se puede recuperar una', async () => {
  const dir = crearRepo();
  escribir(dir, 'src/a.js', `${lineas(5)}const nuevo = 1;\n`);
  const r = await proponer(dir);
  const quitada = r.estaciones.find((e) => e.revisionDe && e.estado === 'omitida').revisionDe;
  assert.equal(r.avisos.some((a) => a.startsWith('pruebas:') || a.startsWith(`codigo-${quitada}:`)), false);
  const [modelo, esfuerzo] = quitada === 'codex' ? ['gpt-6.1-sol', 'high'] : ['gemini-4-neon-high', undefined];
  const otra = aplicarCambios(r, [{ estacion: `codigo-${quitada}`, ia: quitada, modelo, ...(esfuerzo ? { esfuerzo } : {}) }]);
  assert.equal(otra.coste.llamadasExternas, 2);
});
