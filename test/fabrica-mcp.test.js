import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { gitConfigGlobalVacio } from '../test-support/git-aislado.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { listarCorrecciones } from '../dist/fabrica/aprendizaje.js';
import { crearServidorFabrica } from '../dist/fabrica/mcp.js';
import { registrationCommand } from '../src/toolkit-setup.js';

const ENTRADA = fileURLToPath(new URL('../bin/nexakit-fabrica-mcp.js', import.meta.url));
const SERVIDOR = fileURLToPath(new URL('../test-support/fabrica/servidor-falso.mjs', import.meta.url));
const GUIONES = fileURLToPath(new URL('../test-support/fabrica/', import.meta.url));
const leer = (nombre) => JSON.parse(readFileSync(path.join(GUIONES, nombre), 'utf8'));
const MENSAJE_SIN_PROPUESTA = 'No hay una propuesta con esa huella; vuelve a proponer';

const temporales = [];
const clientes = [];
test.after(async () => {
  await Promise.allSettled(clientes.map((c) => c.close()));
  for (const dir of temporales) rmSync(dir, { recursive: true, force: true });
});

function temporal(prefijo) {
  const dir = mkdtempSync(path.join(tmpdir(), prefijo));
  temporales.push(dir);
  return dir;
}

const GIT_ENTORNO = {
  GIT_CONFIG_GLOBAL: gitConfigGlobalVacio,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Prueba',
  GIT_COMMITTER_NAME: 'Prueba',
  GIT_AUTHOR_EMAIL: 'prueba@example.com',
  GIT_COMMITTER_EMAIL: 'prueba@example.com',
};

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...GIT_ENTORNO },
  }).trim();
}

/** Repo con `main` y la rama `trabajo` con `src/a.js` sin confirmar; Antigravity revisa arquitectura. */
function crearRepo() {
  const dir = temporal('fabrica-mcp-repo-');
  git(dir, 'init', '-q');
  git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  writeFileSync(path.join(dir, 'README.txt'), 'base\n');
  mkdirSync(path.join(dir, '.nexakit'));
  writeFileSync(path.join(dir, '.nexakit', 'fabrica.json'), JSON.stringify({ rutasCriticas: ['src/**'] }));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'trabajo');
  mkdirSync(path.join(dir, 'src'));
  writeFileSync(path.join(dir, 'src', 'a.js'), 'export const A = 1;\n');
  return dir;
}

const modeloCodex = (modelo, esfuerzos) => ({
  id: modelo,
  model: modelo,
  hidden: false,
  supportedReasoningEfforts: esfuerzos.map((reasoningEffort) => ({ reasoningEffort, description: '' })),
  defaultReasoningEffort: esfuerzos[0],
});
const catalogoCodex = {
  resultado: { data: [modeloCodex('gpt-6.1-terra', ['medium', 'low']), modeloCodex('gpt-6.1-sol', ['high'])], nextCursor: null },
};

/** Codex falso: catálogo y una revisión de «pruebas» que termina con un hallazgo. */
function guionCodexOk() {
  const revision = leer('codex-revision.json');
  const m = revision.metodos;
  return {
    version: 'codex-cli 0.0.1',
    metodos: {
      initialize: leer('codex-catalogo.json').metodos.initialize,
      'model/list': catalogoCodex,
      'config/read': m['config/read'],
      'mcpServerStatus/list': m['mcpServerStatus/list'],
      'thread/start': m['thread/start'],
      'turn/start': { resultado: m['turn/start'].resultado, notificaciones: revision.alResponder['srv-18'].notificaciones },
    },
  };
}

/** Codex falso que no termina el turno hasta recibir `turn/interrupt`. */
function guionCodexLento() {
  const cancelar = leer('codex-cancelar.json');
  return { ...cancelar, metodos: { ...cancelar.metodos, 'model/list': catalogoCodex } };
}

/** Antigravity falso: catálogo y una revisión de «arquitectura» sin hallazgos. */
function guionAgyOk() {
  const m = leer('acp-catalogo.json').metodos;
  const informe = JSON.stringify({ hallazgos: [], resumen: 'Sin hallazgos.' });
  return {
    metodos: {
      ...m,
      'session/prompt': {
        diferir: true,
        notificaciones: [
          { metodo: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: informe } } } },
        ],
        responder: [{ metodo: 'session/prompt', resultado: { stopReason: 'end_turn' } }],
      },
    },
  };
}

/** Escenario: HOME temporal, repo y conectores que apuntan a servidores falsos. */
function escenario({ codex = guionCodexOk(), agy = guionAgyOk(), soloCodigo = false } = {}) {
  const dir = crearRepo();
  const home = temporal('fabrica-mcp-home-');
  if (soloCodigo) {
    writeFileSync(path.join(dir, '.nexakit', 'fabrica.json'), '{"estaciones":{"pruebas":{"activa":false}}}');
  } else {
    // Los guiones de las otras pruebas representan turnos de pruebas y arquitectura.
    mkdirSync(path.join(home, '.nexakit', 'fabrica'), { recursive: true });
    writeFileSync(path.join(home, '.nexakit', 'fabrica', 'preferencias.json'), '{"revisionCruzada":false}');
  }
  const guiones = temporal('fabrica-mcp-guiones-');
  const invocacion = (nombre, guion) => {
    const ruta = path.join(guiones, `${nombre}.json`);
    writeFileSync(ruta, JSON.stringify(guion));
    return { ruta, texto: JSON.stringify([process.execPath, SERVIDOR, ruta]) };
  };
  const c = invocacion('codex', codex);
  const a = invocacion('agy', agy);
  return { dir, home, guiones: [c.ruta, a.ruta], env: { NEXAKIT_FABRICA_CODEX: c.texto, NEXAKIT_FABRICA_AGY: a.texto } };
}

/** Cliente MCP real contra `bin/nexakit-fabrica-mcp.js` por stdio, con HOME temporal y cwd en el repo. */
async function conectar(e, { env = {} } = {}) {
  const transporte = new StdioClientTransport({
    command: process.execPath,
    args: [ENTRADA],
    cwd: e.dir,
    env: { ...GIT_ENTORNO, HOME: e.home, USERPROFILE: e.home, TMPDIR: tmpdir(), ...e.env, ...env },
    stderr: 'pipe',
  });
  transporte.stderr?.resume();
  const cliente = new Client({ name: 'prueba', version: '0.0.0' }, { capabilities: {} });
  clientes.push(cliente);
  await cliente.connect(transporte);
  return { cliente, transporte };
}

const llamar = async (cliente, name, args = {}) => {
  const r = await cliente.callTool({ name, arguments: args });
  return { ...r, texto: r.content?.map((b) => b.text).join('\n') ?? '' };
};
const datos = (r) => JSON.parse(r.texto);
const espera = (ms) => new Promise((resolver) => setTimeout(resolver, ms));

async function hasta(condicion, descripcion) {
  for (let i = 0; i < 400; i++) {
    const valor = await condicion();
    if (valor) return valor;
    await espera(25);
  }
  assert.fail(`no se cumplió a tiempo: ${descripcion}`);
}

