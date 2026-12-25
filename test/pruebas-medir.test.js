import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gitConfigGlobalVacio } from '../test-support/git-aislado.js';
import { ejecutarCliPruebas } from '../dist/fabrica/pruebas/cli.js';
import { lineasDeMedida, medirPruebas } from '../dist/fabrica/pruebas/medir.js';

process.env.GIT_CONFIG_GLOBAL = gitConfigGlobalVacio;
process.env.GIT_CONFIG_NOSYSTEM = '1';
const temporales = [];
test.after(() => { for (const d of temporales) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
const git = (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const PAQUETE = JSON.stringify({ type: 'module', scripts: { test: 'node --test "test/*.test.js"' } });
const prueba = (cuerpo, archivo = 'a') => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport * as m from '../src/${archivo}.js';\ntest('x', () => { ${cuerpo} });\n`;

/** Un repo con un commit de partida (`antes`) y otro con el cambio (`despues`; `null` borra). */
function repo(antes, despues) {
  const raiz = mkdtempSync(path.join(tmpdir(), 'medir-'));
  const carpeta = mkdtempSync(path.join(tmpdir(), 'medir-copias-'));
  temporales.push(raiz, carpeta);
  git(raiz, 'init', '-q', '-b', 'main');
  git(raiz, 'config', 'user.name', 'Prueba');
  git(raiz, 'config', 'user.email', 'prueba@example.com');
  const poner = (archivos) => {
    for (const [nombre, texto] of Object.entries(archivos)) {
      const ruta = path.join(raiz, nombre);
      mkdirSync(path.dirname(ruta), { recursive: true });
      if (texto === null) rmSync(ruta); else writeFileSync(ruta, texto);
    }
    git(raiz, 'add', '-A');
    git(raiz, 'commit', '-q', '-m', 'x');
  };
  poner({ 'package.json': PAQUETE, ...antes });
  const base = git(raiz, 'rev-parse', 'HEAD');
  git(raiz, 'switch', '-q', '-c', 'cambio');
  poner(despues);
  const medir = (extra = {}) => medirPruebas({ repo: raiz, base, commit: git(raiz, 'rev-parse', 'HEAD'), carpeta, ...extra });
  return { raiz, base, carpeta, medir };
}
const MAYOR = { antes: { 'src/a.js': 'export const mayor = (n) => n > 18;\n' }, codigo: 'export const mayor = (n) => n >= 18;\n' };

test('una prueba que protege el cambio falla sin él y detecta la avería', async () => {
  const r = repo(MAYOR.antes, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(18), true);') });
  const m = await r.medir();
  assert.equal(m.sinCambio, 'falla');
  assert.deepEqual([m.probadas, m.huecos], [1, []]);
  assert.deepEqual(readdirSync(r.carpeta), [], 'la copia se borra');
  assert.equal(git(r.raiz, 'status', '--porcelain'), '');
});

test('una prueba que pasa igual sin el cambio se señala, con la línea que nadie vigila', async () => {
  const r = repo(MAYOR.antes, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(30), true);') });
  const m = await r.medir();
  assert.equal(m.sinCambio, 'pasa');
  assert.deepEqual(m.huecos.map((h) => [h.archivo, h.linea, h.antes, h.ahora]), [['src/a.js', 1, 'export const mayor = (n) => n >= 18;', 'export const mayor = (n) => n > 18;']]);
  assert.match(lineasDeMedida(m).join('\n'), /pasan también sin el cambio[\s\S]*src\/a\.js:1/u);
});

test('un archivo borrado o nuevo también se quita y se repone', async () => {
  const r = repo({ 'src/viejo.js': 'export const x = 1;\n' }, { 'src/viejo.js': null, 'src/a.js': 'export const ok = () => true;\n', 'test/a.test.js': prueba('assert.equal(m.ok(), true);') });
  const m = await r.medir();
  assert.deepEqual([m.sinCambio, m.probadas, m.huecos.length], ['falla', 1, 0]);
});

test('una avería que detecta otra prueba del mismo código no cuenta como hueco', async () => {
  // La prueba que vigila `mayor(18)` ya estaba y no cambia: solo se encuentra porque nombra el archivo.
  const s = repo(
    { 'src/a.js': 'export const mayor = (n) => n > 17.5;\n', 'test/otra.test.js': prueba('assert.equal(m.mayor(18), true);') },
    { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(30), true);') },
  );
  const m = await s.medir();
  assert.deepEqual([m.probadas, m.huecos], [1, []]);
});

test('si las pruebas ya fallan sin tocar nada, lo dice y no saca conclusiones', async () => {
  const r = repo(MAYOR.antes, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.fail();') });
  const m = await r.medir();
  assert.deepEqual([m.sinCambio, m.probadas], ['no-medido', 0]);
  assert.match(m.nota, /no pasan/u);
});

test('una prueba que ya falla en este equipo no impide medir con las demás', async () => {
  const r = repo(MAYOR.antes, { 'src/a.js': MAYOR.codigo, 'test/mal.test.js': prueba('assert.fail();'), 'test/a.test.js': prueba('assert.equal(m.mayor(18), true);') });
  const m = await r.medir();
  assert.deepEqual([m.sinCambio, m.probadas, m.huecos.length], ['falla', 1, 0]);
  assert.match(m.nota, /mal\.test\.js/u);
});

test('sin código o sin pruebas en el cambio, lo dice', async () => {
  const doc = await repo({ 'a.md': 'x' }, { 'a.md': 'y' }).medir();
  assert.match(doc.nota, /no toca código/u);
  assert.deepEqual(lineasDeMedida(doc), []);
  const sin = await repo({ ...MAYOR.antes, 'test/a.test.js': prueba('assert.equal(m.mayor(30), true);') }, { 'src/a.js': MAYOR.codigo }).medir();
  assert.deepEqual([sin.sinCambio, sin.huecos.length], ['sin-pruebas', 1]);
  assert.match(lineasDeMedida(sin).join('\n'), /no trae pruebas/u);
});

test('en un proyecto que puede operar en bolsa no se estropea nada', async () => {
  const r = repo({ ...MAYOR.antes, 'src/broker.py': 'mt5.order_send(orden)\n' }, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(30), true);') });
  const m = await r.medir();
  assert.deepEqual([m.sinCambio, m.probadas], ['pasa', 0]);
  assert.match(m.nota, /órdenes de bolsa/u);
  // Nombrarlas en una prueba o en la documentación no convierte al proyecto en uno que opera.
  const solo = repo({ ...MAYOR.antes, 'LEEME.md': 'order_send(x)\n' }, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(18), true); /* order_send(x) */') });
  assert.equal((await solo.medir()).probadas, 1);
});

test('respeta el tiempo: con pruebas lentas prueba menos y lo cuenta', async () => {
  const lineas = Array.from({ length: 12 }, (_, i) => `export const f${i} = (n) => n >= ${i};`).join('\n');
  const r = repo(MAYOR.antes, { 'src/a.js': `${lineas}\n`, 'test/a.test.js': prueba('const t = Date.now() + 700; while (Date.now() < t); assert.ok(m.f0(1));') });
  const inicio = Date.now();
  const m = await r.medir({ tiempoMs: 5_000 });
  assert.ok(m.probadas < 12, `probó ${m.probadas}`);
  assert.equal(m.posibles, 12);
  assert.ok(Date.now() - inicio < 20_000);
});

test('una avería que deja las pruebas colgadas cuenta como detectada', async () => {
  const r = repo(
    { 'src/a.js': 'const fin = (i, n) => i > n;\n' },
    { 'src/a.js': 'const fin = (i, n) => i > n;\nexport const contar = (n) => {\n  let i = 0;\n  for (;;) {\n    if (fin(i, n)) break;\n    i += 1;\n  }\n  return i;\n};\n', 'test/a.test.js': prueba('assert.equal(m.contar(-1), 0);') },
  );
  const m = await r.medir({ tiempoMs: 60_000, minimoMs: 1_500 });
  assert.deepEqual([m.probadas, m.huecos.length], [1, 0]);
});

test('la orden: mide la rama contra main, avisa de lo que no tiene commit y no bloquea', async () => {
  const r = repo(MAYOR.antes, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(30), true);') });
  writeFileSync(path.join(r.raiz, 'suelto.txt'), 'x');
  const cli = async (...argv) => {
    let salida = ''; let err = '';
    const codigo = await ejecutarCliPruebas(argv, { out: (t) => { salida += t; }, err: (t) => { err += t; } }, { cwd: r.raiz });
    return { codigo, salida, err };
  };
  const normal = await cli();
  assert.equal(normal.codigo, 0, normal.err);
  assert.match(normal.salida, /sin commit/u);
  assert.match(normal.salida, /src\/a\.js:1/u);
  const json = await cli('--base', r.base, '--orden', 'node --test test/a.test.js', '--json');
  assert.equal(JSON.parse(json.salida).sinCambio, 'pasa');
  assert.equal((await cli('--tiempo', 'x')).codigo, 2);
  assert.equal((await cli('--orden', ' ')).codigo, 2);
  assert.equal((await cli('--base', 'no-existe')).codigo, 1);
  assert.equal((await cli('--help')).codigo, 0);
  assert.equal(existsSync(path.join(r.raiz, 'suelto.txt')), true);
  assert.equal(readFileSync(path.join(r.raiz, 'src/a.js'), 'utf8'), MAYOR.codigo);
});

test('desde un worktree usa las dependencias instaladas en el repo principal', async () => {
  const r = repo({ ...MAYOR.antes, '.gitignore': 'node_modules\n' }, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': `import 'dep';\n${prueba('assert.equal(m.mayor(18), true);')}` });
  mkdirSync(path.join(r.raiz, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(path.join(r.raiz, 'node_modules', 'dep', 'index.js'), '');
  const copia = path.join(r.carpeta, 'copia');
  git(r.raiz, 'worktree', 'add', '-q', '--detach', copia, 'cambio');
  const m = await medirPruebas({ repo: copia, base: r.base, commit: git(copia, 'rev-parse', 'HEAD'), carpeta: r.carpeta });
  assert.deepEqual([m.sinCambio, m.probadas, m.nota], ['falla', 1, null]);
});

test('si no se puede ni preparar las pruebas, dice qué orden falla, una sola vez', async () => {
  const r = repo({ ...MAYOR.antes, 'package.json': JSON.stringify({ type: 'module', scripts: { pretest: 'node no-existe.js', test: 'node --test "test/*.test.js"' } }) }, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba(''), 'test/b.test.js': prueba('') });
  const m = await r.medir();
  assert.equal(m.nota.match(/npm run pretest/gu).length, 1, m.nota);
  assert.match(m.nota, /test\/a\.test\.js, test\/b\.test\.js/u);
});

test('una prueba lentísima se aparta sin gastar el tiempo de las demás, y no se concluye lo que ella podría desmentir', async () => {
  const lenta = "import '../src/a.js';\nimport { test } from 'node:test';\ntest('x', async () => { await new Promise((r) => setTimeout(r, 60_000)); });\n";
  const con = (cuerpo) => repo(MAYOR.antes, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba(cuerpo), 'test/lenta.test.js': lenta });
  const bien = await con('assert.equal(m.mayor(18), true);').medir({ tiempoMs: 18_000 });
  assert.deepEqual([bien.sinCambio, bien.probadas, bien.huecos.length], ['falla', 1, 0]);
  assert.match(bien.nota, /tardan demasiado: test\/lenta\.test\.js/u);
  const mal = await con('assert.equal(m.mayor(30), true);').medir({ tiempoMs: 18_000 });
  // La que no se pudo pasar nombra ese archivo: quizá sí lo vigila, así que no se le llama hueco.
  assert.deepEqual([mal.sinCambio, mal.huecos, mal.dudosas], ['no-medido', [], 1]);
  assert.doesNotMatch(lineasDeMedida(mal).join('\n'), /Ninguna prueba se entera/u);
  assert.match(lineasDeMedida(mal).join('\n'), /0 de 1 detectadas[\s\S]*no se sabe/u);
});

test('la preparación se repite con cada avería, y no con cada archivo de pruebas', async () => {
  const registro = path.join(mkdtempSync(path.join(tmpdir(), 'medir-registro-')), 'veces');
  temporales.push(path.dirname(registro));
  const r = repo(
    { ...MAYOR.antes, 'package.json': JSON.stringify({ type: 'module', scripts: { pretest: `node -e "require('fs').appendFileSync(${JSON.stringify(registro).replaceAll('"', "'")},'x')"`, test: 'node --test "test/*.test.js"' } }) },
    { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(30), true);'), 'test/b.test.js': prueba('assert.equal(m.mayor(31), true);') },
  );
  const m = await r.medir();
  assert.deepEqual([m.sinCambio, m.probadas, m.huecos.length], ['pasa', 1, 1]);
  assert.equal(readFileSync(registro, 'utf8'), 'xxx', 'intacto, sin el cambio y con la avería');
});

test('un enlace versionado no se estropea: se escribiría en el archivo al que apunta', async () => {
  const fuera = path.join(mkdtempSync(path.join(tmpdir(), 'medir-fuera-')), 'real.js');
  temporales.push(path.dirname(fuera));
  writeFileSync(fuera, 'export const x = a === b;\n');
  const r = repo(MAYOR.antes, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(18), true);') });
  // Se apunta como enlace directamente en git: crear uno de verdad pide permisos en Windows.
  const objeto = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: r.raiz, input: fuera, encoding: 'utf8' }).trim();
  git(r.raiz, 'update-index', '--add', '--cacheinfo', `120000,${objeto},src/enlace.js`);
  git(r.raiz, 'commit', '-q', '-m', 'enlace');
  const m = await r.medir();
  assert.deepEqual([m.posibles, m.probadas], [1, 1]);
  assert.equal(readFileSync(fuera, 'utf8'), 'export const x = a === b;\n');
});

test('si las pruebas dejan restos y ya no pasan con el código intacto, lo avisa', async () => {
  const cuerpo = "if (fs.existsSync('resto')) throw new Error('resto'); if (!m.mayor(18)) { fs.writeFileSync('resto', ''); throw new Error('no'); }";
  const r = repo(MAYOR.antes, { 'src/a.js': `${MAYOR.codigo}export const y = (a) => a === 1;\n`, 'test/a.test.js': `import fs from 'node:fs';\n${prueba(cuerpo)}` });
  assert.match((await r.medir()).nota, /dejan restos/u);
});

test('si falta el programa que ejecuta las pruebas, lo dice en vez de darlas por rotas', async () => {
  const r = repo({ ...MAYOR.antes, 'package.json': JSON.stringify({ type: 'module', scripts: { test: 'vitest run' } }) }, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('') });
  assert.match((await r.medir()).nota, /falta el programa que las ejecuta \(«vitest run test\/a\.test\.js»\)/u);
});
