import { test } from 'node:test';
import assert from 'node:assert/strict';
import { averiasDe, elegirAverias } from '../dist/fabrica/pruebas/averias.js';

const todas = (texto) => new Set(texto.split('\n').map((_, i) => i + 1));
const aplicar = (texto, a) => texto.slice(0, a.desde) + a.nuevo + texto.slice(a.hasta);
const variantes = (ruta, texto) => averiasDe(ruta, texto, todas(texto)).map((a) => aplicar(texto, a));

test('estropea comparaciones, lógica, booleanos y condiciones de JavaScript', () => {
  assert.deepEqual(variantes('a.js', 'const x = a === b;'), ['const x = a !== b;']);
  assert.deepEqual(variantes('a.js', 'const x = a >= b;'), ['const x = a > b;']);
  assert.deepEqual(variantes('a.js', 'const x = a < b;'), ['const x = a <= b;']);
  assert.deepEqual(variantes('a.js', 'const x = a && b;'), ['const x = a || b;']);
  assert.deepEqual(variantes('a.js', 'const x = true;'), ['const x = false;']);
  assert.deepEqual(variantes('a.js', 'if (listo(a)) {\n}'), ['if (!(listo(a))) {\n}']);
  assert.deepEqual(variantes('a.js', 'guardar(a);'), [';']);
});

test('no toca textos, comentarios, expresiones regulares, flechas ni registros', () => {
  for (const linea of [
    'const x = "a && b === true";', "const x = 'a || b';", 'const x = `a && ${b} true`;', '// a && b', '/* a === b */',
    'const r = /a && true/u;', 'const f = (a) => a;', 'console.log(a);', 'import a from "b";', 'const n = a >>= 2;',
  ]) assert.deepEqual(variantes('a.js', linea), [], linea);
  // Lo que va dentro de `${}` sí es código.
  assert.deepEqual(variantes('a.js', 'const x = `a ${b === c} d`;'), ['const x = `a ${b !== c} d`;']);
});

test('una llamada que sigue la línea anterior no se quita', () => {
  assert.deepEqual(variantes('a.js', 'const x =\n  leer(a);'), []);
  assert.deepEqual(variantes('a.js', 'leer(a)\n  .luego(b);'), []);
});

test('en TypeScript, los tipos no se estropean', () => {
  assert.deepEqual(variantes('a.ts', 'interface A {\n  ok: true;\n}\ntype B = { ok: false } | true;\nlet c: true | null = null;'), []);
  assert.deepEqual(variantes('a.ts', 'const x: Map<string, true> = f(a === b);'), ['const x: Map<string, true> = f(a !== b);']);
  assert.deepEqual(variantes('a.ts', 'const ñandú: "sí" | true = a === "ñ";'), ['const ñandú: "sí" | true = a !== "ñ";']);
});

test('estropea Python sin romper su sintaxis', () => {
  assert.deepEqual(variantes('a.py', 'x = a == b'), ['x = a != b']);
  assert.deepEqual(variantes('a.py', 'x = a and b'), ['x = a or b']);
  assert.deepEqual(variantes('a.py', 'x = True'), ['x = False']);
  assert.deepEqual(variantes('a.py', 'if listo(a):\n    guardar(a)'), ['if not (listo(a)):\n    guardar(a)', 'if listo(a):\n    pass']);
  for (const linea of ['x = "a and b"', "'''a == b\nTrue'''", '# a == b', 'if __name__ == "__main__":', 'print(a)']) assert.deepEqual(variantes('a.py', linea), [], linea);
});

test('no toca lo que podría borrar o ejecutar algo de verdad', () => {
  assert.deepEqual(variantes('a.js', 'if (seguro) {\n  rmSync(ruta);\n}'), []);
  assert.deepEqual(variantes('a.py', 'if seguro:\n    shutil.rmtree(ruta)'), []);
  assert.deepEqual(variantes('a.js', 'const x = a === b;\nspawn(orden);'), []);
  assert.deepEqual(variantes('a.js', 'const x = RE.exec(a) === null;'), ['const x = RE.exec(a) !== null;']);
});

test('solo mira las líneas pedidas y los lenguajes que conoce', () => {
  assert.deepEqual(averiasDe('a.js', 'x = a === b;\ny = a === b;', new Set([2])).map((a) => a.linea), [2]);
  assert.deepEqual(averiasDe('a.go', 'x := a == b', new Set([1])), []);
});

test('elegir: una por línea, repartidas entre archivos, y siempre las mismas', () => {
  const uno = 'const x = a === b && c === d;\n'.repeat(30);
  const dos = 'const y = a === b;\n';
  const listas = [averiasDe('uno.js', uno, todas(uno)), averiasDe('dos.js', dos, todas(dos))];
  const elegidas = elegirAverias(listas, 20);
  assert.equal(elegidas.length, 20);
  assert.equal(new Set(elegidas.map((a) => `${a.archivo}:${a.linea}`)).size, 20);
  assert.ok(elegidas.some((a) => a.archivo === 'dos.js'));
  assert.deepEqual(elegirAverias(listas, 20), elegidas);
  // En un cambio pequeño sobra sitio: se prueban varias de la misma línea, después de una de cada.
  const pocas = elegirAverias([averiasDe('tres.js', 'const x = a >= b && c;\nconst y = a === b;', new Set([1, 2]))], 20);
  assert.deepEqual(pocas.map((a) => a.linea).slice(0, 2).sort(), [1, 2]);
  assert.equal(pocas.length, 3);
});