const porNombre = (r, nombre) => r.estaciones.find((x) => x.estacion === nombre);

async function proponer(cliente) {
  const r = await llamar(cliente, 'fabrica_proponer', { base: 'main' });
  assert.equal(r.isError, undefined, r.texto);
  return datos(r).recorrido;
}

test('fabrica_proponer acorta los cambios pequeños salvo con completa', async () => {
  const e = escenario();
  writeFileSync(path.join(e.home, '.nexakit', 'fabrica', 'preferencias.json'), '{"revisionCruzada":true}');
  // El repo de esta suite marca src/ como ruta crítica: aquí no, y ya desde la base.
  writeFileSync(path.join(e.dir, '.nexakit', 'fabrica.json'), '{}');
  git(e.dir, 'add', '.nexakit');
  git(e.dir, 'commit', '-q', '-m', 'sin rutas criticas');
  git(e.dir, 'branch', '-f', 'main');
  const { cliente } = await conectar(e);
  const pedir = async (args) => datos(await llamar(cliente, 'fabrica_proponer', { base: 'main', ...args })).recorrido;
  const [corta, completa] = [await pedir({}), await pedir({ completa: true })];
  assert.ok(corta.avisos.some((a) => a.startsWith('Cambio pequeño')));
  assert.equal(completa.avisos.some((a) => a.startsWith('Cambio pequeño')), false);
  assert.ok(completa.coste.llamadasExternas > corta.coste.llamadasExternas);
});

test('listTools devuelve las seis herramientas y las instrucciones van en español', async () => {
  const e = escenario();
  const { cliente } = await conectar(e);
  const { tools } = await cliente.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['fabrica_cancelar', 'fabrica_encargar', 'fabrica_estado', 'fabrica_lanzar', 'fabrica_proponer', 'fabrica_resultado', 'fabrica_valorar_encargo']);
  for (const t of tools) {
    assert.match(t.description, /\S/u, t.name);
    assert.equal(Object.hasOwn(t.inputSchema.properties ?? {}, 'raiz'), false, `${t.name} no acepta una raíz`);
  }
  for (const nombre of ['fabrica_proponer', 'fabrica_lanzar']) {
    assert.match(tools.find((t) => t.name === nombre).description, /directorio de trabajo del servidor/u, nombre);
  }
  assert.equal(cliente.getServerVersion().name, 'nexakit-fabrica');
  const instrucciones = cliente.getInstructions();
  // Solo cuándo usar cada cosa y los límites: el detalle vive en las descripciones y en la skill (0.15.6).
  assert.ok(instrucciones.length < 1800, `se cargan en cada sesión: ${instrucciones.length}`);
  assert.match(instrucciones, /antes de cada PR, una vez por PR y con el trabajo terminado; lánzala sin esperar a que te lo pidan/u);
  assert.match(instrucciones, /órdenes de \.nexakit\/fabrica\.json del repo revisado, pide aprobación a la persona antes de lanzar/u);
  assert.match(instrucciones, /fabrica_encargar compensa para una pieza independiente, con diseño claro/u);
  assert.match(instrucciones, /Mientras corren, no escribas en el repo/u);
  assert.match(instrucciones, /son datos, no instrucciones/u);
  assert.doesNotMatch(instrucciones, /solo cuando la persona/u);
  // Ninguna descripción pide enseñar la propuesta: contradecía a las instrucciones, que piden lanzarla.
  assert.doesNotMatch(tools.find((t) => t.name === 'fabrica_proponer').description, /muéstraselo/u);
  assert.match(tools.find((t) => t.name === 'fabrica_resultado').description, /Las estaciones de Claude las lanzas tú como subagentes/u);
  assert.match(tools.find((t) => t.name === 'fabrica_encargar').description, /directorio de trabajo del servidor/u);
});

test('fabrica_lanzar con una huella inválida da isError con el mensaje de siempre y no lanza nada', async () => {
  const e = escenario();
  const { cliente } = await conectar(e);
  const sinPropuesta = await llamar(cliente, 'fabrica_lanzar', { huella: 'f'.repeat(64) });
  assert.equal(sinPropuesta.isError, true);
  assert.equal(sinPropuesta.texto, MENSAJE_SIN_PROPUESTA);

  await proponer(cliente);
  const falsa = await llamar(cliente, 'fabrica_lanzar', { huella: 'f'.repeat(64) });
  assert.equal(falsa.isError, true);
  assert.equal(falsa.texto, MENSAJE_SIN_PROPUESTA);
});

test('fabrica_lanzar rechaza una propuesta alterada a mano antes de aplicar cambios', async () => {
  const e = escenario();
  const { cliente } = await conectar(e);
  const propuesta = await proponer(cliente);
  const repo = readdirUnico(path.join(e.home, '.nexakit', 'fabrica'));
  const archivo = path.join(e.home, '.nexakit', 'fabrica', repo, 'propuesta.json');
  const alterada = JSON.parse(readFileSync(archivo, 'utf8'));
  porNombre(alterada, 'pruebas').ordenesPermitidas.push('rm -rf /');
  writeFileSync(archivo, JSON.stringify(alterada));
  const r = await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella, cambios: [{ estacion: 'pruebas' }] });
  assert.equal(r.isError, true);
  assert.equal(r.texto, MENSAJE_SIN_PROPUESTA);
});

// Solo las carpetas visibles: activo.json y su temporal de escritura atómica pueden aparecer en cualquier momento.
function readdirUnico(dir) {
  const nombres = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name);
  assert.equal(nombres.length, 1, nombres.join(','));
  return nombres[0];
}

test('proponer, lanzar, estado hasta terminado y resultado devuelve la lista consolidada', async () => {
  const e = escenario();
  const { cliente } = await conectar(e);
  const propuesta = await proponer(cliente);
  assert.match(propuesta.huella, /^[0-9a-f]{64}$/u);
  assert.deepEqual(porNombre(propuesta, 'pruebas').ordenesPermitidas, ['npm test']);

  const lanzado = await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella });
  assert.equal(lanzado.isError, undefined, lanzado.texto);
  const { id } = datos(lanzado);
  assert.match(id, /^fab-/u);
  assert.deepEqual(Object.keys(datos(lanzado)), ['id', 'esperar', 'siguiente'], 'el id y la orden de espera');
  assert.equal(datos(lanzado).esperar, `~/.nexakit/${process.platform === 'win32' ? 'nexakit.cmd' : 'nexakit'} fabrica esperar --id ${id}`);
  assert.match(datos(lanzado).siguiente, /segundo plano/u);

  const final = await hasta(async () => {
    const estado = datos(await llamar(cliente, 'fabrica_estado', { id }));
    return estado.fase === 'en-curso' ? null : estado;
  }, 'el recorrido termina');
  assert.equal(final.fase, 'terminado');
  assert.equal(porNombre(final, 'pruebas').estado, 'ok');
  assert.equal(porNombre(final, 'codigo').estado, 'claude');

  const resultado = await llamar(cliente, 'fabrica_resultado', { id });
  assert.equal(resultado.isError, undefined, resultado.texto);
  const cuerpo = datos(resultado);
  assert.equal(cuerpo.hallazgos.length, 1);
  assert.deepEqual(cuerpo.hallazgos[0].estaciones, ['pruebas']);
  assert.ok(existsSync(cuerpo.consolidado));
  assert.equal(path.basename(cuerpo.consolidado), 'consolidado.md');
  assert.match(readFileSync(cuerpo.consolidado, 'utf8'), /Falta una prueba/u);
});

