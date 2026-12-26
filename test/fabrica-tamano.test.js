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

test('un cambio pequeño solo de pruebas conserva la estación de pruebas', async () => {
  const dir = crearRepo();
  escribir(dir, 'test/a.test.js', lineas(20));
  assert.deepEqual(claves(await proponer(dir)), ['pruebas', 'codigo']);
});

test('con pruebas y documentos a la vez, la externa es una revisión general', async () => {
  const dir = crearRepo();
  escribir(dir, 'test/a.test.js', lineas(8));
  escribir(dir, 'docs/guia.md', lineas(100));
  const quedan = claves(await proponer(dir));
  assert.equal(quedan.length, 2);
  assert.match(quedan[1], /^codigo-/u);
});

test('si documentación la lleva Claude, se queda una externa que mire el cambio', async () => {
  const dir = crearRepo({ config: { estaciones: { documentacion: { ia: 'claude', modelo: 'revisor-de-calidad' } } } });
  escribir(dir, 'docs/guia.md', 'guía nueva\n');
  assert.equal((await proponer(dir)).coste.llamadasExternas, 1);
});

test('las instrucciones de una IA cuentan como código, no como un documento', async () => {
  const dir = crearRepo();
  escribir(dir, 'CLAUDE.md', 'Responde breve.\n');
  const r = await proponer(dir);
  assert.match(r.avisos[0], /1 línea de código/u);
  assert.ok(claves(r).some((c) => c.startsWith('codigo-')), claves(r).join());
});

/** Cambia una línea de código: `antes` está en la base y `despues` en el cambio. */
const linea = (antes, despues) => (d) => {
  escribir(d, 'src/x.js', lineas(3) + antes);
  confirmarEnBase(d);
  escribir(d, 'src/x.js', lineas(3) + despues);
};
function confirmarEnBase(d) {
  git(d, 'add', '-A');
  git(d, 'commit', '-qm', 'base');
  git(d, 'branch', '-f', 'main');
}

test('un cambio pequeño corriente no se confunde con uno delicado', async () => {
  for (const despues of ['const total = suma(a, b);\n', '// Author: equipo\n', 'lista.sort((a, b) => a.orden - b.orden);\n', 'const clave = nombre.trim();\n']) {
    const dir = crearRepo();
    linea('', despues)(dir);
    assert.equal(esCorta(await proponer(dir)), true, despues);
  }
});

