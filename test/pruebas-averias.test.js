import { test } from 'node:test';
import assert from 'node:assert/strict';
import { averiasDe, elegirAverias, sintaxisValida } from '../dist/fabrica/pruebas/averias.js';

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
  // Una expresión regular tras `=>` o `+`: la comilla invertida que lleva dentro no abre ninguna plantilla.
  assert.deepEqual(variantes('a.js', 'const f = (s) => /`/.test(s);\nconst g = a === b;\nconst u = `dos si a === b`;').length, 1);
  assert.deepEqual(variantes('a.js', 'const f = (s) => /a||b === c/.test(s);'), []);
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
  for (const orden of ['os.remove(ruta)', 'Pedido.objects.filter(x=1).delete()', 'servidor.sendmail(a, b, c)', 'requests.post(url)', 'cursor.execute("DELETE FROM pedidos")']) {
    assert.deepEqual(variantes('a.py', `def f(ruta, si):\n    if si:\n        ${orden}`), [], orden);
  }
  for (const orden of ['await fs.remove(ruta);', 'await db.user.deleteMany({});', 'await fetch(url);']) assert.deepEqual(variantes('a.js', `async function f(si) {\n  if (si) {\n    ${orden}\n  }\n}`), [], orden);
  assert.equal(variantes('a.js', 'function f(res, a) {\n  if (a) {\n    res.send(1);\n  }\n}').length > 0, true, 'contestar a una petición no envía nada fuera');
});

test('nada de una función que borra se toca, aunque el borrado quede lejos; las demás sí', () => {
  const lejos = (cabecera) => `${cabecera} {\n    if (!seguro) return;\n${'    x += 1;\n'.repeat(12)}    rmSync(ruta);\n  }`;
  assert.deepEqual(variantes('a.js', lejos('function f(seguro, ruta)')), []);
  assert.deepEqual(variantes('a.js', `${lejos('function f(seguro, ruta)').replace(/ {2}\}$/u, '}')}\n\n\n\n\n\n\nconst y = a === b;`), [`${lejos('function f(seguro, ruta)').replace(/ {2}\}$/u, '}')}\n\n\n\n\n\n\nconst y = a !== b;`]);
  const clase = `class A {\n  ${lejos('borra(seguro, ruta)')}\n\n\n\n\n\n\n  igual(a, b) {\n    return a === b;\n  }\n}`;
  assert.deepEqual(variantes('a.js', clase), [clase.replace('===', '!==')], 'en una clase, por métodos');
  // El texto de una plantilla pegado al margen no parte la función en dos.
  assert.deepEqual(variantes('a.js', `function f(seguro) {\n  if (!seguro) return;\n  const t = \`\nhola\n\`;\n${'  x += 1;\n'.repeat(8)}  rmSync(t);\n}`), []);
});

test('ejecutar órdenes o pisar archivos también es peligroso, se escriba como se escriba', () => {
  for (const [ruta, texto] of [
    ['a.js', "import * as cp from 'node:child_process';\nexport function f(si) {\n  if (si) cp.exec(orden);\n}"],
    ['a.js', "import { $ } from 'zx';\nexport async function f(si) {\n  if (si) await $`rm -rf ${d}`;\n}"],
    ['a.py', 'from subprocess import run\ndef f(si):\n    if si:\n        run(["x"])'],
    ['a.js', "export function f(ruta) {\n  if (existe(ruta)) return;\n  fs.writeFileSync(ruta, '');\n}"],
    ['a.py', "def f(ruta):\n    if existe(ruta):\n        return\n    open(ruta, 'w').close()"],
    // Un `else` pegado al margen es del mismo `if`.
    ['a.py', `if dry:\n${'    x = 1\n'.repeat(7)}else:\n    os.remove(ruta)`],
    ['a.js', `if (dry) {\n${'  x = 1;\n'.repeat(7)}}\nelse {\n  rmSync(r);\n}`],
  ]) {
    const protegidas = new Set();
    assert.deepEqual(averiasDe(ruta, texto, todas(texto), protegidas), [], texto);
    assert.ok(protegidas.size > 0, 'se cuentan para decirlo');
  }
});

test('una avería que deja de ser código se descarta', async () => {
  const vale = (ruta, antes, ahora) => sintaxisValida(ruta, antes, ahora, process.platform === 'win32' ? 'python' : 'python3');
  assert.equal(await vale('a.js', 'foo(a)\n* 3;', ';\n* 3;'), false);
  assert.equal(await vale('a.js', 'foo(a);', ';'), true);
  assert.equal(await vale('a.ts', 'enum A { B }\nfoo(a as X);', 'enum A { B }\n;'), true, 'un enum es correcto');
  assert.equal(await vale('a.ts', 'enum A { B }\nfoo(a);', 'enum A { B }\n* 3;'), false);
  assert.equal(await vale('a.py', 'z = (\n  g(a) +\n  g(b)\n)', 'z = (\n  g(a) +\n  pass\n)'), false);
  assert.equal(await vale('a.py', 'g(a)', 'pass'), true);
  // Con JSX no se puede comprobar: solo salen cambios que no lo rompen.
  assert.deepEqual(variantes('a.jsx', 'const x = a === b;\nguardar(a);\nconst y = <b\n  id="z" > hola</b>;').length, 1);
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