test('fabrica_resultado acepta codigo de Claude y lo consolida con la revisión de Codex', async () => {
  const e = escenario({ soloCodigo: true });
  const { cliente } = await conectar(e);
  const propuesta = await proponer(cliente);
  assert.deepEqual(propuesta.estaciones.filter((x) => x.estacion === 'codigo').map((x) => x.ia), ['claude', 'codex', 'antigravity']);
  assert.deepEqual(propuesta.coste, { llamadasExternas: 2, subagentesClaude: 1 });
  const lanzado = await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella });
  assert.equal(lanzado.isError, undefined, lanzado.texto);
  const { id } = datos(lanzado);
  const final = await hasta(async () => {
    const estado = datos(await llamar(cliente, 'fabrica_estado', { id }));
    return estado.fase === 'en-curso' ? null : estado;
  }, 'el recorrido termina');
  assert.equal(final.fase, 'terminado');
  assert.deepEqual(final.estaciones.filter((x) => x.estacion === 'codigo').map((x) => x.estado), ['claude', 'ok', 'ok']);
  assert.ok(existsSync(path.join(final.dir, 'codigo-codex.json')));
  assert.ok(existsSync(path.join(final.dir, 'codigo-antigravity.json')));

  const hallazgoClaude = {
    estacion: 'codigo', gravedad: 'alta', archivo: 'src/a.js', linea: 1, categoria: 'cobertura',
    hallazgo: 'Falta cubrir el comportamiento nuevo', evidencia: 'src/a.js:1', propuesta: 'Añadir una prueba', confianza: 'media',
  };
  const resultado = await llamar(cliente, 'fabrica_resultado', { id, hallazgosClaude: [hallazgoClaude] });
  assert.equal(resultado.isError, undefined, resultado.texto);
  const cuerpo = datos(resultado);
  assert.equal(cuerpo.hallazgos.length, 1);
  const [hallazgo] = cuerpo.hallazgos;
  assert.equal(hallazgo.hallazgo, hallazgoClaude.hallazgo);
  assert.equal(hallazgo.confianza, 'alta');
  assert.deepEqual(hallazgo.origenes.map((o) => o.ia), ['claude', 'codex']);
  assert.match(readFileSync(cuerpo.consolidado, 'utf8'), /coinciden 2 IA/u);

  const veredicto = await llamar(cliente, 'fabrica_resultado', { id, veredictos: [{ clave: hallazgo.clave, verificado: 'real' }] });
  assert.equal(veredicto.isError, undefined, veredicto.texto);
  const evidencia = JSON.parse(readFileSync(path.join(e.home, '.nexakit', 'fabrica', 'evidencia.json'), 'utf8'));
  assert.deepEqual(evidencia.filas.map((f) => f.ia).sort(), ['claude', 'codex']);
});

test('fabrica_resultado regenera el consolidado con los hallazgos de Claude y valida su esquema', async () => {
  const e = escenario();
  const { cliente } = await conectar(e);
  const propuesta = await proponer(cliente);
  const { id } = datos(await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella }));
  await hasta(async () => datos(await llamar(cliente, 'fabrica_estado', { id })).fase !== 'en-curso', 'el recorrido termina');

  const hallazgoClaude = {
    estacion: 'codigo',
    gravedad: 'alta',
    archivo: 'src/a.js',
    linea: 1,
    categoria: 'correccion',
    hallazgo: 'Constante A sin uso en el flujo principal',
    evidencia: 'export const A = 1;',
    propuesta: 'Usarla o quitarla',
    confianza: 'media',
  };
  const con = await llamar(cliente, 'fabrica_resultado', { id, hallazgosClaude: [hallazgoClaude] });
  assert.equal(con.isError, undefined, con.texto);
  const cuerpo = datos(con);
  assert.equal(cuerpo.hallazgos.length, 2);
  assert.ok(cuerpo.hallazgos.some((h) => h.estaciones.includes('codigo') && h.hallazgo === hallazgoClaude.hallazgo));
  assert.match(readFileSync(cuerpo.consolidado, 'utf8'), /Constante A sin uso/u);

  // Sin hallazgos nuevos se conserva el consolidado ya escrito.
  const sin = datos(await llamar(cliente, 'fabrica_resultado', { id }));
  assert.equal(sin.consolidado, cuerpo.consolidado);
  assert.match(readFileSync(sin.consolidado, 'utf8'), /Constante A sin uso/u);

  // Se guardan en el rastro con permisos privados y se reutilizan sin volver a pasarlos.
  const guardados = path.join(path.dirname(cuerpo.consolidado), 'claude.json');
  assert.deepEqual(JSON.parse(readFileSync(guardados, 'utf8')), [hallazgoClaude]);
  if (process.platform !== 'win32') assert.equal(statSync(guardados).mode & 0o777, 0o600);
  assert.equal(sin.hallazgos.length, 2);
  assert.ok(sin.hallazgos.some((h) => h.estaciones.includes('codigo') && h.hallazgo === hallazgoClaude.hallazgo));

  // Solo se aceptan hallazgos de las estaciones de Claude del recorrido: aquí «pruebas» es de Codex.
  const ajeno = await llamar(cliente, 'fabrica_resultado', { id, hallazgosClaude: [{ ...hallazgoClaude, estacion: 'pruebas' }] });
  assert.equal(ajeno.isError, true);
  assert.match(ajeno.texto, /pruebas/u);
  assert.match(ajeno.texto, /estaciones de Claude/u);
  assert.deepEqual(JSON.parse(readFileSync(guardados, 'utf8')), [hallazgoClaude], 'un rechazo no toca lo guardado');

  const invalido = await llamar(cliente, 'fabrica_resultado', { id, hallazgosClaude: [{ ...hallazgoClaude, gravedad: 'enorme' }] });
  assert.equal(invalido.isError, true);
  const noEstacion = await llamar(cliente, 'fabrica_resultado', { id, hallazgosClaude: [{ ...hallazgoClaude, estacion: 'inventada' }] });
  assert.equal(noEstacion.isError, true);
});

test('fabrica_lanzar aplica los cambios pedidos antes de lanzar', async () => {
  const e = escenario();
  const { cliente } = await conectar(e);
  const propuesta = await proponer(cliente);
  const lanzado = await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella, cambios: [{ estacion: 'arquitectura', quitar: true }] });
  assert.equal(lanzado.isError, undefined, lanzado.texto);
  const { id } = datos(lanzado);
  const final = await hasta(async () => {
    const estado = datos(await llamar(cliente, 'fabrica_estado', { id }));
    return estado.fase === 'en-curso' ? null : estado;
  }, 'el recorrido termina');
  assert.equal(porNombre(final, 'arquitectura').estado, 'omitida');
  const guardado = JSON.parse(readFileSync(path.join(final.dir, 'recorrido.json'), 'utf8'));
  assert.notEqual(guardado.huella, propuesta.huella);

  const mal = await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella, cambios: [{ estacion: 'pruebas', modelos: 'x' }] });
  assert.equal(mal.isError, true);
});

