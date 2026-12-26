import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { esCodigo, esPrueba, ordenesPara } from '../dist/fabrica/pruebas/ordenes.js';

const temporales = [];
test.after(() => { for (const d of temporales) rmSync(d, { recursive: true, force: true }); });
function proyecto(archivos) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ordenes-'));
  temporales.push(dir);
  for (const [nombre, texto] of Object.entries(archivos)) {
    mkdirSync(path.dirname(path.join(dir, nombre)), { recursive: true });
    writeFileSync(path.join(dir, nombre), typeof texto === 'string' ? texto : JSON.stringify(texto));
  }
  return dir;
}
const con = (test, mas = {}) => proyecto({ 'package.json': { scripts: { test, ...mas } } });
const de = async (dir, ...archivos) => (await ordenesPara(dir, archivos)).map(({ carpeta, ordenes }) => ({ carpeta, ordenes }));

test('distingue pruebas y código', () => {
  for (const a of ['test/a.test.js', 'src/a.spec.tsx', 'tests/test_a.py', 'app/tests.py', 'a_test.py', 'src/__tests__/a.ts', 'src/__tests__/pagos/iva.js']) assert.equal(esPrueba(a), true, a);
  for (const a of ['src/a.js', 'src/contest.py', 'latest.ts']) { assert.equal(esPrueba(a), false, a); assert.equal(esCodigo(a), true, a); }
  for (const a of ['README.md', 'package.json', 'test/a.test.js', 'src/a.d.ts', 'src/__tests__/a.d.ts']) assert.equal(esCodigo(a), false, a);
  for (const a of ['src/__tests__/a.d.ts', 'src/__tests__/helpers/a.ts', 'src/__tests__/__mocks__/a.ts']) assert.equal(esPrueba(a), false, a);
});

test('acota las pruebas de node, vitest, jest y mocha a los archivos pedidos', async () => {
  assert.deepEqual(await de(con('node --test --import ./x.js "test/*.test.js"', { pretest: 'npm run build' }), 'test/a.test.js'), [{ carpeta: '', ordenes: ['npm run pretest', 'node --test --import ./x.js test/a.test.js'] }]);
  assert.deepEqual(await de(con('vitest --coverage'), 'src/a.test.ts', 'src/b.test.ts'), [{ carpeta: '', ordenes: ['vitest run src/a.test.ts src/b.test.ts'] }]);
  assert.deepEqual(await de(con('jest'), 'a.test.js'), [{ carpeta: '', ordenes: ['jest a.test.js'] }]);
  assert.deepEqual(await de(con('tsc -p . && mocha "test/**/*.js"'), 'test/a.test.js'), [{ carpeta: '', ordenes: ['tsc -p .', 'mocha test/a.test.js'] }]);
});

test('si no sabe acotar, usa la orden entera del proyecto', async () => {
  assert.deepEqual(await de(con('node pruebas.js'), 'test/a.test.js'), [{ carpeta: '', ordenes: ['npm test'] }]);
  assert.deepEqual(await de(con('node --test "dist/test/*.js"'), 'test/a.test.ts'), [{ carpeta: '', ordenes: ['npm test'] }]);
  assert.deepEqual(await de(con('node --test "unidad/*.js"'), 'test/a.test.js'), [{ carpeta: '', ordenes: ['npm test'] }]);
  assert.deepEqual(await de(con('jest'), 'raro $(x).test.js'), [{ carpeta: '', ordenes: ['npm test'] }]);
  assert.deepEqual(await de(proyecto({}), 'a.test.js'), []);
});

test('el valor de una opción no se confunde con los archivos de pruebas', async () => {
  const una = async (script) => (await de(con(script), 'test/a.test.js'))[0].ordenes.at(-1);
  assert.equal(await una('mocha --timeout 5000 "test/*.js"'), 'mocha --timeout 5000 test/a.test.js');
  assert.equal(await una('jest --env jsdom'), 'jest --env jsdom test/a.test.js');
  assert.equal(await una('node --test --test-concurrency 1 "test/*.test.js"'), 'node --test --test-concurrency 1 test/a.test.js');
  for (const rara of ['valor', './x.js', '"**/*.test.js"']) assert.equal(await una(`jest --rara ${rara}`), 'npm test', 'con una opción desconocida, la orden entera');
  assert.equal(await una('jest --setupFiles ./setup.js'), 'jest --setupFiles ./setup.js test/a.test.js');
  assert.equal(await una('vitest run -u "test/*.test.js"'), 'vitest run -u test/a.test.js');
  assert.equal(await una('mocha -c "test/*.js"'), 'mocha -c test/a.test.js');
});

test('lo que prepara va aparte de las pruebas, y lo que viene detrás no se ejecuta', async () => {
  const una = async (script) => (await de(con(script), 'test/a.test.js'))[0].ordenes;
  assert.deepEqual(await una('tsc && node --test && eslint .'), ['tsc', 'node --test test/a.test.js']);
  assert.deepEqual(await una('cd . && node --test'), ['cd . && node --test test/a.test.js']);
  assert.deepEqual(await una('cd paquete && node --test'), ['npm test'], 'tras cambiar de carpeta, las rutas ya no valen');
  assert.deepEqual(await una('servidor & node --test'), ['npm test']);
  assert.deepEqual(await una('vitest run unit && node --test'), ['npm test'], 'otras pruebas no son preparación');
});

test('no pasa pruebas que instalarían dependencias: la copia enlaza las de verdad', async () => {
  assert.deepEqual(await de(con('npm ci && node --test'), 'test/a.test.js'), []);
  assert.deepEqual(await de(con('node --test', { pretest: 'npm run listo', listo: 'pip install -r r.txt' }), 'test/a.test.js'), []);
  assert.deepEqual(await de(con('npm run a', { a: 'yarn b', b: 'node x.js', preb: 'npm run a && npm install' }), 'test/a.test.js'), [], 'aunque lo haga un script llamado por otro');
  for (const pretest of ['npm --prefix web ci', 'yarn && node x.js', 'pnpm -C web i', 'yarn --frozen-lockfile']) assert.deepEqual(await de(con('node --test', { pretest }), 'test/a.test.js'), [], pretest);
  for (const prueba of ['npm --silent run prepara && node --test', 'pnpm -s prepara && node --test', 'npm --prefix . run prepara && node --test', 'concurrently "npm run prepara" && node --test', '(npm run prepara) && node --test']) {
    assert.deepEqual(await de(con(prueba, { prepara: 'npm ci' }), 'test/a.test.js'), [], `${prueba}: con opciones delante también se sigue el script`);
  }
  assert.equal((await de(con('node --test', { pretest: 'yarn build && pnpm run x' }), 'test/a.test.js')).length, 1, 'llamar a un script no es instalar');
});

test('cada prueba corre en su proyecto', async () => {
  const dir = proyecto({
    'frontend/package.json': { scripts: { test: 'vitest run' } },
    'backend/manage.py': '', 'backend/citas/tests/test_a.py': '',
    'api/pyproject.toml': '[tool.pytest.ini_options]\n', 'api/tests/test_b.py': '',
  });
  const r = await de(dir, 'frontend/src/a.test.tsx', 'backend/citas/tests/test_a.py', 'api/tests/test_b.py');
  assert.deepEqual(r.map((t) => t.carpeta).sort(), ['api', 'backend', 'frontend']);
  assert.match(r.find((t) => t.carpeta === 'backend').ordenes[0], /python3? manage\.py test citas\.tests\.test_a$/u);
  assert.match(r.find((t) => t.carpeta === 'api').ordenes[0], /python3? -m pytest -q tests\/test_b\.py$/u);
});
