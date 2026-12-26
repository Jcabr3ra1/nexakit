import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MAYOR, PAQUETE, prueba, repo, temporales } from '../test-support/repo-medida.js';

// Lo que se dice de las pruebas tiene que ser verdad: cada caso daba una conclusión falsa.

const CON_PRETEST = (pretest) => JSON.stringify({ type: 'module', scripts: { pretest, test: 'node --test "test/*.test.js"' } });
const DOS_FLOJAS = { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.ok(m.mayor(30));'), 'test/b.test.js': prueba('assert.ok(m.mayor(40));') };

test('una preparación lenta no hace pasar por detectado lo que nadie comprueba', async () => {
  const r = repo({ ...MAYOR.antes, 'package.json': CON_PRETEST('node -e "setTimeout(()=>{},1500)"') }, DOS_FLOJAS);
  const m = await r.medir({ minimoMs: 500 });
  assert.deepEqual([m.sinCambio, m.probadas, m.huecos.length, m.nota], ['pasa', 1, 1, null]);
});

test('lo que para el compilador no cuenta como detectado por las pruebas', async () => {
  // Hace de compilador: no deja pasar `!(`.
  const compila = "node -e \"if (require('fs').readFileSync('src/a.js','utf8').includes('!(')) process.exit(1)\"";
  const codigo = 'export const f = (n) => {\n  if (n >= 18) return 1;\n  return 0;\n};\n';
  const m = await repo({ ...MAYOR.antes, 'package.json': CON_PRETEST(compila) }, { 'src/a.js': codigo, 'test/a.test.js': prueba('m.f(18);') }).medir();
  assert.deepEqual([m.probadas, m.huecos.length], [1, 1]);
});

test('si el proyecto enlaza sus propios paquetes desde el original, no saca conclusiones', async () => {
  const r = repo({ '.gitignore': 'node_modules\n', 'packages/lib/a.js': MAYOR.antes['src/a.js'] }, { 'packages/lib/a.js': MAYOR.codigo, 'test/a.test.js': "import * as m from 'lib/a.js';\nimport { test } from 'node:test';\ntest('x', () => { if (!m.mayor(18)) throw new Error('no'); });\n" });
  mkdirSync(path.join(r.raiz, 'node_modules'));
  symlinkSync(path.join(r.raiz, 'packages', 'lib'), path.join(r.raiz, 'node_modules', 'lib'), 'junction');
  const m = await r.medir();
  assert.deepEqual([m.sinCambio, m.probadas, m.huecos.length], ['no-medido', 0, 0]);
  assert.match(m.nota, /desde el original.*\(lib\)/u);
});

test('una prueba del cambio que no se puede pasar deja el resultado en duda', async () => {
  const dos = (paqueteWeb) => repo(
    { 'api/package.json': PAQUETE, 'web/package.json': paqueteWeb, 'api/src/a.js': MAYOR.antes['src/a.js'], 'web/src/b.js': MAYOR.antes['src/a.js'] },
    { 'api/src/a.js': MAYOR.codigo, 'web/src/b.js': MAYOR.codigo, 'api/test/a.test.js': prueba('assert.equal(m.mayor(30), true);'), 'web/test/b.test.js': prueba('assert.equal(m.mayor(18), true);', 'b') },
  );
  const rota = await dos(JSON.stringify({ type: 'module', scripts: { test: 'node correr.js' } })).medir();
  assert.deepEqual([rota.sinCambio, rota.huecos], ['no-medido', []]);
  assert.match(rota.nota, /web\/test\/b\.test\.js/u);
  const sin = await dos(JSON.stringify({ type: 'module' })).medir();
  assert.deepEqual([sin.sinCambio, sin.huecos], ['no-medido', []]);
  assert.match(sin.nota, /no ejecutan ninguna prueba: web\/test\/b\.test\.js/u);
});

test('consulta también las pruebas que llegan al código a través de otro módulo', async () => {
  const m = await repo(
    { ...MAYOR.antes, 'src/todo.js': "export * from './a.js';\n", 'test/api.test.js': prueba('assert.equal(m.mayor(30), true); if (m.mayor(18)) return; assert.equal(m.mayor(18.5), false);', 'todo') },
    { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(30), true);') },
  ).medir();
  assert.deepEqual([m.probadas, m.huecos], [1, []]);
  // `index` se busca por su ruta: hay muchos, y también se importan por el nombre de su carpeta.
  const i = await repo(
    { 'src/a.js': 'export const mayor = (n) => n > 17.5;\n', 'src/index.js': "export * from './a.js';\n", 'test/api.test.js': prueba('assert.equal(m.mayor(18), true);', 'index') },
    { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(30), true);') },
  ).medir();
  assert.deepEqual([i.probadas, i.huecos], [1, []]);
});

test('con la orden entera no importa cuántas pruebas nombren el archivo', async () => {
  const muchas = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`test/p${i}.test.js`, prueba('assert.equal(m.mayor(30), true);')]));
  const r = repo({ ...MAYOR.antes, ...muchas }, { 'src/a.js': MAYOR.codigo });
  const m = await r.medir({ orden: 'npm test' });
  assert.deepEqual([m.probadas, m.huecos.length, m.nota], [1, 1, null]);
});