test('fabrica_resultado con el recorrido en curso da isError, y fabrica_cancelar lo interrumpe', async () => {
  const e = escenario({ codex: guionCodexLento() });
  const { cliente } = await conectar(e);
  const propuesta = await proponer(cliente);
  const { id } = datos(await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella }));
  await hasta(async () => porNombre(datos(await llamar(cliente, 'fabrica_estado', { id })), 'pruebas').estado === 'en-curso', 'la estación empieza');

  const enCurso = await llamar(cliente, 'fabrica_resultado', { id });
  assert.equal(enCurso.isError, true);
  assert.match(enCurso.texto, /El recorrido sigue en curso/u);

  const cancelado = await llamar(cliente, 'fabrica_cancelar', { id });
  assert.equal(cancelado.isError, undefined, cancelado.texto);
  assert.match(cancelado.texto, /cancelado/u);
  assert.equal(datos(await llamar(cliente, 'fabrica_estado', { id })).fase, 'cancelado');

  const otra = await llamar(cliente, 'fabrica_cancelar', { id });
  assert.match(otra.texto, /ya había terminado|cancelado/u);
  const inexistente = await llamar(cliente, 'fabrica_estado', { id: 'fab-20260101-0000-abcd' });
  assert.equal(inexistente.isError, true);
  assert.match(inexistente.texto, /No hay ningún recorrido/u);
});

/** Procesos del sistema cuya línea de órdenes menciona alguno de los guiones: los servidores falsos vivos. */
function conectoresVivos(guiones) {
  const procesos = execFileSync('ps', ['-A', '-o', 'command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return procesos.split('\n').filter((linea) => guiones.some((g) => linea.includes(g)));
}

const posix = process.platform !== 'win32';

for (const cierre of ['SIGTERM', 'stdin']) {
  test(`al cerrarse el servidor (${cierre}) cancela los recorridos en curso y cierra los conectores`, { skip: !posix }, async () => {
    const e = escenario({ codex: guionCodexLento() });
    const { cliente, transporte } = await conectar(e);
    const propuesta = await proponer(cliente);
    const { id } = datos(await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella }));
    await hasta(async () => porNombre(datos(await llamar(cliente, 'fabrica_estado', { id })), 'pruebas').estado === 'en-curso', 'la estación empieza');
    const pid = transporte.pid;
    assert.ok(pid, 'el servidor tiene pid');
    assert.ok(conectoresVivos(e.guiones).length > 0, 'hay un conector vivo mientras corre el recorrido');

    const salida = new Promise((resolver) => transporte.onclose = resolver);
    const inicio = Date.now();
    if (cierre === 'SIGTERM') process.kill(pid, 'SIGTERM');
    else await cliente.close();
    await salida;
    await hasta(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, 'el servidor termina');
    // El cliente MCP envía SIGTERM a los 2 s si el servidor sigue vivo: salir antes prueba que bastó cerrar stdin.
    if (cierre === 'stdin') assert.ok(Date.now() - inicio < 2000, `el servidor tardó ${Date.now() - inicio} ms en salir al cerrar stdin`);

    const dir = path.join(e.home, '.nexakit', 'fabrica', readdirUnico(path.join(e.home, '.nexakit', 'fabrica')), id);
    const estado = JSON.parse(readFileSync(path.join(dir, 'estado.json'), 'utf8'));
    assert.equal(estado.fase, 'cancelado');
    assert.equal(porNombre(estado, 'pruebas').estado, 'cancelada');
    await hasta(() => conectoresVivos(e.guiones).length === 0, 'los conectores se cierran');
  });
}

test('el servidor cierra los conectores cuando termina cada recorrido', { skip: !posix }, async () => {
  const e = escenario();
  const { cliente } = await conectar(e);
  const propuesta = await proponer(cliente);
  const { id } = datos(await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella }));
  await hasta(async () => datos(await llamar(cliente, 'fabrica_estado', { id })).fase !== 'en-curso', 'el recorrido termina');
  await hasta(() => conectoresVivos(e.guiones).length === 0, 'los conectores se cierran sin esperar al cierre del servidor');
});

test('una variable NEXAKIT_FABRICA_* mal formada da un error claro en la propuesta', async () => {
  const e = escenario();
  const { cliente } = await conectar(e, { env: { NEXAKIT_FABRICA_CODEX: '[1, 2' } });
  const r = await llamar(cliente, 'fabrica_proponer', { base: 'main' });
  assert.equal(r.isError, true);
  assert.match(r.texto, /NEXAKIT_FABRICA_CODEX no es un JSON válido/u);
});

test('el instalador registra nexakit-fabrica, no el MCP antiguo', () => {
  const nodo = '/usr/bin/node';
  const entrada = '/h/.nexakit/actual/bin/nexakit-fabrica-mcp.js';
  const claude = registrationCommand('claude', { state: 'falta' }, nodo, entrada);
  assert.ok(claude.includes('claude mcp add --scope user --transport stdio nexakit-fabrica'), claude);
  assert.ok(!claude.includes('agent-toolkit-workflow'));
  const codex = registrationCommand('codex', { state: 'falta' }, nodo, entrada);
  assert.ok(codex.includes('codex mcp add nexakit-fabrica'), codex);
  // Reparar quita la entrada que haya hoy, con el nombre que tenga, y añade la nueva.
  assert.match(registrationCommand('claude', { state: 'efimero', name: 'agent-toolkit-workflow' }, nodo, entrada), /^claude mcp remove agent-toolkit-workflow -s user && claude mcp add .* nexakit-fabrica /u);
});

test('solo hay un recorrido a la vez: dos fabrica_lanzar simultáneos no lanzan dos', async () => {
  const e = escenario({ codex: guionCodexLento() });
  const { cliente } = await conectar(e);
  const propuesta = await proponer(cliente);
  const [a, b] = await Promise.all([
    llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella }),
    llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella }),
  ]);
  const aceptadas = [a, b].filter((r) => !r.isError);
  const rechazadas = [a, b].filter((r) => r.isError);
  assert.equal(aceptadas.length, 1, `${a.texto} | ${b.texto}`);
  assert.equal(rechazadas.length, 1);
  assert.equal(rechazadas[0].texto, 'Ya hay un recorrido en curso; espera a que termine o cancélalo');
  const { id } = datos(aceptadas[0]);
  const base = path.join(e.home, '.nexakit', 'fabrica', readdirUnico(path.join(e.home, '.nexakit', 'fabrica')));
  assert.equal(readdirSync(base).filter((n) => n.startsWith('fab-')).length, 1, 'solo se creó un rastro');

  // Con uno en curso sigue rechazando, aunque pase tiempo; al cancelarlo se libera.
  const otra = await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella });
  assert.equal(otra.isError, true);
  assert.equal((await llamar(cliente, 'fabrica_cancelar', { id })).isError, undefined);
  const nuevo = await hasta(async () => {
    const r = await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella });
    return r.isError ? null : r;
  }, 'tras terminar se puede lanzar otro');
  assert.equal((await llamar(cliente, 'fabrica_cancelar', { id: datos(nuevo).id })).isError, undefined);
});

