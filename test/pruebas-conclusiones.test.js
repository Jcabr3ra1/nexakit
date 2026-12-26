import { test } from 'node:test';
import assert from 'node:assert/strict';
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
});

test('con la orden entera no importa cuántas pruebas nombren el archivo', async () => {
  const muchas = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`test/p${i}.test.js`, prueba('assert.equal(m.mayor(30), true);')]));
  const r = repo({ ...MAYOR.antes, ...muchas }, { 'src/a.js': MAYOR.codigo });
  const m = await r.medir({ orden: 'npm test' });
  assert.deepEqual([m.probadas, m.huecos.length, m.nota], [1, 1, null]);
});

test('reconoce el código de bolsa que se importa entre comillas o solo está en las dependencias', async () => {
  for (const extra of [{ 'src/b.js': "import * as x from 'ccxt';\n" }, { 'src/b.cjs': "const x = require('ccxt');\n" }, { 'src/b.js': 'x.createMarketBuyOrder(a);\n' }, { 'requirements.txt': 'ccxt==4.0\n' }]) {
    const m = await repo({ ...MAYOR.antes, ...extra }, { 'src/a.js': MAYOR.codigo, 'test/a.test.js': prueba('assert.equal(m.mayor(30), true);') }).medir();
    assert.deepEqual([m.probadas, /bolsa/u.test(m.nota)], [0, true], JSON.stringify(extra));
  }
});

test('de respaldo solo sirve una orden que ejecute pruebas', async () => {
  const r = repo({ ...MAYOR.antes, 'package.json': JSON.stringify({ type: 'module' }) }, { 'src/a.js': MAYOR.codigo });
  assert.equal((await r.medir({ respaldo: ['tsc -p .', 'npm run lint'] })).probadas, 0);
  assert.equal((await r.medir({ respaldo: ['node -e "" test'] })).probadas, 1);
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