const completas = {
  'quitar requireAuth': linea("app.get('/x', requireAuth, h);\n", "app.get('/x', h);\n"),
  'GITHUB_TOKEN': linea('', 'enviar(process.env.GITHUB_TOKEN);\n'),
  'accessToken': linea('', 'log(accessToken);\n'),
  'API_KEY': linea('', "const API_KEY = 'abc';\n"),
  'isAdmin': linea('if (!isAdmin(u)) return;\n', ''),
  'una cookie': linea('', 'res.cookie("sid", id, { httpOnly: false });\n'),
  'chmod': linea('', 'fs.chmodSync(p, 0o777);\n'),
  'una cabecera de CORS': linea('', "res.setHeader('Access-Control-Allow-Origin', '*');\n"),
  'TLS sin verificar': linea('', 'requests.get(u, verify=False)\n'),
  'subprocess': linea('', 'subprocess.run(cmd)\n'),
  'os.system': linea('', 'os.system(cmd)\n'),
  'rmtree': linea('', 'shutil.rmtree(ruta)\n'),
  'dropTable': linea('', "await knex.schema.dropTable('users');\n"),
  'drop_column': linea('', "op.drop_column('users', 'email')\n"),
  'deleteMany': linea('', 'await db.users.deleteMany({});\n'),
  'procesarPago': linea('', 'procesarPago(total * 100);\n'),
  'un cobro': linea('', 'stripe.charges.create({ amount });\n'),
  'un precio': linea('const precio = total;\n', 'const precio = total * 0.1;\n'),
  'una consulta SQL': linea('', "db.query('SELECT * FROM u WHERE id=' + id);\n"),
  'el cuerpo de una función delicada': (d) => {
    const cuerpo = (fin) => `function checkPassword(a, b) {\n${'  log(1);\n'.repeat(5)}  return ${fin};\n}\n`;
    escribir(d, 'src/u.js', cuerpo('a === b'));
    confirmarEnBase(d);
    escribir(d, 'src/u.js', cuerpo('true'));
  },
  'el cuerpo de un método delicado de una clase': (d) => {
    const cuerpo = (fin) => `class Servicio:\n    def check_password(self, a, b):\n${'        x = 1\n'.repeat(8)}        for i in a:\n            x = i\n        return ${fin}\n`;
    escribir(d, 'src/s.py', cuerpo('a == b'));
    confirmarEnBase(d);
    escribir(d, 'src/s.py', cuerpo('True'));
  },
  'el cuerpo de una función delicada dentro de otro bloque': (d) => {
    const cuerpo = (fin) => `export const rutas = {\n  borrarUsuario: async (id) => {\n${'    paso(1);\n'.repeat(8)}    lista.forEach((x) => {\n      paso(${fin});\n    });\n  },\n};\n`;
    escribir(d, 'src/r.js', cuerpo('2'));
    confirmarEnBase(d);
    escribir(d, 'src/r.js', cuerpo('3'));
  },
  'una consulta SQL en varias líneas': linea('', 'const q = `\n  SELECT id\n  FROM usuarios\n`;\n'),
  'una actualización con ORM': linea('', 'await prisma.user.update({ activo: false });\n'),
  'solo el filtro de una consulta': (d) => {
    const consulta = (n) => `const q = \`\n  SELECT id\n  FROM t\n  WHERE a = ${n}\n\`;\n`;
    escribir(d, 'src/q.js', consulta(1));
    confirmarEnBase(d);
    escribir(d, 'src/q.js', consulta(2));
  },
  'solo una condición de una consulta larga': (d) => {
    const consulta = (n) => `const q = \`\n  SELECT id\n  FROM t\n  WHERE a = 1\n  AND b = 2\n  AND c = ${n}\n\`;\n`;
    escribir(d, 'src/q.js', consulta(1));
    confirmarEnBase(d);
    escribir(d, 'src/q.js', consulta(2));
  },
  'un auxiliar de pruebas que ejecuta órdenes': (d) => escribir(d, 'test/ayuda.js', "execFile('x');\n"),
  'borrar una prueba de Go': (d) => {
    escribir(d, 'pkg/a_test.go', 'package a\n');
    confirmarEnBase(d);
    rmSync(path.join(d, 'pkg/a_test.go'));
  },
  'borrar una prueba de Python junto al código': (d) => {
    escribir(d, 'pkg/test_a.py', 'x = 1\n');
    confirmarEnBase(d);
    rmSync(path.join(d, 'pkg/test_a.py'));
  },
  'vaciar unas pruebas y ampliar otras': (d) => {
    escribir(d, 'test/b.test.js', lineas(3));
    confirmarEnBase(d);
    escribir(d, 'test/a.test.js', '\n');
    escribir(d, 'test/b.test.js', lineas(20));
  },
  'comentar las pruebas': (d) => escribir(d, 'test/a.test.js', lineas(5, '// const v')),
  'un archivo minificado de una línea': (d) => escribir(d, 'src/v.min.js', `${'a=1;'.repeat(400)}\n`),
  'muchas líneas separadas por retornos de carro': (d) => escribir(d, 'src/cr.js', 'a = 1;\r'.repeat(60)),
  'un enlace ya seguido que cambia de destino': (d) => {
    const enlace = (destino) => {
      escribir(d, 'destino.txt', destino);
      const objeto = git(d, 'hash-object', '-w', 'destino.txt');
      rmSync(path.join(d, 'destino.txt'));
      git(d, 'update-index', '--add', '--cacheinfo', `120000,${objeto},enlace`);
      escribir(d, 'enlace', destino);
    };
    git(d, 'config', 'core.symlinks', 'false');
    enlace('src/a.js');
    git(d, 'commit', '-qm', 'base');
    git(d, 'branch', '-f', 'main');
    enlace('../../fuera/x');
  },
  'un submódulo que cambia de commit': (d) => {
    const lib = path.join(d, 'lib');
    escribir(d, 'lib/a', '1');
    git(lib, 'init', '-q');
    git(lib, 'add', 'a');
    git(lib, 'commit', '-qm', '1');
    git(d, '-c', 'advice.addEmbeddedRepo=false', 'add', 'lib');
    confirmarEnBase(d);
    escribir(d, 'lib/a', '2');
    git(lib, 'commit', '-qam', '2');
  },
  'un binario entre las pruebas': (d) => escribir(d, 'test/x.bin', Buffer.from([1, 0, 2])),
  'un binario entre los documentos': (d) => escribir(d, 'docs/x.exe', Buffer.from([1, 0, 2])),
  'mover un archivo sin decírselo a git': (d) => renameSync(path.join(d, 'src/a.js'), path.join(d, 'src/b.js')),
  'vaciar las pruebas': (d) => escribir(d, 'test/a.test.js', '\n'),
  'saltarse una prueba': (d) => escribir(d, 'test/a.test.js', `${lineas(5)}test.skip('x', () => {});\n`),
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
const RUTAS_DELICADAS = [
  '.claude/agents/x.md', '.github/copilot-instructions.md', 'docs/.env', 'docs/deploy.sh', 'docs/package.json', 'test/package.json', 'test/.env',
  'compose.yaml', 'Jenkinsfile', 'azure-pipelines.yml', 'db/migrate/001.rb', 'alembic/versions/1.py', 'prisma/schema.prisma', 'db/schema.sql', 'Pipfile',
  'setup.py', 'pnpm-workspace.yaml', 'requirements/base.txt', 'app.csproj', 'pubspec.yaml', 'gradle/libs.versions.toml', 'infra/main.tf', 'deno.json',
  'robot/entrada.mq5', 'vite.config.ts', 'appsettings.json', 'tsconfig.json', 'config/production.json', 'src/config.json', 'Package.swift', 'build.sbt', 'x.gemspec',
];
for (const ruta of RUTAS_DELICADAS) completas[`la ruta ${ruta}`] = (d) => escribir(d, ruta, 'x: 1\n');
for (const [caso, cambiar] of Object.entries(completas)) {
  test(`pasa por la revisión completa: ${caso}`, async () => {
    const dir = crearRepo();
    cambiar(dir);
    const r = await proponer(dir);
    assert.equal(esCorta(r), false);
    assert.ok(claves(r).includes('codigo-codex') && claves(r).includes('codigo-antigravity'), claves(r).join());
  });
}

test('una variable de entorno de git no esconde lo delicado', async () => {
  const dir = crearRepo();
  escribir(dir, 'src/a.js', `${lineas(5)}execSync(orden);\n`);
  process.env.GIT_LITERAL_PATHSPECS = '1';
  try {
    assert.equal(esCorta(await proponer(dir)), false);
  } finally {
    delete process.env.GIT_LITERAL_PATHSPECS;
  }
});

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