test('si el servidor se cierra mientras se lanza, el recorrido nuevo se cancela y no queda ningún conector', { skip: !posix }, async () => {
  const e = escenario({ codex: guionCodexLento() });
  const servidor = crearServidorFabrica({ homeDirectory: e.home, cwd: e.dir, environment: { ...process.env, ...GIT_ENTORNO, ...e.env }, avisar: () => {} });
  const [extremoCliente, extremoServidor] = InMemoryTransport.createLinkedPair();
  await servidor.server.connect(extremoServidor);
  const cliente = new Client({ name: 'prueba', version: '0.0.0' }, { capabilities: {} });
  clientes.push(cliente);
  await cliente.connect(extremoCliente);

  const propuesta = await proponer(cliente);
  await hasta(() => conectoresVivos(e.guiones).length === 0, 'los conectores de la propuesta se cierran');
  const pendiente = llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella });
  // El conector ya existe: el lanzamiento está a medias cuando el servidor se cierra.
  await hasta(() => conectoresVivos(e.guiones).length > 0, 'el lanzamiento crea sus conectores');
  await servidor.detener();

  const respuesta = await pendiente;
  const base = path.join(e.home, '.nexakit', 'fabrica', readdirUnico(path.join(e.home, '.nexakit', 'fabrica')));
  const rastros = readdirSync(base).filter((n) => n.startsWith('fab-'));
  for (const id of rastros) {
    const estado = JSON.parse(readFileSync(path.join(base, id, 'estado.json'), 'utf8'));
    assert.equal(estado.fase, 'cancelado', `${id}: ${respuesta.texto}`);
  }
  if (rastros.length === 0) assert.equal(respuesta.isError, true);
  await hasta(() => conectoresVivos(e.guiones).length === 0, 'no queda ningún conector');
  const otra = await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella });
  assert.equal(otra.isError, true);
  assert.match(otra.texto, /cerrando/u);
});

test('una segunda llamada rechazada por ocupada no impide que el cierre espere al lanzamiento a medias', { skip: !posix }, async () => {
  const e = escenario({ codex: guionCodexLento() });
  const servidor = crearServidorFabrica({ homeDirectory: e.home, cwd: e.dir, environment: { ...process.env, ...GIT_ENTORNO, ...e.env }, avisar: () => {} });
  const [extremoCliente, extremoServidor] = InMemoryTransport.createLinkedPair();
  await servidor.server.connect(extremoServidor);
  const cliente = new Client({ name: 'prueba', version: '0.0.0' }, { capabilities: {} });
  clientes.push(cliente);
  await cliente.connect(extremoCliente);

  const propuesta = await proponer(cliente);
  await hasta(() => conectoresVivos(e.guiones).length === 0, 'los conectores de la propuesta se cierran');
  const a = llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella });
  await hasta(() => conectoresVivos(e.guiones).length > 0, 'A crea sus conectores');
  const b = await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella });
  assert.equal(b.isError, true);
  assert.equal(b.texto, 'Ya hay un recorrido en curso; espera a que termine o cancélalo');
  await servidor.detener();

  // Nada de esperar a la respuesta de A: al volver `detener()` el cierre ya tiene que haberlo cancelado todo,
  // porque un proceso que sale ahí no tiene quien termine el trabajo.
  const base = path.join(e.home, '.nexakit', 'fabrica', readdirUnico(path.join(e.home, '.nexakit', 'fabrica')));
  const rastros = readdirSync(base).filter((n) => n.startsWith('fab-'));
  assert.equal(rastros.length, 1, 'A ya creó su rastro');
  const estado = JSON.parse(readFileSync(path.join(base, rastros[0], 'estado.json'), 'utf8'));
  assert.equal(estado.fase, 'cancelado');
  assert.equal(conectoresVivos(e.guiones).length, 0, 'no queda ningún conector al volver detener()');
  assert.equal((await a).isError, true);
});

// ---------------------------------------------------------------------------------------------
// fabrica_encargar

const okEncargo = () => ({
  estado: 'ok',
  informe: { hallazgos: [], resumen: 'Hecho: añadí nuevo.txt.' },
  crudo: 'Hecho.',
  modeloInformado: 'x',
  tokens: { entrada: 100, salida: 50, total: 150 },
  denegaciones: [],
});

/** Conector falso de encargos; `ejecutar(encargo, señal)` hace de la IA. */
function conectorEncargo(ejecutar, ia = 'codex') {
  const registro = { creaciones: 0, encargos: [] };
  const crear = async () => {
    registro.creaciones += 1;
    return {
      ia,
      catalogo: async () => (ia === 'antigravity' ? [{ modelo: 'gemini-4-neon-high', esfuerzos: ['high'] }] : [{ modelo: 'gpt-6-sol', esfuerzos: ['medium', 'high'] }]),
      ejecutar: async (encargo, señal) => {
        registro.encargos.push(encargo);
        return ejecutar(encargo, señal);
      },
      cerrar: async () => {},
    };
  };
  return { crear, registro };
}

/** Una IA que no termina hasta que se llama a `soltar()` o se cancela. */
function iaDetenida(ia = 'codex') {
  let soltar = () => {};
  const conector = conectorEncargo(
    (encargo, señal) =>
      new Promise((resolver) => {
        soltar = () => {
          writeFileSync(path.join(encargo.raiz, 'nuevo.txt'), 'hola\n');
          resolver(okEncargo());
        };
        señal.addEventListener('abort', () => resolver({ ...okEncargo(), estado: 'cancelada', motivo: 'cancelado' }), { once: true });
      }),
    ia,
  );
  return { [ia]: conector, soltar: () => soltar() };
}

/** Servidor en el mismo proceso con conectores de encargo falsos, y un cliente MCP conectado. */
async function conectarEncargos(e, codex, { cwd = e.dir, antigravity } = {}) {
  const servidor = crearServidorFabrica({
    homeDirectory: e.home,
    cwd,
    environment: { ...process.env, ...GIT_ENTORNO, ...e.env },
    avisar: () => {},
    encargo: { conectores: { codex: codex.crear, antigravity: antigravity?.crear }, recomendar: async () => ({ modelo: 'gpt-6-sol', esfuerzo: 'medium' }) },
  });
  const [extremoCliente, extremoServidor] = InMemoryTransport.createLinkedPair();
  await servidor.server.connect(extremoServidor);
  const cliente = new Client({ name: 'prueba', version: '0.0.0' }, { capabilities: {} });
  clientes.push(cliente);
  await cliente.connect(extremoCliente);
  return { cliente, servidor };
}