test('reconoce el código de bolsa que se importa entre comillas o solo está en las dependencias', async () => {
  for (const extra of [{ 'src/b.js': "import * as x from 'ccxt';\n" }, { 'src/b.cjs': "const x = require('ccxt');\n" }, { 'src/b.js': 'x.createMarketBuyOrder(a);\n' }, { 'src/b.py': 'from binance.client import Client\n' }, { 'src/b.py': 'c.order_market_buy(symbol="X")\n' }, { 'requirements.txt': 'ccxt==4.0\n' }]) {
    const m = await repo({ ...MAYOR.antes, ...extra }, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(30), true);') }).medir();
    assert.deepEqual([m.probadas, /bolsa/u.test(m.nota)], [0, true], JSON.stringify(extra));
  }
});

test('de respaldo solo sirve una orden que ejecute pruebas', async () => {
  const r = repo({ ...MAYOR.antes, 'package.json': JSON.stringify({ type: 'module' }) }, { 'src/a.js': MAYOR.codigo });
  assert.equal((await r.medir({ respaldo: ['tsc -p .', 'npm run lint'] })).probadas, 0);
  assert.equal((await r.medir({ respaldo: ['node -e "" test'] })).probadas, 0, 'se llama test y no pasa ninguna');
  const con = repo({ ...MAYOR.antes, 'package.json': JSON.stringify({ type: 'module' }), 'suelta.js': prueba('assert.ok(m.mayor(30));').replace('../src', './src') }, { 'src/a.js': MAYOR.codigo });
  assert.equal((await con.medir({ respaldo: ['node --test suelta.js'] })).probadas, 1);
});