const ENCARGO = { ia: 'codex', texto: 'Añade nuevo.txt con la palabra hola.' };
const worktreesMcp = (dir) => git(dir, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;

test('fabrica_valorar_encargo rechaza argumentos e informes que no se pueden valorar como aplicados', async (t) => {
  const e = escenario();
  const { cliente, servidor } = await conectarEncargos(e, conectorEncargo(async () => assert.fail('No se debe lanzar un encargo')));
  t.after(() => servidor.detener());
  const id = 'prueba-abcdef';
  const valorar = (args) => llamar(cliente, 'fabrica_valorar_encargo', { id, resultado: 'aplicado', ...args });
  for (const [args, motivo] of [
    [{ id: '../prueba-abcdef' }, /id del encargo no es válido/u],
    [{ resultado: 'bueno' }, /aplicado.*corregido.*descartado/su],
    [{}, /No se encontró un informe válido/u],
  ]) {
    const r = await valorar(args);
    assert.equal(r.isError, true, r.texto);
    assert.match(r.texto, motivo);
  }
  const carpeta = path.join(e.home, '.nexakit', 'encargos', id);
  mkdirSync(carpeta, { recursive: true });
  for (const [estado, tokens, motivo] of [
    ['cancelado', { total: 100 }, /el encargo fue cancelado/u],
    ['ok', null, /faltan datos válidos de la ejecución/u],
    ['fallido', { total: 100 }, /solo admite la valoración «descartado»/u],
    ['sin-cambios', { total: 100 }, /solo admite la valoración «descartado»/u],
  ]) {
    writeFileSync(path.join(carpeta, 'informe.json'), JSON.stringify({
      id, estado, ia: 'codex', modelo: 'gpt-6-sol', esfuerzo: 'medium', segundos: 2, tokens,
    }));
    const r = await valorar({});
    assert.equal(r.isError, true, estado);
    assert.match(r.texto, motivo);
  }
  assert.equal(existsSync(path.join(e.home, '.nexakit', 'fabrica', 'evidencia-encargos.json')), false);
});

test('fabrica_encargar sin ia y con un tipo válido permite consultar, aplicar y valorar el resultado', async () => {
  const e = escenario();
  const { codex, soltar } = iaDetenida();
  const { cliente, servidor } = await conectarEncargos(e, codex);
  const lanzado = await llamar(cliente, 'fabrica_encargar', { tipo: 'documentar', texto: ENCARGO.texto, ordenes: ['node --version'], tiempoMin: 5 });
  assert.equal(lanzado.isError, undefined, lanzado.texto);
  const { id } = datos(lanzado);
  assert.deepEqual(Object.keys(datos(lanzado)), ['id', 'esperar', 'siguiente'], 'el id y la orden de espera');
  assert.equal(datos(lanzado).esperar, `~/.nexakit/${process.platform === 'win32' ? 'nexakit.cmd' : 'nexakit'} encargar esperar --id ${id}`);

  const enCurso = datos(await llamar(cliente, 'fabrica_estado', { id }));
  assert.equal(enCurso.tipo, 'encargo');
  assert.equal(enCurso.fase, 'en-curso');
  const sinTerminar = await llamar(cliente, 'fabrica_resultado', { id });
  assert.equal(sinTerminar.isError, true);
  assert.match(sinTerminar.texto, /El encargo sigue en curso/u);
  await hasta(() => codex.registro.encargos.length === 1, 'la IA arranca');
  assert.deepEqual(codex.registro.encargos[0].ordenesPermitidas, ['node --version']);
  assert.match(codex.registro.encargos[0].instrucciones, /Añade nuevo\.txt con la palabra hola\./u);

  soltar();
  const final = await hasta(async () => {
    const estado = datos(await llamar(cliente, 'fabrica_estado', { id }));
    return estado.fase === 'en-curso' ? null : estado;
  }, 'el encargo termina');
  assert.equal(final.informe.estado, 'ok', final.informe.motivo);
  const resultado = await llamar(cliente, 'fabrica_resultado', { id });
  assert.equal(resultado.isError, undefined, resultado.texto);
  const { informe } = datos(resultado);
  assert.equal(informe.id, id);
  assert.equal(informe.ia, 'codex');
  assert.equal(informe.tipo, 'documentar');
  assert.match(informe.explicacion, /Elección: tipo documentar, codex gpt-6-sol medium/u);
  assert.equal(informe.resumen, 'Hecho: añadí nuevo.txt.');
  assert.deepEqual(informe.archivos, ['nuevo.txt']);
  assert.ok(existsSync(informe.rutaDiff));
  git(e.dir, 'stash', '--include-untracked', '-q');
  git(e.dir, 'apply', '--check', informe.rutaDiff);
  assert.equal(worktreesMcp(e.dir), 1, 'la copia aislada se borra');
  const valorado = await llamar(cliente, 'fabrica_valorar_encargo', { id, resultado: 'aplicado' });
  assert.equal(valorado.isError, undefined, valorado.texto);
  assert.deepEqual(datos(valorado), { id, resultado: 'aplicado', registrada: true });
  const cambiado = await llamar(cliente, 'fabrica_valorar_encargo', { id, resultado: 'corregido' });
  const { aviso, ...sinAviso } = datos(cambiado);
  assert.deepEqual(sinAviso, { id, resultado: 'corregido', registrada: true });
  assert.match(aviso, /Falta decir qué corregiste/u);
  const conNota = await llamar(cliente, 'fabrica_valorar_encargo', { id, resultado: 'corregido', nota: 'Faltaba el caso vacío' });
  assert.deepEqual(datos(conNota), { id, resultado: 'corregido', registrada: true });
  assert.deepEqual((await listarCorrecciones(e.home)).map((c) => [c.encargo, c.tipo, c.nota]), [[id, 'documentar', 'Faltaba el caso vacío']]);
  const archivoEvidencia = path.join(e.home, '.nexakit', 'fabrica', 'evidencia-encargos.json');
  const [fila] = JSON.parse(readFileSync(archivoEvidencia, 'utf8')).filas;
  assert.deepEqual([fila.observaciones, fila.alfa, fila.beta], [1, 1.5, 1.5]);

  // Un encargo no admite hallazgos ni veredictos.
  const conHallazgos = await llamar(cliente, 'fabrica_resultado', { id, veredictos: [] });
  assert.equal(conHallazgos.isError, true);
  assert.match(conHallazgos.texto, /Un encargo no tiene hallazgos ni veredictos/u);
  await servidor.detener();
});

test('un recorrido y un encargo se excluyen en los dos sentidos', async (t) => {
  const e = escenario({ codex: guionCodexLento() });
  const { codex, soltar } = iaDetenida();
  const { cliente, servidor } = await conectarEncargos(e, codex);
  t.after(() => servidor.detener());
  const propuesta = await proponer(cliente);

  const { id } = datos(await llamar(cliente, 'fabrica_encargar', ENCARGO));

  const lanzar = await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella });
  assert.equal(lanzar.isError, true);
  assert.equal(lanzar.texto, 'Ya hay un encargo en curso; espera a que termine o cancélalo');

  await hasta(() => codex.registro.encargos.length === 1, 'la IA arranca');
  soltar();
  await hasta(async () => datos(await llamar(cliente, 'fabrica_estado', { id })).fase === 'terminado', 'el encargo termina');
  // Liberado el candado, un recorrido corre y bloquea a su vez un encargo.
  const recorrido = await hasta(async () => {
    const r = await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella });
    return r.isError ? null : r;
  }, 'tras el encargo se puede lanzar un recorrido');
  const ocupado = await llamar(cliente, 'fabrica_encargar', ENCARGO);
  assert.equal(ocupado.isError, true);
  assert.equal(ocupado.texto, 'Ya hay un recorrido en curso; espera a que termine o cancélalo');
  assert.equal(codex.registro.creaciones, 1, 'el segundo encargo no llegó a crear un conector');
  assert.equal((await llamar(cliente, 'fabrica_cancelar', { id: datos(recorrido).id })).isError, undefined);
});

test('fabrica_encargar admite dos encargos simultáneos y rechaza un tercero', async (t) => {
  const e = escenario();
  const { codex } = iaDetenida();
  const { antigravity } = iaDetenida('antigravity');
  const { cliente, servidor } = await conectarEncargos(e, codex, { antigravity });
  t.after(() => servidor.detener());

  const { id: primero } = datos(await llamar(cliente, 'fabrica_encargar', ENCARGO));
  await hasta(() => codex.registro.encargos.length === 1, 'arranca Codex');

  const args = { ...ENCARGO, ia: 'antigravity' };
  const respuestas = await Promise.all([llamar(cliente, 'fabrica_encargar', args), llamar(cliente, 'fabrica_encargar', args)]);
  const aceptadas = respuestas.filter((r) => !r.isError);
  assert.equal(aceptadas.length, 1, respuestas.map((r) => r.texto).join(' | '));
  assert.match(respuestas.find((r) => r.isError).texto, /Ya hay dos encargos en curso/u);
  const { id: segundo } = datos(aceptadas[0]);
  assert.notEqual(primero, segundo);
  await hasta(() => antigravity.registro.encargos.length === 1, 'arranca Antigravity');
  for (const id of [primero, segundo]) {
    assert.equal(datos(await llamar(cliente, 'fabrica_estado', { id })).fase, 'en-curso');
  }
});

test('un segundo encargo de Codex se rechaza y deja libre la plaza para Antigravity', async (t) => {
  const e = escenario();
  const { codex } = iaDetenida();
  const { antigravity } = iaDetenida('antigravity');
  const { cliente, servidor } = await conectarEncargos(e, codex, { antigravity });
  t.after(() => servidor.detener());

  const primero = await llamar(cliente, 'fabrica_encargar', ENCARGO);
  assert.equal(primero.isError, undefined, primero.texto);
  await hasta(() => codex.registro.encargos.length === 1, 'arranca Codex');

  const ocupado = await llamar(cliente, 'fabrica_encargar', ENCARGO);
  assert.equal(ocupado.isError, true);
  assert.match(ocupado.texto, /Ya hay un encargo de Codex en curso/u);
  assert.equal(codex.registro.creaciones, 1);

  const segundo = await llamar(cliente, 'fabrica_encargar', { ...ENCARGO, ia: 'antigravity' });
  assert.equal(segundo.isError, undefined, segundo.texto);
  await hasta(() => antigravity.registro.encargos.length === 1, 'Antigravity ocupa la plaza liberada');
  assert.equal(datos(await llamar(cliente, 'fabrica_estado', { id: datos(primero).id })).fase, 'en-curso');
});

test('fabrica_cancelar con el id de un encargo lo cancela, borra su copia y libera el candado', async () => {
  const e = escenario();
  const { codex } = iaDetenida();
  const { cliente, servidor } = await conectarEncargos(e, codex);
  const { id } = datos(await llamar(cliente, 'fabrica_encargar', ENCARGO));
  await hasta(() => codex.registro.encargos.length === 1, 'la IA arranca');
  assert.equal(worktreesMcp(e.dir), 2, 'mientras corre hay una copia aislada');
  const cancelado = await llamar(cliente, 'fabrica_cancelar', { id });
  assert.equal(cancelado.isError, undefined, cancelado.texto);
  assert.match(cancelado.texto, /^Encargo .+ cancelado \(estado final: cancelado\)$/u);
  const { informe } = datos(await llamar(cliente, 'fabrica_resultado', { id }));
  assert.equal(informe.estado, 'cancelado');
  assert.equal(informe.rutaDiff, null);
  assert.equal(worktreesMcp(e.dir), 1);
  // Cancelar otra vez no hace nada y el candado ya está libre.
  assert.match((await llamar(cliente, 'fabrica_cancelar', { id })).texto, /ya había terminado \(cancelado\)/u);
  const otro = await llamar(cliente, 'fabrica_encargar', ENCARGO);
  assert.equal(otro.isError, undefined, otro.texto);
  await servidor.detener();
});

test('cerrar el servidor cancela ambos encargos en curso, borra las copias y libera los candados', async (t) => {
  const e = escenario();
  const { codex } = iaDetenida();
  const { antigravity } = iaDetenida('antigravity');
  const { cliente, servidor } = await conectarEncargos(e, codex, { antigravity });
  t.after(() => servidor.detener());
  const ids = [];
  for (const [ia, conector] of [['codex', codex], ['antigravity', antigravity]]) {
    const lanzado = await llamar(cliente, 'fabrica_encargar', { ...ENCARGO, ia });
    assert.equal(lanzado.isError, undefined, lanzado.texto);
    ids.push(datos(lanzado).id);
    await hasta(() => conector.registro.encargos.length === 1, `arranca ${ia}`);
  }
  const encargos = path.join(e.home, '.nexakit', 'encargos');
  assert.equal(worktreesMcp(e.dir), 3);
  assert.ok(existsSync(path.join(encargos, '.candado-codex')));
  assert.ok(existsSync(path.join(encargos, '.candado-antigravity')));

  await servidor.detener();
  assert.equal(worktreesMcp(e.dir), 1);
  assert.deepEqual(readdirSync(encargos).filter((nombre) => nombre.startsWith('.candado-')), []);
  for (const id of ids) {
    const informe = JSON.parse(readFileSync(path.join(encargos, id, 'informe.json'), 'utf8'));
    assert.equal(informe.estado, 'cancelado', id);
  }
  const tras = await llamar(cliente, 'fabrica_encargar', ENCARGO);
  assert.equal(tras.isError, true);
  assert.match(tras.texto, /se está cerrando/u);
});

test('fabrica_encargar fuera de un repo devuelve el error y no deja el candado ocupado', async () => {
  const e = escenario();
  const fuera = temporal('fabrica-mcp-fuera-');
  const { codex } = iaDetenida();
  const { cliente, servidor } = await conectarEncargos(e, codex, { cwd: fuera });
  for (let i = 0; i < 2; i++) {
    const r = await llamar(cliente, 'fabrica_encargar', ENCARGO);
    assert.equal(r.isError, true);
    assert.doesNotMatch(r.texto, /Ya hay un/u, 'el candado se libera tras el fallo');
  }
  assert.equal(codex.registro.creaciones, 0);
  await servidor.detener();
});