test('si las pruebas cambian el archivo por un enlace, no se escribe fuera de la copia', async () => {
  const fuera = mkdtempSync(path.join(tmpdir(), 'medir-fuera-'));
  temporales.push(fuera);
  writeFileSync(path.join(fuera, 'a.js'), MAYOR.codigo);
  const cuerpo = `fs.rmSync('src', { recursive: true }); fs.symlinkSync(${JSON.stringify(fuera)}, 'src', 'junction');`;
  const r = repo(MAYOR.antes, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': `import fs from 'node:fs';\n${prueba(cuerpo)}` });
  await assert.rejects(r.medir(), /no se puede medir|git checkout falló/u);
  assert.equal(readFileSync(path.join(fuera, 'a.js'), 'utf8'), MAYOR.codigo);
});

test('tampoco se escribe fuera si el enlace aparece durante una avería', async () => {
  const fuera = mkdtempSync(path.join(tmpdir(), 'medir-fuera-'));
  temporales.push(fuera);
  writeFileSync(path.join(fuera, 'a.js'), 'intacto');
  const cuerpo = `if (m.mayor(18) || !m.mayor(19)) return; if (!fs.readFileSync('src/a.js', 'utf8').includes('marca')) return; fs.rmSync('src', { recursive: true }); fs.symlinkSync(${JSON.stringify(fuera)}, 'src', 'junction');`;
  const r = repo(MAYOR.antes, { 'src/a.js': `${MAYOR.codigo}// marca\n`, 'test/a.test.js': `import fs from 'node:fs';\n${prueba(cuerpo)}` });
  await assert.rejects(r.medir(), /no se puede medir/u);
  assert.equal(readFileSync(path.join(fuera, 'a.js'), 'utf8'), 'intacto');
});

test('si la orden entera del proyecto no pasa la prueba del cambio, no se saca ninguna conclusión de ella', async () => {
  const con = (test) => repo(
    { ...MAYOR.antes, 'package.json': JSON.stringify({ type: 'module', scripts: { test } }), 'viejas/uno.test.js': prueba('assert.ok(m.mayor(30));'), 'todas.js': "import './test/a.test.js';\n" },
    { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(18), true);') },
  ).medir();
  const no = await con('node --test viejas/uno.test.js');
  assert.deepEqual([no.sinCambio, no.huecos], ['no-medido', []]);
  assert.match(no.nota, /No consta que la orden del proyecto pase: test\/a\.test\.js/u);
  const si = await con('node todas.js');
  assert.deepEqual([si.sinCambio, si.probadas, si.huecos.length], ['falla', 1, 0]);
});

test('si sin el cambio, o con una avería, no queda ninguna prueba, no se da por pasada', async () => {
  const cuerpo = "import { test } from 'node:test';\nimport * as m from '../src/a.js';\nif (m.mayor(18)) test('x', () => {});\n";
  const m = await repo({ ...MAYOR.antes, 'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node correr.js' } }), 'correr.js': "import { mayor } from './src/a.js';\nimport './test/a.test.js';\nif (!mayor(18)) console.log('# tests 0');\n" }, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': cuerpo }).medir();
  assert.deepEqual([m.sinCambio, m.huecos], ['no-medido', []]);
});

test('un enlace roto entre las dependencias no impide medir', async () => {
  const r = repo({ ...MAYOR.antes, '.gitignore': 'node_modules\n' }, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(18), true);') });
  mkdirSync(path.join(r.raiz, 'node_modules'));
  symlinkSync(path.join(r.raiz, 'borrada'), path.join(r.raiz, 'node_modules', 'viejo'), 'junction');
  const antes = process.cwd();
  // La orden se lanza desde el repo.
  process.chdir(r.raiz);
  try {
    assert.equal((await r.medir()).probadas, 1);
  } finally {
    process.chdir(antes);
  }
});

test('con el paquete de Python instalado en modo editable en otro entorno, no saca conclusiones', async () => {
  const r = repo({ 'src/a.py': 'def mayor(n):\n    return n > 18\n' }, { 'src/a.py': 'def mayor(n):\n    return n >= 18\n', 'tests/test_a.py': 'def test_x():\n    pass\n' });
  const usuario = mkdtempSync(path.join(tmpdir(), 'medir-python-'));
  temporales.push(usuario);
  process.env.PYTHONUSERBASE = usuario;
  try {
    const sitio = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import site; print(site.getusersitepackages())'], { encoding: 'utf8' }).trim();
    mkdirSync(sitio, { recursive: true });
    writeFileSync(path.join(sitio, '__editable__.paq.pth'), path.join(r.raiz, 'src'));
    const m = await r.medir({ orden: 'node -e 0' });
    assert.deepEqual([m.sinCambio, m.probadas], ['no-medido', 0]);
    assert.match(m.nota, /desde el original.*__editable__\.paq\.pth/u);
  } finally {
    delete process.env.PYTHONUSERBASE;
  }
});

test('si no se estropea nada, dice por qué', async () => {
  const peligro = await repo(MAYOR.antes, { 'src/a.js': 'export const f = (n) => {\n  if (n >= 18) rmSync(n);\n};\n', 'test/a.test.js': prueba('') }).medir();
  assert.deepEqual([peligro.probadas, /no se estropean.*: 1/u.test(peligro.nota)], [0, true], peligro.nota);
  const compila = "node -e \"if (!require('fs').readFileSync('src/a.js','utf8').includes('n >= 18')) process.exit(1)\"";
  const nada = await repo({ 'package.json': CON_PRETEST(compila) }, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('') }).medir();
  assert.match(nada.nota, /deja de compilar/u);
});