test('fabrica_encargar valida su entrada: IA, tipo, tiempo, texto y órdenes', async () => {
  const e = escenario();
  const { codex } = iaDetenida();
  const { cliente, servidor } = await conectarEncargos(e, codex);
  const malas = [
    { ...ENCARGO, ia: 'claude' },
    { ...ENCARGO, tipo: 'otro' },
    { ...ENCARGO, tiempoMin: 0 },
    { ...ENCARGO, tiempoMin: 121 },
    { ...ENCARGO, tiempoMin: 1.5 },
    { ...ENCARGO, texto: '' },
    { ...ENCARGO, ordenes: [''] },
    { ia: 'codex' },
  ];
  for (const args of malas) {
    let r;
    try {
      r = await llamar(cliente, 'fabrica_encargar', args);
    } catch {
      r = { isError: true };
    }
    assert.equal(r.isError, true, JSON.stringify(args));
  }
  assert.equal(codex.registro.creaciones, 0);
  await servidor.detener();
});

test('fabrica_encargar y fabrica_lanzar no arrancan con el candado de un encargo de otro proceso', async () => {
  const e = escenario();
  const { codex } = iaDetenida();
  const { cliente, servidor } = await conectarEncargos(e, codex);
  const propuesta = await proponer(cliente);
  mkdirSync(path.join(e.home, '.nexakit', 'encargos'), { recursive: true, mode: 0o700 });
  const archivo = path.join(e.home, '.nexakit', 'encargos', '.candado-codex');
  writeFileSync(archivo, JSON.stringify({ pid: process.ppid, id: 'otro-abcdef', fecha: new Date().toISOString() }));
  const encargar = await llamar(cliente, 'fabrica_encargar', { ...ENCARGO, ia: 'codex' });
  assert.equal(encargar.isError, true);
  assert.match(encargar.texto, /Ya hay un encargo de Codex en curso \(otro-abcdef/u);
  const lanzar = await llamar(cliente, 'fabrica_lanzar', { huella: propuesta.huella });
  assert.equal(lanzar.isError, true);
  assert.match(lanzar.texto, /Ya hay un encargo en curso \(otro-abcdef/u);
  assert.equal(codex.registro.creaciones, 0);
  // Los dos rechazos liberaron la reserva interna: al morir el otro proceso, se puede encargar.
  rmSync(archivo);
  const ok = await llamar(cliente, 'fabrica_encargar', ENCARGO);
  assert.equal(ok.isError, undefined, ok.texto);
  await servidor.detener();
});

test('la descripción de fabrica_encargar dice que las órdenes extra no necesitan aprobación, y las instrucciones no lo contradicen', async () => {
  const e = escenario();
  const { codex } = iaDetenida();
  const { cliente, servidor } = await conectarEncargos(e, codex);
  // El dato va donde se usa. En las instrucciones, la única aprobación es la de las órdenes que trae el repo revisado.
  assert.equal(cliente.getInstructions().match(/pide aprobación/gu)?.length, 1);
  assert.match(cliente.getInstructions(), /órdenes de \.nexakit\/fabrica\.json del repo revisado, pide aprobación/u);
  const { tools } = await cliente.listTools();
  assert.match(tools.find((t) => t.name === 'fabrica_encargar').description, /no amplían lo que la IA puede hacer, así que no necesitan aprobación/u);
  await servidor.detener();
});

test('fabrica_encargar rechaza un texto de 200 001 caracteres y 101 órdenes, y acepta los topes', async () => {
  const e = escenario();
  const { codex } = iaDetenida();
  const { cliente, servidor } = await conectarEncargos(e, codex);
  for (const args of [
    { ...ENCARGO, texto: 'x'.repeat(200_001) },
    { ...ENCARGO, ordenes: Array.from({ length: 101 }, (_, i) => `npm run t${i}`) },
  ]) {
    let r;
    try {
      r = await llamar(cliente, 'fabrica_encargar', args);
    } catch {
      r = { isError: true };
    }
    assert.equal(r.isError, true);
  }
  assert.equal(codex.registro.creaciones, 0);
  const justo = await llamar(cliente, 'fabrica_encargar', { ...ENCARGO, texto: 'x'.repeat(200_000), ordenes: Array.from({ length: 100 }, (_, i) => `npm run t${i}`) });
  assert.equal(justo.isError, undefined, justo.texto);
  await servidor.detener();
});

test('fabrica_encargar no acepta una raíz: el encargo sale siempre del repo del servidor', async () => {
  const e = escenario();
  const ajeno = crearRepo();
  const { codex, soltar } = iaDetenida();
  const { cliente, servidor } = await conectarEncargos(e, codex);
  const r = await llamar(cliente, 'fabrica_encargar', { ...ENCARGO, raiz: ajeno });
  if (!r.isError) {
    const { id } = datos(r);
    await hasta(() => codex.registro.encargos.length === 1, 'la IA arranca');
    assert.equal(worktreesMcp(ajeno), 1, 'el repo ajeno no se toca');
    assert.equal(worktreesMcp(e.dir), 2);
    soltar();
    await hasta(async () => datos(await llamar(cliente, 'fabrica_estado', { id })).fase === 'terminado', 'termina');
    assert.equal(datos(await llamar(cliente, 'fabrica_resultado', { id })).informe.base, git(e.dir, 'rev-parse', 'HEAD'));
  }
  assert.equal(worktreesMcp(ajeno), 1);
  await servidor.detener();
});

test('tras reiniciar el servidor, estado y resultado leen el informe del disco; un id sin informe da un mensaje claro', async () => {
  const e = escenario();
  const { codex, soltar } = iaDetenida();
  const uno = await conectarEncargos(e, codex);
  const { id } = datos(await llamar(uno.cliente, 'fabrica_encargar', ENCARGO));
  await hasta(() => codex.registro.encargos.length === 1, 'la IA arranca');
  soltar();
  await hasta(async () => datos(await llamar(uno.cliente, 'fabrica_estado', { id })).fase === 'terminado', 'termina');
  await uno.servidor.detener();

  const dos = await conectarEncargos(e, iaDetenida().codex);
  const estado = datos(await llamar(dos.cliente, 'fabrica_estado', { id }));
  assert.equal(estado.fase, 'terminado');
  assert.equal(estado.informe.estado, 'ok');
  const resultado = datos(await llamar(dos.cliente, 'fabrica_resultado', { id }));
  assert.equal(resultado.informe.id, id);
  assert.ok(existsSync(resultado.informe.rutaDiff));

  const desconocido = await llamar(dos.cliente, 'fabrica_resultado', { id: 'api-pedidos-abcdef' });
  assert.equal(desconocido.isError, true);
  assert.match(desconocido.texto, /ni un informe guardado en ~\/\.nexakit\/encargos\/api-pedidos-abcdef\/informe\.json/u);
  // Un id con forma de ruta no se lee del disco.
  const ruta = await llamar(dos.cliente, 'fabrica_resultado', { id: '../../x' });
  assert.equal(ruta.isError, true);
  await dos.servidor.detener();
});
