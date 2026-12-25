import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { borrarCarpetaAislada, comprobarOrdenes, crearConectorAntigravity, MAX_CONTINUACIONES, modoAnunciado, motivoPermisoRechazado, ORDENES_ACTIVAS, personalizacionesPeligrosas, versionAgyVerificada } from '../dist/fabrica/conectores/antigravity.js';
import { detectarAgotamiento } from '../dist/fabrica/cuotas.js';
import { hallazgosJsonSchema } from '../dist/fabrica/esquemas.js';
import { fileSymlinkSkipReason } from '../testing/symlink-capability.js';

const SERVIDOR = fileURLToPath(new URL('../test-support/fabrica/servidor-falso.mjs', import.meta.url));
const GUIONES = fileURLToPath(new URL('../test-support/fabrica/', import.meta.url));
const ESQUEMA = JSON.stringify(hallazgosJsonSchema());
// Windows sin Modo de desarrollador no deja crear enlaces simbólicos: esas comprobaciones se saltan, no fallan.
const SIN_ENLACES = fileSymlinkSkipReason();
const INSTRUCCION = 'Responde solo con JSON que cumpla este esquema';

function guionBase(nombre) {
  return JSON.parse(readFileSync(join(GUIONES, `acp-${nombre}.json`), 'utf8'));
}

/** Prepara un guion con registro de mensajes y argumentos, y una carpeta que hace de raíz del repo. */
function preparar(nombre, cambios = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-prueba-'));
  const raiz = join(dir, 'repo');
  mkdirSync(join(raiz, '.git'), { recursive: true });
  const guion = { ...guionBase(nombre), ...cambios };
  guion.registro = join(dir, 'registro.ndjson');
  guion.registroArgs = join(dir, 'args.json');
  guion.registroCwd = join(dir, 'cwd.txt');
  const rutaGuion = join(dir, 'guion.json');
  writeFileSync(rutaGuion, JSON.stringify(guion));
  const conector = crearConectorAntigravity({ orden: process.execPath, argsPrefijo: [SERVIDOR, rutaGuion] });
  return {
    dir,
    raiz,
    conector,
    mensajes: () => (existsSync(guion.registro) ? readFileSync(guion.registro, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []),
    args: () => JSON.parse(readFileSync(guion.registroArgs, 'utf8')),
    cwd: () => readFileSync(guion.registroCwd, 'utf8'),
    async limpiar() {
      await (await conector).cerrar();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function encargo(raiz, cambios = {}) {
  return {
    estacion: 'pruebas',
    modelo: 'gemini-4-argon-high',
    esfuerzo: null,
    raiz,
    base: 'abc123',
    instrucciones: 'Revisa el diff.',
    ordenesPermitidas: ['npm test'],
    ...cambios,
  };
}

/** Respuesta que el conector envió a la petición del servidor con ese id. */
function respuesta(mensajes, id) {
  const encontrada = mensajes.find((m) => m.id === id && !('method' in m));
  assert.ok(encontrada, `sin respuesta a ${id}`);
  return encontrada;
}

async function esperarMensaje(obtener, metodo) {
  for (let i = 0; i < 250; i++) {
    if (obtener().some((m) => m.method === metodo)) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`no llegó ${metodo}`);
}

test('catalogo() sale de session/new y deduce el esfuerzo del sufijo del id', async () => {
  const p = preparar('catalogo');
  try {
    const conector = await p.conector;
    assert.equal(conector.ia, 'antigravity');
    assert.deepEqual(await conector.catalogo(), [
      { modelo: 'gemini-4-argon-medium', esfuerzos: ['medium'] },
      { modelo: 'gemini-4-argon-high', esfuerzos: ['high'] },
      { modelo: 'gemini-4-neon-xhigh', esfuerzos: ['xhigh'] },
      { modelo: 'gemini-4-neon-high', esfuerzos: ['high'] },
      { modelo: 'gemini-3.8-flash-low', esfuerzos: ['low'] },
      { modelo: 'gemini-pro-orchestrator-g1-pro', esfuerzos: [] },
    ]);
    await conector.catalogo();
    const mensajes = p.mensajes();
    assert.equal(mensajes.filter((m) => m.method === 'initialize').length, 1, 'initialize una sola vez');
    const sesiones = mensajes.filter((m) => m.method === 'session/new');
    assert.equal(sesiones.length, 2);
    assert.deepEqual(sesiones[0].params.mcpServers, []);
    assert.equal(mensajes.some((m) => m.method === 'session/prompt'), false, 'el catálogo no llama al modelo');
    await esperarMensaje(p.mensajes, 'session/close');
  } finally {
    await p.limpiar();
  }
});

test('catalogo() descarta los modelos con nombres no seguros', async () => {
  const base = guionBase('catalogo');
  const nuevo = JSON.parse(JSON.stringify(base.metodos['session/new']));
  nuevo.resultado.models.availableModels = [
    'gemini-4-argon-high',
    'gemini-4\n| fila | falsa |-low',
    'con espacio-low',
    'con/barra-high',
    '-guion-medium',
    `${'m'.repeat(76)}-low`,
    `${'m'.repeat(77)}-low`,
    'gemini-3.8-flash-medium',
  ].map((modelId) => ({ modelId, name: modelId }));
  const p = preparar('catalogo', { metodos: { ...base.metodos, 'session/new': nuevo } });
  try {
    assert.deepEqual(await (await p.conector).catalogo(), [
      { modelo: 'gemini-4-argon-high', esfuerzos: ['high'] },
      { modelo: `${'m'.repeat(76)}-low`, esfuerzos: ['low'] },
      { modelo: 'gemini-3.8-flash-medium', esfuerzos: ['medium'] },
    ]);
  } finally {
    await p.limpiar();
  }
});

test('initialize no declara escritura de archivos ni terminal, y el proceso se lanza aislado', async () => {
  const p = preparar('catalogo');
  try {
    const conector = await p.conector;
    await conector.catalogo();
    const inicio = p.mensajes().find((m) => m.method === 'initialize').params;
    assert.equal(inicio.protocolVersion, 1);
    assert.deepEqual(inicio.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });

    const args = p.args();
    assert.deepEqual(args.slice(0, 5), ['acp', '--sandbox', '--process-per-session', '--disable-telemetry', '--gemini-dir']);
    assert.equal(args.length, 6);
    const carpeta = args[5];
    assert.ok(isAbsolute(carpeta), 'la carpeta de datos aislada es absoluta');
    // En Windows la carpeta temporal del sistema cuelga del HOME: lo que importa es no usar el ~/.gemini real.
    if (process.platform !== 'win32') assert.ok(!carpeta.startsWith(process.env.HOME ?? '\0'), 'no está en el HOME real');
    assert.ok(!carpeta.startsWith(join(homedir(), '.gemini')), 'no es la configuración real de Gemini');
    if (process.platform !== 'win32') assert.equal(statSync(carpeta).mode & 0o777, 0o700);
    assert.equal(p.cwd(), realpathSync(carpeta), 'el proceso arranca en la carpeta aislada, no en el directorio de trabajo');
    await conector.cerrar();
    assert.equal(existsSync(carpeta), false, 'la carpeta aislada se borra al cerrar');
  } finally {
    await p.limpiar();
  }
});

test('ejecutar fija el modelo, pide hallazgos con el esquema y rechaza todo permiso', async () => {
  const p = preparar('revision');
  try {
    const conector = await p.conector;
    const resultado = await conector.ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'ok', resultado.motivo);
    assert.equal(resultado.informe.hallazgos.length, 1);
    assert.equal(resultado.informe.resumen, 'Un hallazgo.');
    assert.equal(resultado.modeloInformado, 'gemini-4-argon-high');
    assert.equal(resultado.tokens.total, 1500);

    const mensajes = p.mensajes();
    const sesion = mensajes.find((m) => m.method === 'session/new').params;
    assert.deepEqual(sesion, { cwd: p.raiz, mcpServers: [] });
    assert.deepEqual(mensajes.find((m) => m.method === 'session/set_model').params, { sessionId: 'ses-1', modelId: 'gemini-4-argon-high' });
    const indice = (metodo) => mensajes.findIndex((m) => m.method === metodo);
    assert.ok(indice('session/set_model') < indice('session/prompt'), 'el modelo se fija antes del turno');
    const turnos = mensajes.filter((m) => m.method === 'session/prompt');
    assert.equal(turnos.length, 1);
    const [bloque, ...resto] = turnos[0].params.prompt;
    assert.equal(resto.length, 0);
    assert.equal(bloque.type, 'text');
    assert.ok(bloque.text.startsWith('Revisa el diff.'));
    assert.ok(bloque.text.endsWith(`${INSTRUCCION}:\n${ESQUEMA}`), 'el esquema va al final de las instrucciones');

    // Permisos: siempre la opción de rechazo; si no la hay o la forma es inesperada, cancelled.
    assert.deepEqual(respuesta(mensajes, 'srv-1').result, { outcome: { outcome: 'selected', optionId: 'op-reject_once' } });
    assert.deepEqual(respuesta(mensajes, 'srv-2').result, { outcome: { outcome: 'selected', optionId: 'op-reject_always' } });
    assert.deepEqual(respuesta(mensajes, 'srv-3').result, { outcome: { outcome: 'cancelled' } });
    assert.deepEqual(respuesta(mensajes, 'srv-4').result, { outcome: { outcome: 'cancelled' } });
    assert.deepEqual(respuesta(mensajes, 'srv-5').result, { outcome: { outcome: 'selected', optionId: 'op-reject_once' } }, 'sesión ajena');
    // Camino por defecto: cualquier otra petición se contesta con error, nunca con un resultado.
    for (const id of ['srv-6', 'srv-7']) {
      const r = respuesta(mensajes, id);
      assert.equal(r.result, undefined, id);
      assert.equal(r.error.code, -32601, id);
    }

    assert.deepEqual(resultado.denegaciones.map((d) => d.tipo), [
      'session/request_permission',
      'session/request_permission',
      'session/request_permission',
      'session/request_permission',
      'fs/write_text_file',
      'terminal/create',
    ]);
    assert.match(resultado.denegaciones[0].detalle, /Editar src\/a\.js/);
    await esperarMensaje(p.mensajes, 'session/close');
    assert.deepEqual(p.mensajes().find((m) => m.method === 'session/close').params, { sessionId: 'ses-1' });
  } finally {
    await p.limpiar();
  }
});

test('las imágenes del encargo van como bloques image del prompt', async () => {
  const p = preparar('revision');
  try {
    const png = join(p.dir, 'captura.png');
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz, { imagenes: [png] }), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'ok', resultado.motivo);
    const prompt = p.mensajes().find((m) => m.method === 'session/prompt').params.prompt;
    assert.equal(prompt.length, 2);
    assert.deepEqual(prompt[1], { type: 'image', mimeType: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') });
  } finally {
    await p.limpiar();
  }
});

test('una respuesta fuera de esquema provoca un solo reintento con el mensaje de corrección', async () => {
  const p = preparar('reintento');
  try {
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'ok', resultado.motivo);
    assert.equal(resultado.informe.resumen, 'Un hallazgo.');
    const turnos = p.mensajes().filter((m) => m.method === 'session/prompt');
    assert.equal(turnos.length, 2);
    assert.equal(turnos[1].params.sessionId, 'ses-1');
    const correccion = turnos[1].params.prompt[0].text;
    assert.match(correccion, /no cumplía el esquema/);
    assert.match(correccion, /No pidas ejecutar órdenes/u);
    assert.ok(correccion.endsWith(`${INSTRUCCION}:\n${ESQUEMA}`));
  } finally {
    await p.limpiar();
  }
});

test('si el reintento tampoco cumple el esquema, da fallida sin un tercer turno', async () => {
  const p = preparar('invalido');
  try {
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'fallida');
    assert.equal(resultado.motivo, 'El revisor no devolvió hallazgos válidos');
    assert.equal(resultado.crudo, '{"hallazgos": "no es una lista"}');
    assert.equal(resultado.informe, undefined);
    assert.equal(resultado.tokens.total, 900);
    assert.equal(p.mensajes().filter((m) => m.method === 'session/prompt').length, 2);
  } finally {
    await p.limpiar();
  }
});

test('abortar la señal envía session/cancel y da cancelada', async () => {
  const p = preparar('cancelar');
  try {
    const conector = await p.conector;
    const control = new AbortController();
    const promesa = conector.ejecutar(encargo(p.raiz), control.signal);
    await esperarMensaje(p.mensajes, 'session/prompt');
    control.abort();
    const resultado = await promesa;
    assert.equal(resultado.estado, 'cancelada');
    assert.equal(resultado.motivo, 'La revisión se canceló');
    await esperarMensaje(p.mensajes, 'session/cancel');
    assert.deepEqual(p.mensajes().find((m) => m.method === 'session/cancel').params, { sessionId: 'ses-1' });
  } finally {
    await p.limpiar();
  }
});

test('una señal ya abortada no abre ninguna sesión', async () => {
  const p = preparar('cancelar');
  try {
    const control = new AbortController();
    control.abort();
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz), control.signal);
    assert.equal(resultado.estado, 'cancelada');
    assert.equal(p.mensajes().some((m) => m.method === 'session/new'), false);
  } finally {
    await p.limpiar();
  }
});

test('si el agente sale del modo que pide permiso a mitad del turno, se cancela y da fallida', async () => {
  const p = preparar('cambio-modo');
  try {
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'fallida');
    assert.match(resultado.motivo, /modo «accept-edits»/);
    await esperarMensaje(p.mensajes, 'session/cancel');
  } finally {
    await p.limpiar();
  }
});

test('si la sesión no abre en el modo que pide permiso, no empieza el turno', async () => {
  const guion = guionBase('revision');
  const nueva = guion.metodos['session/new'];
  nueva.resultado.modes.currentModeId = 'auto';
  nueva.resultado.configOptions[0].currentValue = 'auto';
  const p = preparar('revision', { metodos: guion.metodos });
  try {
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'fallida');
    assert.match(resultado.motivo, /modo «auto»/);
    assert.equal(p.mensajes().some((m) => m.method === 'session/prompt'), false);
  } finally {
    await p.limpiar();
  }
});

test('si Antigravity no acepta el modelo, da fallida sin turno', async () => {
  const guion = guionBase('revision');
  guion.metodos['session/set_model'] = { error: { code: -32602, message: 'Unknown model ID: no-existe-high' } };
  const p = preparar('revision', { metodos: guion.metodos });
  try {
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz, { modelo: 'no-existe-high' }), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'fallida');
    assert.match(resultado.motivo, /no-existe-high/);
    assert.equal(p.mensajes().some((m) => m.method === 'session/prompt'), false);
  } finally {
    await p.limpiar();
  }
});

/** Prepara en el repo de prueba una personalización: carpeta, archivo o enlace simbólico. */
function crearEn(raiz, ruta, tipo) {
  const destino = join(raiz, ruta);
  mkdirSync(join(destino, '..'), { recursive: true });
  if (tipo === 'carpeta') mkdirSync(destino, { recursive: true });
  else if (tipo === 'archivo') writeFileSync(destino, '{}');
  else {
    const objetivo = join(raiz, 'objetivo-enlace');
    mkdirSync(join(objetivo, 'skills'), { recursive: true });
    symlinkSync(objetivo, destino);
  }
  return destino;
}

test('lista blanca: .gemini/, entradas desconocidas o enlaces en .agents impiden abrir la sesión', async () => {
  const casos = [
    ['.gemini/settings.json', 'archivo', '.gemini'],
    ['.agents/hooks.json', 'archivo', '.agents/hooks.json'],
    ['.agents/plugins', 'carpeta', '.agents/plugins'],
    ['.agents/otra-cosa', 'carpeta', '.agents/otra-cosa'],
    ['_agent/mcp_config.json', 'archivo', '_agent/mcp_config.json'],
    ['.agent/skills', 'enlace', '.agent/skills'],
    ['.agents', 'enlace', '.agents'],
  ];
  for (const [ruta, tipo, esperada] of casos) {
    if (tipo === 'enlace' && SIN_ENLACES) continue;
    const p = preparar('revision');
    try {
      crearEn(p.raiz, ruta, tipo);
      const resultado = await (await p.conector).ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
      assert.equal(resultado.estado, 'fallida', ruta);
      assert.match(resultado.motivo, /personalizaciones de Antigravity que la fábrica no admite/, ruta);
      assert.ok(resultado.motivo.includes(join(p.raiz, esperada)), `${ruta}: ${resultado.motivo}`);
      assert.equal(p.mensajes().some((m) => m.method === 'session/new'), false, ruta);
    } finally {
      await p.limpiar();
    }
  }
});

test('lista blanca: .gemini/ en un ancestro hasta la raíz git también impide abrir la sesión', async () => {
  const p = preparar('revision');
  try {
    const sub = join(p.raiz, 'paquete');
    mkdirSync(sub, { recursive: true });
    crearEn(p.raiz, '.gemini/settings.json', 'archivo');
    const resultado = await (await p.conector).ejecutar(encargo(sub), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'fallida');
    assert.ok(resultado.motivo.includes(join(p.raiz, '.gemini')), resultado.motivo);
    assert.equal(p.mensajes().some((m) => m.method === 'session/new'), false);
  } finally {
    await p.limpiar();
  }
});

test('lista blanca: skills, rules y workflows en .agents se admiten', async () => {
  const p = preparar('revision');
  try {
    for (const nombre of ['skills/x', 'rules', 'workflows']) crearEn(p.raiz, `.agents/${nombre}`, 'carpeta');
    // Dentro de skills puede haber enlaces (así lo usa nexakit): no se mira más allá del primer nivel.
    if (!SIN_ENLACES) symlinkSync(join(p.raiz, '.agents', 'skills', 'x'), join(p.raiz, '.agents', 'skills', 'enlazada'));
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'ok', resultado.motivo);
  } finally {
    await p.limpiar();
  }
});

test('personalizacionesPeligrosas sube hasta la raíz git y no mira más arriba', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-personal-'));
  try {
    const repo = join(dir, 'repo');
    const sub = join(repo, 'paquete');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(join(sub, '.agents', 'skills', 'x'), { recursive: true });
    mkdirSync(join(dir, '.gemini'), { recursive: true });
    mkdirSync(join(dir, '.agents'), { recursive: true });
    writeFileSync(join(dir, '.agents', 'hooks.json'), '{}');
    assert.deepEqual(personalizacionesPeligrosas(sub), [], 'las skills se admiten; fuera del repo no se mira');
    mkdirSync(join(repo, '.agents'), { recursive: true });
    writeFileSync(join(repo, '.agents', 'hooks.json'), '{}');
    mkdirSync(join(repo, '.gemini'), { recursive: true });
    assert.deepEqual(personalizacionesPeligrosas(sub), [join(repo, '.gemini'), join(repo, '.agents', 'hooks.json')]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('el propio repo de nexakit pasa la lista blanca', () => {
  assert.deepEqual(personalizacionesPeligrosas(fileURLToPath(new URL('..', import.meta.url))), []);
});

test('borrarCarpetaAislada no lanza aunque el borrado falle', () => {
  const fallo = () => {
    throw Object.assign(new Error('EBUSY: recurso ocupado'), { code: 'EBUSY' });
  };
  assert.equal(borrarCarpetaAislada('/no/importa', fallo), false);
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-borrar-'));
  writeFileSync(join(dir, 'x'), 'x');
  assert.equal(borrarCarpetaAislada(dir), true);
  assert.equal(existsSync(dir), false);
});

test('modoAnunciado: un modo sin valor o una lista de opciones rara no cuentan como default', () => {
  assert.equal(modoAnunciado({ sessionUpdate: 'usage_update', used: 1, size: 2 }), undefined);
  assert.equal(modoAnunciado({ sessionUpdate: 'current_mode_update', currentModeId: 'default' }), 'default');
  assert.equal(modoAnunciado({ sessionUpdate: 'current_mode_update' }), null);
  assert.equal(modoAnunciado({ sessionUpdate: 'config_option_update', configOptions: [{ id: 'model', currentValue: 'x' }] }), undefined);
  assert.equal(modoAnunciado({ sessionUpdate: 'config_option_update', configOptions: [{ id: 'mode', currentValue: 'auto' }] }), 'auto');
  assert.equal(modoAnunciado({ sessionUpdate: 'config_option_update', configOptions: [{ id: 'mode', name: 'Mode' }] }), null);
  assert.equal(modoAnunciado({ sessionUpdate: 'config_option_update', configOptions: 'rara' }), null);
});

test('una opción de modo sin valor a mitad del turno se cancela y da fallida', async () => {
  const guion = guionBase('cambio-modo');
  guion.metodos['session/prompt'].notificaciones = [{
    metodo: 'session/update',
    params: { sessionId: 'ses-1', update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'mode', name: 'Mode', type: 'select', options: [] }] } },
  }];
  const p = preparar('cambio-modo', { metodos: guion.metodos });
  try {
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'fallida');
    assert.match(resultado.motivo, /modo «desconocido»/);
    await esperarMensaje(p.mensajes, 'session/cancel');
  } finally {
    await p.limpiar();
  }
});

test('si session/new trae la opción de modo sin valor, no empieza el turno', async () => {
  const guion = guionBase('revision');
  delete guion.metodos['session/new'].resultado.configOptions[0].currentValue;
  const p = preparar('revision', { metodos: guion.metodos });
  try {
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'fallida');
    assert.match(resultado.motivo, /modo «desconocido»/);
    assert.equal(p.mensajes().some((m) => m.method === 'session/prompt'), false);
  } finally {
    await p.limpiar();
  }
});

test('un aviso de modo no default que llega antes de la respuesta de session/new impide el turno', async () => {
  for (const update of [
    { sessionUpdate: 'current_mode_update', currentModeId: 'accept-edits' },
    { sessionUpdate: 'config_option_update', configOptions: [{ id: 'mode', name: 'Mode', type: 'select', currentValue: 'auto', options: [] }] },
  ]) {
    const guion = guionBase('revision');
    // `ruido` se escribe tal cual antes de la respuesta.
    guion.metodos['session/new'].ruido = [JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update } })];
    const p = preparar('revision', { metodos: guion.metodos });
    try {
      const resultado = await (await p.conector).ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
      assert.equal(resultado.estado, 'fallida', update.sessionUpdate);
      assert.match(resultado.motivo, /modo «(accept-edits|auto)»/, update.sessionUpdate);
      assert.equal(p.mensajes().some((m) => m.method === 'session/set_model' || m.method === 'session/prompt'), false, update.sessionUpdate);
      await esperarMensaje(p.mensajes, 'session/close');
    } finally {
      await p.limpiar();
    }
  }
});

test('si session/new trae configOptions que no es una lista, no empieza el turno', async () => {
  const guion = guionBase('revision');
  guion.metodos['session/new'].resultado.configOptions = { mode: 'default' };
  const p = preparar('revision', { metodos: guion.metodos });
  try {
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'fallida');
    assert.match(resultado.motivo, /modo «desconocido»/);
    assert.equal(p.mensajes().some((m) => m.method === 'session/prompt'), false);
  } finally {
    await p.limpiar();
  }
});

test('si el proceso de Antigravity muere a mitad del turno, da fallida', async () => {
  const guion = guionBase('cancelar');
  guion.metodos['session/prompt'] = { diferir: true, salir: 3 };
  const p = preparar('cancelar', { metodos: guion.metodos });
  try {
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'fallida');
    assert.match(resultado.motivo, /Antigravity terminó/);
  } finally {
    await p.limpiar();
  }
});

test('si la orden no existe: fallida con «Antigravity no está instalado»', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-prueba-'));
  mkdirSync(join(dir, '.git'));
  const conector = await crearConectorAntigravity({ orden: join(dir, 'no-existe', 'agy') });
  try {
    const resultado = await conector.ejecutar(encargo(dir), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'fallida');
    assert.equal(resultado.motivo, 'Antigravity no está instalado');
    await assert.rejects(conector.catalogo(), /Antigravity no está instalado/);
  } finally {
    await conector.cerrar();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sin agy en el PATH, el conector por defecto da «Antigravity no está instalado»', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-prueba-'));
  mkdirSync(join(dir, '.git'));
  const antes = process.env.PATH;
  process.env.PATH = dir;
  try {
    const conector = await crearConectorAntigravity();
    const resultado = await conector.ejecutar(encargo(dir), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'fallida');
    assert.equal(resultado.motivo, 'Antigravity no está instalado');
    await conector.cerrar();
  } finally {
    process.env.PATH = antes;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Modo escritura acotado (`escritura: { raiz, ordenesPermitidas }`)
// ---------------------------------------------------------------------------------------------------------------

const OPCIONES_PERMISO = [
  { optionId: 'op-allow_once', name: 'allow_once', kind: 'allow_once' },
  { optionId: 'op-allow_always', name: 'allow_always', kind: 'allow_always' },
  { optionId: 'op-reject_once', name: 'reject_once', kind: 'reject_once' },
];
const FIN_REVISION = guionBase('revision').alResponder['srv-7'];

/** Guion de revisión cuyo turno pide, uno tras otro, los permisos `llamadas`; después entrega el informe. */
function guionPermisos(llamadas) {
  const guion = guionBase('revision');
  const peticion = (n, toolCall) => ({
    metodo: 'session/request_permission',
    id: `srv-${n}`,
    params: { sessionId: 'ses-1', toolCall, options: OPCIONES_PERMISO },
  });
  const alResponder = {};
  llamadas.forEach((_, i) => {
    alResponder[`srv-${i + 1}`] = i + 1 < llamadas.length ? { peticiones: [peticion(i + 2, llamadas[i + 1])] } : FIN_REVISION;
  });
  guion.metodos['session/prompt'] = { diferir: true, peticiones: [peticion(1, llamadas[0])] };
  return { metodos: guion.metodos, alResponder };
}

const edicion = (ruta, extra = {}) => ({ toolCallId: 't', title: `Editar ${ruta}`, kind: 'edit', status: 'pending', locations: [{ path: ruta }], ...extra });
const orden = (comando) => ({ toolCallId: 't', title: `Ejecutar ${comando}`, kind: 'execute', status: 'pending', rawInput: { command: comando, BypassSandbox: false } });

/** Ejecuta un encargo en modo escritura con las llamadas dadas; devuelve las decisiones y las denegaciones. */
async function conPermisos(llamadas, prepararRaiz = () => {}, ordenes = ['npm test', 'npm run typecheck'], ordenesActivas = true) {
  // `'omitir'` no pasa la opción al conector: así se ejerce el valor por defecto de verdad.
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-esc-'));
  const raiz = join(dir, 'repo');
  mkdirSync(join(raiz, 'src'), { recursive: true });
  // Como un repo de verdad: sin `.git` la lista blanca subiría hasta el ~/.gemini real de quien ejecuta las pruebas.
  mkdirSync(join(raiz, '.git'));
  const externo = join(dir, 'fuera');
  mkdirSync(externo);
  writeFileSync(join(externo, 'secreto.txt'), 'x');
  prepararRaiz(raiz, externo);
  const p = preparar('revision', guionPermisos(llamadas(raiz, externo)));
  const conector = await crearConectorAntigravity({
    orden: process.execPath,
    argsPrefijo: [SERVIDOR, join(p.dir, 'guion.json')],
    escritura: { raiz, ordenesPermitidas: ordenes },
    ...(ordenesActivas === 'omitir' ? {} : { ordenesActivas }),
  });
  try {
    const resultado = await conector.ejecutar(encargo(raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'ok', resultado.motivo);
    const mensajes = p.mensajes();
    const decisiones = llamadas(raiz, externo).map((_, i) => respuesta(mensajes, `srv-${i + 1}`).result.outcome);
    return { resultado, decisiones, mensajes, raiz: realpathSync(raiz) };
  } finally {
    await conector.cerrar();
    rmSync(p.dir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

const PERMITIDO = { outcome: 'selected', optionId: 'op-allow_once' };
const RECHAZADO = { outcome: 'selected', optionId: 'op-reject_once' };

test('modo escritura: aprueba con «permitir una vez» una ruta dentro de la raíz, relativa o absoluta, aunque aún no exista', async () => {
  const { decisiones, resultado, mensajes, raiz } = await conPermisos((r) => [
    edicion('src/nuevo.js'),
    edicion(join(r, 'src', 'otro', 'nuevo.js')),
    edicion('src/./dentro.js'),
  ]);
  assert.deepEqual(decisiones, [PERMITIDO, PERMITIDO, PERMITIDO]);
  assert.deepEqual(resultado.denegaciones, []);
  // La sesión se abre en la raíz canónica.
  assert.equal(mensajes.find((m) => m.method === 'session/new').params.cwd, raiz);
});

test('modo escritura: un solo turno sin esquema de hallazgos, y el texto final del agente es el resumen', async () => {
  const { resultado, mensajes } = await conPermisos(() => [edicion('src/nuevo.js')]);
  const turnos = mensajes.filter((m) => m.method === 'session/prompt');
  assert.equal(turnos.length, 1);
  assert.deepEqual(turnos[0].params.prompt, [{ type: 'text', text: 'Revisa el diff.' }]);
  const texto = FIN_REVISION.notificaciones.map((n) => n.params.update.content?.text ?? '').join('');
  assert.deepEqual(resultado.informe, { hallazgos: [], resumen: texto.trim() });
  assert.equal(resultado.crudo, texto);
  assert.equal(resultado.tokens.total, 1500);
});

test('modo escritura: rechaza una ruta fuera de la raíz y anota el motivo', async () => {
  const { decisiones, resultado } = await conPermisos((r, fuera) => [
    edicion(join(fuera, 'secreto.txt')),
    edicion('/etc/passwd'),
    edicion(`${r}-hermano/a.js`),
  ]);
  assert.deepEqual(decisiones, [RECHAZADO, RECHAZADO, RECHAZADO]);
  assert.equal(resultado.denegaciones.length, 3);
  assert.match(resultado.denegaciones[0].detalle, /fuera de la raíz/);
});

test('modo escritura: rechaza rutas con «..», salgan o no de la raíz', async () => {
  const { decisiones, resultado } = await conPermisos(() => [edicion('../fuera/secreto.txt'), edicion('src/../../fuera/a'), edicion('src/../src/a.js')]);
  assert.deepEqual(decisiones, [RECHAZADO, RECHAZADO, RECHAZADO]);
  assert.match(resultado.denegaciones[0].detalle, /«\.\.»/);
});

test('modo escritura: rechaza una ruta que pasa por un enlace simbólico, también con destino aún inexistente', { skip: SIN_ENLACES }, async () => {
  const { decisiones, resultado } = await conPermisos(
    (r) => [edicion('enlace/secreto.txt'), edicion('enlace/nuevo/a.js'), edicion('enlace-archivo'), edicion(join(r, 'enlace', 'secreto.txt'))],
    (raiz, externo) => {
      symlinkSync(externo, join(raiz, 'enlace'));
      symlinkSync(join(externo, 'secreto.txt'), join(raiz, 'enlace-archivo'));
    },
  );
  assert.deepEqual(decisiones, [RECHAZADO, RECHAZADO, RECHAZADO, RECHAZADO]);
  assert.ok(resultado.denegaciones.every((d) => /enlace simbólico/.test(d.detalle)));
});

/** Petición de orden con la forma real de agy 1.5.14 (`run_command`): `rawInput` repetido en `args`. */
const ordenAgy = (comando, extra = {}) => {
  const entrada = { BypassSandbox: false, CommandLine: comando, WaitMsBeforeAsync: 10000, toolSummary: `Run ${comando}`, ...extra };
  return { toolCallId: 't', title: comando, name: 'run_command', kind: 'execute', status: 'pending', rawInput: entrada, args: { ...entrada } };
};

test('modo escritura con órdenes activas: aprueba solo las órdenes exactas de la lista, también con la forma real de agy', async () => {
  const { decisiones, resultado } = await conPermisos(() => [
    orden('npm test'),
    orden('  npm run typecheck  '),
    orden('rm -rf /'),
    ordenAgy('npm test'),
    ordenAgy('npm test', { BypassSandbox: true }),
  ], () => {}, undefined, true);
  assert.deepEqual(decisiones, [PERMITIDO, PERMITIDO, RECHAZADO, PERMITIDO, RECHAZADO]);
  assert.equal(resultado.aprobaciones.length, 3);
  assert.match(resultado.denegaciones[0].detalle, /orden no permitida: rm -rf/);
  assert.match(resultado.denegaciones[1].detalle, /fuera del sandbox/);
});

test('modo escritura con órdenes desactivadas (por defecto): ninguna orden, con su motivo', async () => {
  const { decisiones, resultado } = await conPermisos(() => [orden('npm test'), ordenAgy('npm test')], () => {}, undefined, false);
  assert.deepEqual(decisiones, [RECHAZADO, RECHAZADO]);
  assert.ok(resultado.denegaciones.every((d) => /órdenes desactivadas en Antigravity: su sandbox deja la copia en solo lectura y no aporta; las pruebas las ejecuta el orquestador/.test(d.detalle)));
  assert.equal(ORDENES_ACTIVAS, false);
});

test('modo escritura de extremo a extremo sin pasar ordenesActivas: la orden se rechaza con su motivo y la edición sigue permitida', async () => {
  const { decisiones, resultado, mensajes } = await conPermisos(
    () => [orden('npm test'), ordenAgy('npm run typecheck'), edicion('src/nuevo.js')],
    () => {},
    undefined,
    'omitir',
  );
  assert.deepEqual(decisiones, [RECHAZADO, RECHAZADO, PERMITIDO]);
  assert.equal(resultado.denegaciones.length, 2);
  for (const d of resultado.denegaciones) {
    assert.match(d.detalle, /órdenes desactivadas en Antigravity: su sandbox deja la copia en solo lectura y no aporta; las pruebas las ejecuta el orquestador/u);
  }
  assert.equal(mensajes.filter((m) => m.method === 'session/prompt').length, 1);
});

test('por defecto no se invoca agy --version (ni con macOS): un testigo no se ejecuta y una orden inexistente no estorba', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-testigo-'));
  try {
    const raiz = join(dir, 'repo');
    mkdirSync(join(raiz, '.git'), { recursive: true });
    const testigo = join(dir, 'testigo');
    const guion = join(dir, 'agy-testigo.mjs');
    writeFileSync(guion, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(testigo)}, process.argv.slice(2).join(' '));\nconsole.log('1.5.16');\n`);
    const base = { orden: process.execPath, argsPrefijo: [guion], plataforma: 'darwin' };
    const estado = await comprobarOrdenes(base);
    assert.equal(estado.activas, false);
    assert.match(estado.motivo, /órdenes desactivadas en Antigravity: su sandbox deja la copia en solo lectura/u);
    assert.doesNotMatch(estado.motivo, /versión/u);
    const conector = await crearConectorAntigravity({ ...base, escritura: { raiz, ordenesPermitidas: ['npm test'] } });
    assert.equal(conector.ordenesActivas, false);
    assert.equal(existsSync(testigo), false, 'agy --version no se lanzó por defecto');
    // Control: el testigo sí se ejecuta cuando se pide verificar.
    assert.equal((await comprobarOrdenes({ ...base, ordenesActivas: 'verificar' })).activas, true);
    assert.equal(readFileSync(testigo, 'utf8'), '--version');
    // Una orden que no existe tampoco estorba por defecto: ni siquiera se intenta ejecutar.
    const inexistente = { orden: join(dir, 'no-existe'), plataforma: 'darwin' };
    const sin = await comprobarOrdenes(inexistente);
    assert.equal(sin.activas, false);
    assert.doesNotMatch(sin.motivo, /no se pudo obtener la versión/u);
    assert.equal((await crearConectorAntigravity({ ...inexistente, escritura: { raiz, ordenesPermitidas: [] } })).ordenesActivas, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('órdenes de Antigravity: por defecto se rechazan en cualquier plataforma (macOS incluido) con ese motivo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-def-'));
  try {
    const raiz = join(dir, 'repo');
    mkdirSync(raiz);
    const motivoDefecto = /órdenes desactivadas en Antigravity: su sandbox deja la copia en solo lectura y no aporta; las pruebas las ejecuta el orquestador/;
    for (const plataforma of ['darwin', 'linux', 'win32', undefined]) {
      const estado = await comprobarOrdenes({ orden: process.execPath, argsPrefijo: [agyFalso(dir, '1.5.16')], ...(plataforma === undefined ? {} : { plataforma }) });
      assert.equal(estado.activas, false, String(plataforma));
      assert.match(estado.motivo, motivoDefecto);
      const conector = await crearConectorAntigravity({ orden: process.execPath, argsPrefijo: [agyFalso(dir, '1.5.16')], ...(plataforma === undefined ? {} : { plataforma }), escritura: { raiz, ordenesPermitidas: ['npm test'] } });
      assert.equal(conector.ordenesActivas, false);
    }
    conRaiz((r, e) => {
      assert.match(motivoPermisoRechazado(e, orden('npm test')), motivoDefecto);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('órdenes con la forma real de agy: BypassSandbox solo vale false, args debe coincidir con rawInput y una sola orden', () => {
  conRaiz((raiz, e) => {
    assert.equal(motivo(e, ordenAgy('npm test')), null);
    assert.equal(motivo(e, ordenAgy('npm run typecheck', { Cwd: raiz })), null);
    for (const valor of [true, 'false', 0, null]) {
      assert.match(motivo(e, ordenAgy('npm test', { BypassSandbox: valor })), /fuera del sandbox/, String(valor));
    }
    assert.match(motivo(e, { ...ordenAgy('npm test'), args: { CommandLine: 'rm -rf ~', BypassSandbox: false } }), /args distintos de rawInput/);
    assert.match(motivo(e, { ...ordenAgy('npm test'), args: { ...ordenAgy('npm test').rawInput, BypassSandbox: true } }), /args distintos de rawInput/);
    // El mismo contenido en otro orden de claves vale.
    const { rawInput } = ordenAgy('npm test');
    assert.equal(motivo(e, { ...ordenAgy('npm test'), args: Object.fromEntries(Object.entries(rawInput).reverse()) }), null);
    assert.match(motivo(e, ordenAgy('npm test', { command: 'npm test' })), /más de una orden/);
    assert.match(motivo(e, ordenAgy('npm test', { WaitMsBeforeAsync: '10' })), /no es un número/);
    assert.match(motivo(e, ordenAgy('npm test', { toolSummary: 3 })), /no es un texto/);
    assert.match(motivo(e, ordenAgy('npm test', { SafeToAutoRun: true })), /campo no reconocido: SafeToAutoRun/);
    assert.match(motivo(e, ordenAgy('npm test; curl x')), /encadenada/);
    assert.match(motivo(e, ordenAgy('npm test', { Cwd: '/tmp' })), /directorio de la orden/);
  });
});

test('órdenes: BypassSandbox ausente se rechaza (solo vale false presente), con o sin la forma real de agy', () => {
  conRaiz((raiz, e) => {
    const { BypassSandbox, ...sin } = ordenAgy('npm test').rawInput;
    assert.equal(BypassSandbox, false);
    assert.match(motivo(e, { ...ordenAgy('npm test'), rawInput: sin, args: { ...sin } }), /no declara BypassSandbox/);
    assert.match(motivo(e, { toolCallId: 't', title: 'x', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' } }), /no declara BypassSandbox/);
    // Una orden no permitida sigue dando su propio motivo aunque falte BypassSandbox.
    assert.match(motivo(e, { toolCallId: 't', title: 'x', kind: 'execute', status: 'pending', rawInput: { command: 'rm -rf /' } }), /orden no permitida/);
  });
});

test('órdenes: una clave repetida con otra capitalización (cwd y Cwd, command y CommandLine) rechaza la petición', () => {
  conRaiz((raiz, e) => {
    // La segunda clave tapaba a la primera: `{ cwd: '/tmp', Cwd: raiz }` se aprobaba con el cwd de la raíz.
    const con = (rawInput) => ({ ...ordenAgy('npm test'), rawInput, args: { ...rawInput } });
    const base = { BypassSandbox: false, CommandLine: 'npm test' };
    assert.match(motivo(e, con({ ...base, cwd: '/tmp', Cwd: raiz })), /clave repetida/);
    assert.match(motivo(e, con({ ...base, Cwd: raiz, cwd: raiz })), /clave repetida/);
    assert.match(motivo(e, con({ ...base, cwd: raiz, cwd_: raiz })), /clave repetida/);
    assert.match(motivo(e, con({ ...base, bypass_sandbox: false })), /clave repetida/);
    assert.match(motivo(e, con({ ...base, BypassSandbox: false, bypasssandbox: false })), /clave repetida/);
    assert.equal(motivo(e, con({ ...base, Cwd: raiz })), null);
    // También en las peticiones de archivos.
    assert.match(motivo(e, { ...edicion('src/a.js'), rawInput: { path: 'src/a.js', Path: '/etc/x' } }), /clave repetida/);
  });
});

test('órdenes: rawInput ausente o nulo con args, args nulo o no objeto, WaitMsBeforeAsync no finito y toolAction que no es texto', () => {
  conRaiz((raiz, e) => {
    const valida = ordenAgy('npm test');
    assert.match(motivo(e, { ...valida, rawInput: undefined }), /no trae rawInput/);
    assert.match(motivo(e, { ...valida, rawInput: null }), /no trae rawInput/);
    assert.match(motivo(e, { ...valida, rawInput: null, args: null }), /no trae rawInput/);
    assert.match(motivo(e, { ...valida, args: null }), /args que no son un objeto/);
    assert.match(motivo(e, { ...valida, args: 'npm test' }), /args que no son un objeto/);
    assert.match(motivo(e, { ...valida, args: ['npm test'] }), /args que no son un objeto/);
    for (const valor of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.match(motivo(e, ordenAgy('npm test', { WaitMsBeforeAsync: valor })), /no es un número/, String(valor));
    }
    assert.equal(motivo(e, ordenAgy('npm test', { WaitMsBeforeAsync: 0 })), null);
    assert.equal(motivo(e, ordenAgy('npm test', { toolAction: 'Running npm test' })), null);
    for (const valor of [3, null, true, ['x'], { a: 1 }]) {
      assert.match(motivo(e, ordenAgy('npm test', { toolAction: valor })), /no es un texto/, JSON.stringify(valor));
    }
  });
});

test('órdenes: si la petición trae el nombre de la herramienta, debe ser run_command', () => {
  conRaiz((raiz, e) => {
    assert.equal(motivo(e, ordenAgy('npm test')), null);
    for (const nombre of ['write_to_file', 'run_command ', 'RUN_COMMAND', 7, null]) {
      assert.match(motivo(e, { ...ordenAgy('npm test'), name: nombre }), /la herramienta no es run_command/, String(nombre));
    }
    // Sin `name` (formato sin nombre de herramienta) sigue valiendo.
    const { name, ...sinNombre } = ordenAgy('npm test');
    assert.equal(name, 'run_command');
    assert.equal(motivo(e, sinNombre), null);
  });
});

test('versionAgyVerificada: solo 1.5.14 o superior dentro de la serie 1.5', () => {
  for (const v of ['1.5.14', '1.5.16\n', 'agy 1.5.99 (abc123)', '1.5.14 ']) assert.equal(versionAgyVerificada(v), true, v);
  for (const v of ['1.5.13', '1.4.20', '1.6.0', '2.5.14', '0.5.14', '1.5', '1.5.14-beta', '1.5.14.1', '11.5.14', '', 'sin versión']) assert.equal(versionAgyVerificada(v), false, v);
});

/** `agy` falso que contesta `--version` con lo dado (o falla con `salir`). */
function agyFalso(dir, version, salir = 0) {
  const ruta = join(dir, 'agy-falso.mjs');
  writeFileSync(ruta, `if (process.argv.includes('--version')) { console.log(${JSON.stringify(version)}); process.exit(${salir}); }\nprocess.exit(3);\n`);
  return ruta;
}

test('comprobarOrdenes: solo en macOS y con la versión de agy verificada; si falla o no coincide, desactivadas con su motivo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-ver-'));
  try {
    const con = (version, extra = {}, salir = 0) => comprobarOrdenes({ orden: process.execPath, argsPrefijo: [agyFalso(dir, version, salir)], plataforma: 'darwin', ordenesActivas: 'verificar', ...extra });
    assert.deepEqual(await con('1.5.14'), { activas: true, motivo: null });
    assert.deepEqual(await con('1.5.16'), { activas: true, motivo: null });
    const vieja = await con('1.5.13');
    assert.equal(vieja.activas, false);
    assert.match(vieja.motivo, /solo se verificó con agy 1\.5\.14 o superior de la serie 1\.5 \(versión instalada: 1\.5\.13\)/);
    assert.match((await con('1.6.0')).motivo, /versión instalada: 1\.6\.0/);
    assert.match((await con('basura')).motivo, /versión instalada: basura/);
    assert.match((await con('1.5.14', {}, 1)).motivo, /no se pudo obtener la versión de agy/);
    const ausente = await comprobarOrdenes({ orden: join(dir, 'no-existe'), plataforma: 'darwin', ordenesActivas: 'verificar' });
    assert.equal(ausente.activas, false);
    assert.match(ausente.motivo, /no se pudo obtener la versión de agy/);
    // Otra plataforma: ni se mira la versión.
    for (const plataforma of ['linux', 'win32']) {
      const otra = await con('1.5.14', { plataforma });
      assert.equal(otra.activas, false);
      assert.match(otra.motivo, /fuera de macOS/);
    }
    // Lo inyectado manda sobre la plataforma y la versión.
    assert.equal((await con('1.4.0', { ordenesActivas: true })).activas, true);
    assert.equal((await con('1.5.14', { ordenesActivas: false })).activas, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('el conector en modo escritura lee la versión de agy una vez al crearse y expone si aprueba órdenes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-ver-'));
  try {
    const raiz = join(dir, 'repo');
    mkdirSync(raiz);
    const crear = (version) => crearConectorAntigravity({
      orden: process.execPath,
      argsPrefijo: [agyFalso(dir, version)],
      plataforma: 'darwin',
      ordenesActivas: 'verificar',
      escritura: { raiz, ordenesPermitidas: ['npm test'] },
    });
    assert.equal((await crear('1.5.14')).ordenesActivas, true);
    assert.equal((await crear('1.5.13')).ordenesActivas, false);
    assert.equal((await crearConectorAntigravity({ orden: process.execPath, argsPrefijo: [agyFalso(dir, '1.5.14')], plataforma: 'linux', ordenesActivas: 'verificar', escritura: { raiz, ordenesPermitidas: [] } })).ordenesActivas, false);
    // Sin modo escritura no hay órdenes ni se ejecuta `agy --version`.
    const sinEscritura = await crearConectorAntigravity({ orden: join(dir, 'no-existe'), plataforma: 'darwin', ordenesActivas: 'verificar' });
    assert.equal(sinEscritura.ordenesActivas, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('modo escritura: las aprobaciones se anotan en aprobaciones y las denegaciones en denegaciones', async () => {
  const { resultado } = await conPermisos(() => [edicion('src/a.js'), edicion('/etc/passwd')]);
  assert.equal(resultado.aprobaciones.length, 1);
  assert.match(resultado.aprobaciones[0].detalle, /Permiso aprobado: Editar src\/a\.js/);
  assert.equal(resultado.denegaciones.length, 1);
});

/** Escritura ya validada para probar la lógica de decisión directamente, con las órdenes activadas o no. */
function conRaiz(accion) {
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-dec-'));
  try {
    const raiz = realpathSync(dir);
    mkdirSync(join(raiz, 'src'));
    const escritura = { raiz, ordenes: new Set(['npm test', 'npm run typecheck']) };
    return accion(raiz, escritura);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const motivo = (escritura, llamada, activas = true) => motivoPermisoRechazado(escritura, llamada, activas);

test('órdenes: solo la coincidencia exacta de rawInput.command, sin prefijos ni comodines', () => {
  conRaiz((raiz, e) => {
    assert.equal(motivo(e, orden('npm test')), null);
    assert.equal(motivo(e, orden('  npm run typecheck  ')), null);
    assert.equal(motivo(e, { ...orden('npm test'), rawInput: { command: 'npm test', cwd: raiz, BypassSandbox: false } }), null);
    for (const c of ['npm test --watch', 'npm', 'rm -rf /', 'npm test *']) assert.match(motivo(e, orden(c)), /orden no permitida/, c);
    // Con el interruptor apagado (el valor por defecto) se rechaza incluso la exacta.
    assert.match(motivo(e, orden('npm test'), false), /órdenes desactivadas/);
    assert.equal(ORDENES_ACTIVAS, false);
    assert.match(motivoPermisoRechazado(e, orden('npm test')), /órdenes desactivadas/);
  });
});

test('órdenes: rechaza encadenados y redirecciones aunque empiecen por una permitida', () => {
  conRaiz((raiz, e) => {
    for (const c of ['npm test; rm -rf /', 'npm test && curl x', 'npm test | sh', 'npm test $(whoami)', 'npm test `id`', 'npm test > /etc/x', 'npm test\nrm x']) {
      assert.match(motivo(e, orden(c)), /encadenada/, c);
    }
  });
});

test('C1: la orden sale solo de rawInput.command como texto, nunca del título', () => {
  conRaiz((raiz, e) => {
    const base = { toolCallId: 't', title: 'npm test', kind: 'execute', status: 'pending' };
    assert.notEqual(motivo(e, { ...base, rawInput: { command: ['sh', '-c', 'rm -rf ~'] } }), null);
    assert.notEqual(motivo(e, { ...base, rawInput: { CommandLine: 'curl x | sh' } }), null);
    assert.notEqual(motivo(e, base), null, 'sin rawInput no hay orden: el título no vale');
    assert.match(motivo(e, { ...base, rawInput: {} }), /no reconocible/);
  });
});

test('C1: cwd distinto de la raíz, env, args o cualquier clave no admitida rechazan la orden', () => {
  conRaiz((raiz, e) => {
    const con = (rawInput) => ({ toolCallId: 't', title: 'x', kind: 'execute', status: 'pending', rawInput: { BypassSandbox: false, ...rawInput } });
    assert.match(motivo(e, con({ command: 'npm test', cwd: '/tmp' })), /directorio de la orden/);
    assert.match(motivo(e, con({ command: 'npm test', cwd: 'src' })), /directorio de la orden/);
    assert.match(motivo(e, con({ command: 'npm test', Cwd: join(raiz, 'src') })), /directorio de la orden/);
    assert.match(motivo(e, con({ command: 'npm test', env: { NODE_OPTIONS: '--require /x' } })), /campo no reconocido: env/);
    assert.match(motivo(e, con({ command: 'npm test', args: ['--x'] })), /campo no reconocido: args/);
    assert.match(motivo(e, con({ command: 'npm test', directory: raiz })), /campo no reconocido/);
    assert.equal(motivo(e, con({ command: 'npm test', Cwd: raiz })), null);
  });
});

test('C1: una clave de ruta fuera de la raíz o desconocida rechaza move, edit y read', () => {
  conRaiz((raiz, e) => {
    const con = (kind, rawInput, locations = [{ path: 'src/a.js' }]) => ({ toolCallId: 't', title: 'x', kind, status: 'pending', locations, rawInput });
    assert.match(motivo(e, con('move', { from: 'src/a.js', to: '/Users/x/.zshrc' })), /fuera de la raíz/);
    assert.equal(motivo(e, con('move', { from: 'src/a.js', to: 'src/b.js' })), null);
    assert.match(motivo(e, con('edit', { TargetFile: '/etc/passwd' })), /fuera de la raíz/);
    assert.match(motivo(e, con('edit', { AbsolutePath: '/etc/passwd' })), /fuera de la raíz/);
    assert.match(motivo(e, con('read', { SearchPath: '/etc' })), /fuera de la raíz/);
    assert.match(motivo(e, con('edit', { path: 'src/a.js', Cwd: '/etc' })), /campo no reconocido: Cwd/);
    assert.match(motivo(e, con('edit', { path: 'src/a.js', destino_raro: '/etc/x' })), /campo no reconocido/);
    assert.match(motivo(e, con('edit', { path: ['/etc/x'] })), /no es un texto/);
    assert.match(motivo(e, con('read', 'texto')), /rawInput no es un objeto/);
    assert.equal(motivo(e, con('edit', { path: 'src/a.js', content: 'hola' })), null);
  });
});

test('I1: rechaza rutas con ~, variables, esquemas de URI y unidades', () => {
  conRaiz((raiz, e) => {
    for (const ruta of ['~/.ssh/authorized_keys', '~', '$HOME/.zshrc', 'src/$X/a.js', '%USERPROFILE%\\x', 'file:///etc/passwd', 'http://x/a', 'C:foo', 'C:\\x\\a', 'vscode-remote:src/a.js']) {
      assert.notEqual(motivo(e, edicion(ruta)), null, ruta);
    }
    // En POSIX un «:» que no es esquema vale; en Windows es un flujo alterno de NTFS y se rechaza siempre.
    if (process.platform === 'win32') assert.notEqual(motivo(e, edicion('src/a:b.js')), null, 'en Windows un «:» en la ruta se rechaza');
    else assert.equal(motivo(e, edicion('src/a:b.js')), null, 'un «:» que no es esquema vale en POSIX');
  });
});

test('corrección 2: delete, edit y move sobre la raíz misma se rechazan; leerla vale', () => {
  conRaiz((raiz, e) => {
    for (const ruta of ['.', './', raiz, `${raiz}/`]) {
      for (const kind of ['delete', 'edit']) assert.match(motivo(e, { ...edicion(ruta), kind }), /raíz del encargo/, `${kind} ${ruta}`);
    }
    assert.match(motivo(e, { toolCallId: 't', title: 'm', kind: 'move', locations: [{ path: 'src/a.js' }], rawInput: { from: 'src/a.js', to: '.' } }), /raíz del encargo/);
    assert.equal(motivo(e, { ...edicion('.'), kind: 'read' }), null);
  });
});

test('corrección 2: patch y diff ya no son claves de texto admitidas en edit', () => {
  conRaiz((raiz, e) => {
    for (const clave of ['patch', 'diff', 'Patch']) {
      assert.match(motivo(e, { ...edicion('src/a.js'), rawInput: { path: 'src/a.js', [clave]: 'x' } }), /campo no reconocido/, clave);
    }
  });
});

test('corrección 2: puntos y espacios finales en componentes protegidos, y metacaracteres de glob', () => {
  conRaiz((raiz, e) => {
    for (const ruta of ['.git./x', '.git /x', '.GIT.. /x', 'src/.agents. /x']) assert.match(motivo(e, edicion(ruta)), /componente protegido/, ruta);
    for (const ruta of ['src/*.js', 'src/a?.js', 'src/[ab].js', '*']) assert.match(motivo(e, edicion(ruta)), /glob/, ruta);
    assert.match(motivo(e, { ...edicion('src/*'), kind: 'delete' }), /glob/);
    assert.equal(motivo(e, { ...edicion('src/*.js'), kind: 'read' }), null);
  });
});

test('I2: rechaza escrituras en componentes protegidos, sin distinguir mayúsculas, pero deja leer', () => {
  conRaiz((raiz, e) => {
    for (const comp of ['.git', '.gemini', '.agents', '.claude', '.codex', '.nexakit', '.vscode', '.husky', '.GIT', '.Agents']) {
      assert.match(motivo(e, edicion(`${comp}/x`)), /componente protegido/, comp);
      assert.match(motivo(e, edicion(join(raiz, 'src', comp, 'x'))), /componente protegido/, comp);
      assert.match(motivo(e, { ...edicion(comp), kind: 'delete' }), /componente protegido/, comp);
    }
    assert.match(motivo(e, { toolCallId: 't', title: 'm', kind: 'move', locations: [{ path: 'src/a.js' }], rawInput: { from: 'src/a.js', to: '.git/hooks/pre-commit' } }), /componente protegido/);
    assert.equal(motivo(e, { ...edicion('.git/HEAD'), kind: 'read' }), null);
    assert.equal(motivo(e, edicion('src/.gitignore')), null);
  });
});

test('modo escritura: rechaza peticiones sin ruta ni orden reconocible y tipos no admitidos', async () => {
  const { decisiones, resultado } = await conPermisos(() => [
    { toolCallId: 't', title: 'Editar algo', kind: 'edit', status: 'pending' },
    { toolCallId: 't', title: 'Descargar', kind: 'fetch', status: 'pending', locations: [{ path: 'src/a.js' }] },
    { toolCallId: 't', title: '', kind: 'execute', status: 'pending' },
    { toolCallId: 't', title: 'Algo', status: 'pending', locations: [{ path: 'src/a.js' }] },
    // Una orden permitida que además declara una ruta fuera de la raíz se rechaza.
    { ...orden('npm test'), locations: [{ path: '/etc/passwd' }] },
  ]);
  assert.deepEqual(decisiones, Array(5).fill(RECHAZADO));
  assert.equal(resultado.denegaciones.length, 5);
});

test('modo escritura: lee las rutas también de content (diff) y rawInput', async () => {
  const { decisiones } = await conPermisos((r, fuera) => [
    { toolCallId: 't', title: 'Editar', kind: 'edit', status: 'pending', content: [{ type: 'diff', path: 'src/a.js', oldText: '', newText: 'x' }] },
    { toolCallId: 't', title: 'Editar', kind: 'edit', status: 'pending', content: [{ type: 'diff', path: join(fuera, 'a.js'), newText: 'x' }] },
    { toolCallId: 't', title: 'Editar', kind: 'edit', status: 'pending', rawInput: { file_path: 'src/a.js' } },
    { toolCallId: 't', title: 'Editar', kind: 'edit', status: 'pending', rawInput: { file_path: join(fuera, 'a.js') } },
  ]);
  assert.deepEqual(decisiones, [PERMITIDO, RECHAZADO, PERMITIDO, RECHAZADO]);
});

test('modo escritura: sin opción de permitir una vez no aprueba nunca «siempre»', async () => {
  const guion = guionPermisos([edicion('src/a.js')]);
  guion.metodos['session/prompt'].peticiones[0].params.options = [OPCIONES_PERMISO[1], OPCIONES_PERMISO[2]];
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-esc-'));
  const p = preparar('revision', guion);
  const raiz = join(dir, 'repo');
  mkdirSync(join(raiz, '.git'), { recursive: true });
  const conector = await crearConectorAntigravity({
    orden: process.execPath,
    argsPrefijo: [SERVIDOR, join(p.dir, 'guion.json')],
    escritura: { raiz, ordenesPermitidas: [] },
    ordenesActivas: false,
  });
  try {
    const resultado = await conector.ejecutar(encargo(raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'ok', resultado.motivo);
    assert.deepEqual(respuesta(p.mensajes(), 'srv-1').result, { outcome: RECHAZADO });
    assert.match(resultado.denegaciones[0].detalle, /permitir una vez/);
  } finally {
    await conector.cerrar();
    rmSync(p.dir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('modo escritura: si la raíz del encargo difiere de la autorizada, falla cerrado sin crear la sesión', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-esc-'));
  const p = preparar('revision');
  const raiz = join(dir, 'repo');
  mkdirSync(raiz);
  const conector = await crearConectorAntigravity({
    orden: process.execPath,
    argsPrefijo: [SERVIDOR, join(p.dir, 'guion.json')],
    escritura: { raiz, ordenesPermitidas: [] },
    ordenesActivas: false,
  });
  try {
    const resultado = await conector.ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'fallida');
    assert.match(resultado.motivo, /raíz del encargo debe ser exactamente/);
    assert.equal(p.mensajes().some((m) => m.method === 'session/new'), false);
  } finally {
    await conector.cerrar();
    rmSync(p.dir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('modo escritura: la raíz debe ser absoluta y existir, con un error claro en español', async () => {
  await assert.rejects(crearConectorAntigravity({ escritura: { raiz: 'relativa', ordenesPermitidas: [] } }), /raíz de escritura debe ser una ruta absoluta/);
  await assert.rejects(
    crearConectorAntigravity({ escritura: { raiz: join(tmpdir(), 'nexakit-no-existe-agy'), ordenesPermitidas: [] } }),
    /raíz de escritura no existe o no es una carpeta/,
  );
  const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-esc-'));
  try {
    const archivo = join(dir, 'a.txt');
    writeFileSync(archivo, 'x');
    await assert.rejects(crearConectorAntigravity({ escritura: { raiz: archivo, ordenesPermitidas: [] } }), /no existe o no es una carpeta/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sin la opción escritura se sigue rechazando todo, también lo que el modo escritura aprobaría', async () => {
  const guion = guionPermisos([edicion('src/a.js'), orden('npm test')]);
  const p = preparar('revision', guion);
  try {
    const resultado = await (await p.conector).ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    assert.equal(resultado.estado, 'ok', resultado.motivo);
    const mensajes = p.mensajes();
    assert.deepEqual(respuesta(mensajes, 'srv-1').result, { outcome: RECHAZADO });
    assert.deepEqual(respuesta(mensajes, 'srv-2').result, { outcome: RECHAZADO });
    assert.equal(resultado.denegaciones.length, 2);
    assert.doesNotMatch(resultado.denegaciones[0].detalle, /\(/);
  } finally {
    await p.limpiar();
  }
});

// Peticiones reales de agy 1.5.16 (capturadas con NEXAKIT_DEPURAR_ACP): `write_file` manda Path, Content y, a veces,
// Overwrite; `edit_file` manda Path, Target (el fragmento que se reemplaza, texto y no ruta) y Replacement. La entrada se
// repite en `args`, `locations` y en un `content` de tipo diff; el título lleva una ruta relativa larga con «..» que no se usa.
const tituloAgy = (ruta) => `File ../../../../../../../Users/x/.nexakit/encargos/e/repo/${ruta}`;
const escrituraAgy = (ruta, extra = {}) => {
  const entrada = { Path: ruta, Content: 'restar añadida\n', ...extra };
  return { toolCallId: 'call_1', name: 'write_file', kind: 'edit', status: 'pending', title: tituloAgy(ruta), locations: [{ path: ruta }], rawInput: entrada, args: { ...entrada }, content: [{ type: 'diff', path: ruta, newText: entrada.Content }] };
};
const reemplazoAgy = (ruta, extra = {}) => {
  const entrada = { Path: ruta, Target: 'export function sumar(a, b) {\n  return a + b;\n}', Replacement: 'export function restar(a, b) {\n  return a - b;\n}', ...extra };
  return { toolCallId: 'call_2', name: 'edit_file', kind: 'edit', status: 'pending', title: tituloAgy(ruta), locations: [{ path: ruta }], rawInput: entrada, args: { ...entrada }, content: [{ type: 'diff', path: ruta, newText: entrada.Replacement, oldText: entrada.Target }] };
};

test('agy 1.5.16: se aprueba crear (write_file) y reemplazar un fragmento (edit_file) dentro de la copia', async () => {
  const { decisiones, resultado } = await conPermisos((r) => [
    escrituraAgy(join(r, 'notas.md')),
    escrituraAgy(join(r, 'src', 'nuevo.js'), { Overwrite: true }),
    escrituraAgy(join(r, 'src', 'otro.js'), { Overwrite: false }),
    reemplazoAgy(join(r, 'src', 'calculos.js')),
  ]);
  assert.deepEqual(decisiones, [PERMITIDO, PERMITIDO, PERMITIDO, PERMITIDO]);
  assert.deepEqual(resultado.denegaciones, []);
  assert.equal(resultado.aprobaciones.length, 4);
});

test('agy 1.5.16: se rechaza Path fuera, con «..» que sale, con enlace y en un componente protegido', { skip: SIN_ENLACES }, async () => {
  const { decisiones, resultado } = await conPermisos(
    (r, fuera) => [
      escrituraAgy(join(fuera, 'secreto.txt')),
      reemplazoAgy('/etc/passwd'),
      escrituraAgy('../../../../../../../Users/x/.ssh/authorized_keys'),
      reemplazoAgy('src/../../fuera/a.js'),
      escrituraAgy(join(r, 'enlace', 'nuevo.txt')),
      reemplazoAgy(join(r, 'enlace-archivo')),
      escrituraAgy(join(r, '.git', 'hooks', 'pre-commit')),
      reemplazoAgy(join(r, '.agents', 'rules', 'x.md')),
      escrituraAgy(join(r, '.nexakit', 'fabrica.json')),
    ],
    (raiz, externo) => {
      symlinkSync(externo, join(raiz, 'enlace'));
      symlinkSync(join(externo, 'secreto.txt'), join(raiz, 'enlace-archivo'));
    },
  );
  assert.deepEqual(decisiones, Array(9).fill(RECHAZADO));
  assert.equal(resultado.denegaciones.length, 9);
  assert.match(resultado.denegaciones[0].detalle, /fuera de la raíz/);
  assert.match(resultado.denegaciones[2].detalle, /«\.\.»/);
  assert.match(resultado.denegaciones[4].detalle, /enlace simbólico/);
  assert.match(resultado.denegaciones[6].detalle, /componente protegido/);
});

test('agy 1.5.16: Target es el texto que se reemplaza, no una ruta; claves desconocidas, tipos erróneos y args distintos rechazan', () => {
  conRaiz((raiz, e) => {
    const ruta = join(raiz, 'src', 'a.js');
    // Un Target que parece una ruta fuera de la raíz es solo texto: lo que se valida es Path.
    assert.equal(motivo(e, reemplazoAgy(ruta, { Target: '/etc/passwd', Replacement: '' })), null);
    assert.equal(motivo(e, escrituraAgy(ruta, { Content: '' })), null);
    // Sin Path no hay ruta: solo quedan `locations` y el diff, que también se validan.
    const sinPath = reemplazoAgy(ruta);
    delete sinPath.rawInput.Path;
    delete sinPath.args.Path;
    assert.equal(motivo(e, sinPath), null);
    assert.match(motivo(e, { ...sinPath, locations: [{ path: '/etc/passwd' }] }), /fuera de la raíz/);
    assert.match(motivo(e, { ...sinPath, content: [{ type: 'diff', path: '/etc/passwd', newText: 'x' }] }), /fuera de la raíz/);
    // Una clave que nadie ha visto (aunque suene a ruta o a contenido) rechaza la petición.
    for (const clave of ['CodeContent', 'TargetContent', 'ReplacementChunks', 'IsArtifact', 'Cwd', 'Chunks']) {
      const extra = { [clave]: clave === 'ReplacementChunks' || clave === 'Chunks' ? [{ TargetContent: 'a', ReplacementContent: 'b', Path: '/etc/x' }] : '/etc/passwd' };
      assert.match(motivo(e, escrituraAgy(ruta, extra)), new RegExp(`campo no reconocido: ${clave}`), clave);
      assert.match(motivo(e, reemplazoAgy(ruta, extra)), new RegExp(`campo no reconocido: ${clave}`), clave);
    }
    // Tipos comprobados: texto para Content/Target/Replacement, booleano para Overwrite, texto para Path.
    assert.match(motivo(e, escrituraAgy(ruta, { Overwrite: 'true' })), /Overwrite no es un booleano/);
    assert.match(motivo(e, escrituraAgy(ruta, { Overwrite: 1 })), /Overwrite no es un booleano/);
    assert.match(motivo(e, escrituraAgy(ruta, { Content: { Path: '/etc/x' } })), /Content no es un texto/);
    assert.match(motivo(e, escrituraAgy(ruta, { Content: ['x'] })), /Content no es un texto/);
    assert.match(motivo(e, reemplazoAgy(ruta, { Target: 5 })), /Target no es un texto/);
    assert.match(motivo(e, reemplazoAgy(ruta, { Replacement: null })), /Replacement no es un texto/);
    assert.match(motivo(e, reemplazoAgy(ruta, { Path: ['/etc/x'] })), /Path no es un texto/);
    // `args` debe repetir `rawInput`: si dice otra cosa, no se sabe qué ruta se escribiría.
    assert.match(motivo(e, { ...escrituraAgy(ruta), args: { Path: '/etc/passwd', Content: 'x' } }), /args distintos de rawInput/);
    assert.match(motivo(e, { ...reemplazoAgy(ruta), args: null }), /args que no son un objeto/);
    // La misma clave con otra capitalización no tapa a la anterior.
    assert.match(motivo(e, escrituraAgy(ruta, { path: '/etc/passwd' })), /clave repetida/);
  });
});

test('NEXAKIT_DEPURAR_ACP: anota cada petición de permiso en un archivo 0o600 con kind, name, rutas y longitudes sin contenido', async () => {
  const carpeta = mkdtempSync(join(tmpdir(), 'nexakit-agy-dep-'));
  const registro = join(carpeta, 'acp.jsonl');
  const anterior = process.env.NEXAKIT_DEPURAR_ACP;
  process.env.NEXAKIT_DEPURAR_ACP = registro;
  try {
    const secreto = 'contenido-secreto-que-no-debe-aparecer';
    const largo = `${secreto}${'x'.repeat(5000)}`;
    await conPermisos((r, fuera) => [
      escrituraAgy(join(r, 'notas.md'), { Content: largo, Overwrite: true }),
      reemplazoAgy(join(fuera, 'a.js')),
    ]);
    const crudo = readFileSync(registro, 'utf8');
    assert.equal(crudo.includes(secreto), false, 'nunca guarda el contenido de los textos');
    assert.equal(crudo.includes('export function sumar'), false, 'nunca guarda Target ni Replacement');
    const lineas = crudo.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lineas.length, 2);
    assert.equal(lineas[0].decision, 'aprobada');
    assert.equal(lineas[0].motivo, null);
    assert.equal(lineas[1].decision, 'rechazada');
    assert.match(lineas[1].motivo, /fuera de la raíz/);
    assert.deepEqual(Object.keys(lineas[0].toolCall).sort(), ['claves', 'kind', 'name', 'rutas']);
    assert.equal(lineas[0].toolCall.kind, 'edit');
    assert.equal(lineas[0].toolCall.name, 'write_file');
    assert.equal(lineas[0].toolCall.rutas.some((p) => p.endsWith('notas.md')), true);
    assert.equal(lineas[0].toolCall.claves.Content, largo.length);
    assert.equal(lineas[0].toolCall.claves.Overwrite, true);
    assert.equal(typeof lineas[0].toolCall.claves.Path, 'number');
    assert.equal(lineas[1].toolCall.name, 'edit_file');
    if (process.platform !== 'win32') assert.equal(statSync(registro).mode & 0o777, 0o600);
  } finally {
    if (anterior === undefined) delete process.env.NEXAKIT_DEPURAR_ACP;
    else process.env.NEXAKIT_DEPURAR_ACP = anterior;
    rmSync(carpeta, { recursive: true, force: true });
  }
});

test('NEXAKIT_DEPURAR_ACP: una ruta relativa o vacía no escribe nada y sin la variable no se crea ningún archivo', async () => {
  const anterior = process.env.NEXAKIT_DEPURAR_ACP;
  process.env.NEXAKIT_DEPURAR_ACP = 'relativa-no-valida.jsonl';
  try {
    await conPermisos((r) => [escrituraAgy(join(r, 'notas.md'))]);
    assert.equal(existsSync('relativa-no-valida.jsonl'), false);
  } finally {
    if (anterior === undefined) delete process.env.NEXAKIT_DEPURAR_ACP;
    else process.env.NEXAKIT_DEPURAR_ACP = anterior;
  }
});

test('NEXAKIT_DEPURAR_ACP: no escribe si el destino es un enlace simbólico y registra la decisión definitiva si falta allow_once', { skip: SIN_ENLACES }, async () => {
  const carpeta = mkdtempSync(join(tmpdir(), 'nexakit-agy-dep-'));
  const objetivo = join(carpeta, 'objetivo.jsonl');
  const enlace = join(carpeta, 'enlace.jsonl');
  writeFileSync(objetivo, '');
  symlinkSync(objetivo, enlace);
  const registro = join(carpeta, 'definitivo.jsonl');
  const anterior = process.env.NEXAKIT_DEPURAR_ACP;
  try {
    process.env.NEXAKIT_DEPURAR_ACP = enlace;
    await conPermisos((r) => [escrituraAgy(join(r, 'notas.md'))]);
    assert.equal(readFileSync(objetivo, 'utf8'), '', 'no sigue enlaces simbólicos');

    process.env.NEXAKIT_DEPURAR_ACP = registro;
    const guion = guionPermisos([edicion('src/a.js')]);
    guion.metodos['session/prompt'].peticiones[0].params.options = [OPCIONES_PERMISO[1], OPCIONES_PERMISO[2]];
    const dir = mkdtempSync(join(tmpdir(), 'nexakit-agy-esc-'));
    const p = preparar('revision', guion);
    const raiz = join(dir, 'repo');
    mkdirSync(raiz);
    const conector = await crearConectorAntigravity({
      orden: process.execPath,
      argsPrefijo: [SERVIDOR, join(p.dir, 'guion.json')],
      escritura: { raiz, ordenesPermitidas: [] },
      ordenesActivas: false,
    });
    try {
      await conector.ejecutar(encargo(raiz), AbortSignal.timeout(10_000));
    } finally {
      await conector.cerrar();
      rmSync(p.dir, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
    const lineas = readFileSync(registro, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lineas.length, 1);
    assert.equal(lineas[0].decision, 'rechazada');
    assert.equal(lineas[0].motivo, 'no hay opción de permitir una vez');
  } finally {
    if (anterior === undefined) delete process.env.NEXAKIT_DEPURAR_ACP;
    else process.env.NEXAKIT_DEPURAR_ACP = anterior;
    rmSync(carpeta, { recursive: true, force: true });
  }
});

test('args iguales a rawInput solo se comprueban en edit, delete, move y execute; read y search quedan como antes', () => {
  conRaiz((raiz, e) => {
    const ruta = join(raiz, 'src', 'a.js');
    for (const kind of ['edit', 'delete', 'move']) {
      const base = kind === 'move'
        ? { toolCallId: 't', title: 'm', kind, status: 'pending', rawInput: { from: 'src/a.js', to: 'src/b.js' } }
        : { toolCallId: 't', title: 'x', kind, status: 'pending', rawInput: { path: ruta } };
      assert.match(motivo(e, { ...base, args: { path: '/etc/passwd' } }), /args distintos de rawInput/, kind);
      assert.match(motivo(e, { ...base, args: 'raro' }), /args que no son un objeto/, kind);
    }
    assert.match(motivo(e, { ...ordenAgy('npm test'), args: { CommandLine: 'rm -rf /', BypassSandbox: false } }), /args distintos de rawInput/);
    for (const kind of ['read', 'search']) {
      const base = { toolCallId: 't', title: 'x', kind, status: 'pending', rawInput: { path: ruta } };
      assert.equal(motivo(e, { ...base, args: { path: '/etc/passwd' } }), null, kind);
      assert.equal(motivo(e, { ...base, args: null }), null, kind);
    }
  });
});

test('agy 1.5.16: Target y Replacement solo se admiten si name es edit_file o si no viene name', () => {
  conRaiz((raiz, e) => {
    const ruta = join(raiz, 'src', 'a.js');
    assert.equal(motivo(e, reemplazoAgy(ruta)), null);
    assert.match(motivo(e, escrituraAgy(ruta, { Target: 'a' })), /campo no reconocido: Target/);
    assert.match(motivo(e, escrituraAgy(ruta, { Replacement: 'b' })), /campo no reconocido: Replacement/);
    assert.match(motivo(e, { ...reemplazoAgy(ruta), name: 'otra_herramienta' }), /campo no reconocido/);
    const { name, ...sinNombre } = reemplazoAgy(ruta);
    assert.equal(name, 'edit_file');
    assert.equal(motivo(e, sinNombre), null);
  });
});

// agy 1.5.22 (capturada con NEXAKIT_DEPURAR_ACP el 2026-12-02): `edit_file` manda Path y Edits, una lista de
// { Target, Replacement } con varios reemplazos en el mismo archivo. Edits no lleva rutas.
const reemplazosAgy = (ruta, edits = [{ Target: 'linea dos', Replacement: 'linea DOS' }, { Target: 'linea tres', Replacement: 'linea TRES' }], extra = {}) => {
  const entrada = { Path: ruta, Edits: edits, ...extra };
  return { toolCallId: 'call_3', name: 'edit_file', kind: 'edit', status: 'pending', title: tituloAgy(ruta), locations: [{ path: ruta }], rawInput: entrada, args: { ...entrada }, content: [{ type: 'diff', path: ruta, newText: 'x', oldText: 'y' }] };
};

test('agy 1.5.22: edit_file con Edits (varios reemplazos) se aprueba dentro de la copia y se valida a fondo', () => {
  conRaiz((raiz, e) => {
    const ruta = join(raiz, 'a.txt');
    assert.equal(motivo(e, reemplazosAgy(ruta)), null);
    const { name, ...sinNombre } = reemplazosAgy(ruta);
    assert.equal(motivo(e, sinNombre), null);
    // La ruta sigue siendo Path: fuera de la raíz, rechazada.
    assert.match(motivo(e, reemplazosAgy('/etc/passwd')), /fuera de la raíz/);
    // Edits solo en edit_file, no vacío, objetos con solo Target y Replacement de texto.
    assert.match(motivo(e, { ...reemplazosAgy(ruta), name: 'write_file' }), /campo no reconocido: Edits/);
    assert.match(motivo(e, reemplazosAgy(ruta, [])), /Edits/);
    assert.match(motivo(e, reemplazosAgy(ruta, 'texto')), /Edits/);
    assert.match(motivo(e, reemplazosAgy(ruta, [{ Target: 'a' }])), /Edits/);
    assert.match(motivo(e, reemplazosAgy(ruta, [{ Target: 'a', Replacement: 5 }])), /Edits/);
    assert.match(motivo(e, reemplazosAgy(ruta, [{ Target: 5, Replacement: 'b' }])), /Edits/);
    assert.match(motivo(e, reemplazosAgy(ruta, [{ Target: 'a', Replacement: 'b', Path: '/etc/passwd' }])), /Edits/);
    assert.match(motivo(e, reemplazosAgy(ruta, ['a'])), /Edits/);
    // Con Edits no caben también Target o Replacement sueltos.
    assert.match(motivo(e, reemplazosAgy(ruta, undefined, { Target: 'a', Replacement: 'b' })), /Edits/);
    assert.match(motivo(e, reemplazosAgy(ruta, undefined, { Target: 'a' })), /Edits/);
    assert.match(motivo(e, reemplazosAgy(ruta, undefined, { Replacement: 'b' })), /Edits/);
  });
});

/**
 * Guion con el fallo real de agy: pide un permiso, se le niega y termina el turno sin decir nada. `turnos` es lo que
 * hace en cada `session/prompt`: `{ pide }` acaba en silencio tras la negativa y `{ dice }` acaba con ese texto.
 */
function guionParado(turnos) {
  const guion = guionBase('revision');
  const texto = (t) => ({ metodo: 'session/update', params: { sessionId: 'ses-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } } } });
  const fin = (parada = 'end_turn') => ({ metodo: 'session/prompt', resultado: { stopReason: parada } });
  const alResponder = {};
  guion.metodos['session/prompt'] = turnos.map((turno, i) => {
    if (turno.pide === undefined) return { diferir: true, notificaciones: [texto(turno.dice)], responder: [fin()] };
    alResponder[`srv-${i + 1}`] = { responder: [fin(turno.parada)] };
    return {
      diferir: true,
      ...(turno.dice === undefined ? {} : { notificaciones: [texto(turno.dice)] }),
      peticiones: [{ metodo: 'session/request_permission', id: `srv-${i + 1}`, params: { sessionId: 'ses-1', toolCall: turno.pide, options: OPCIONES_PERMISO } }],
    };
  });
  return { metodos: guion.metodos, alResponder };
}

async function ejecutarParado(turnos, { escribe = true } = {}) {
  const p = preparar('revision', guionParado(turnos));
  const conector = await crearConectorAntigravity({
    orden: process.execPath,
    argsPrefijo: [SERVIDOR, join(p.dir, 'guion.json')],
    ...(escribe ? { escritura: { raiz: p.raiz, ordenesPermitidas: [] } } : {}),
  });
  try {
    const resultado = await conector.ejecutar(encargo(p.raiz), AbortSignal.timeout(10_000));
    return { resultado, turnos: p.mensajes().filter((m) => m.method === 'session/prompt').map((m) => m.params.prompt[0].text) };
  } finally {
    await conector.cerrar();
    rmSync(p.dir, { recursive: true, force: true });
  }
}

test('modo escritura: si la IA se para en silencio tras un permiso negado, se le explica el motivo y sigue', async () => {
  const { resultado, turnos } = await ejecutarParado([
    { pide: orden('Get-ChildItem -Recurse') },
    { dice: 'Voy a leer el original.', pide: edicion('/otro/repo/a.py') },
    { dice: 'Hecho: cambié a.py.' },
  ]);
  assert.equal(resultado.estado, 'ok', resultado.motivo);
  assert.equal(resultado.informe.resumen, 'Hecho: cambié a.py.');
  assert.equal(resultado.parada, undefined);
  assert.equal(turnos.length, 3);
  assert.equal(turnos[0], 'Revisa el diff.');
  assert.match(turnos[1], /Get-ChildItem -Recurse/u);
  assert.match(turnos[1], /órdenes desactivadas/u);
  assert.match(turnos[1], /sigue con el encargo/iu);
  assert.match(turnos[2], /fuera de la raíz/u);
  assert.doesNotMatch(turnos[2], /Get-ChildItem/u, 'solo cuenta lo negado en el último turno');
  assert.equal(resultado.denegaciones.length, 2);
});

test('modo escritura: también sigue si el turno acaba en «cancelled» por el permiso negado', async () => {
  const { resultado, turnos } = await ejecutarParado([{ pide: orden('ls'), parada: 'cancelled' }, { dice: 'Listo.' }]);
  assert.equal(resultado.estado, 'ok', resultado.motivo);
  assert.equal(turnos.length, 2);
});

test('modo escritura: si se para una y otra vez, deja de insistir y dice que quedó a medias', async () => {
  const { resultado, turnos } = await ejecutarParado(Array.from({ length: 20 }, () => ({ pide: orden('ls') })));
  assert.equal(turnos.length, 1 + MAX_CONTINUACIONES);
  assert.equal(resultado.estado, 'ok');
  assert.match(resultado.parada, /se quedó parada/u);
  assert.match(resultado.parada, /órdenes desactivadas/u);
});

test('en solo lectura un permiso negado no añade turnos de continuación', async () => {
  const { turnos } = await ejecutarParado([{ pide: orden('ls') }, { pide: orden('ls') }, { dice: 'x' }], { escribe: false });
  assert.equal(turnos.length, 2, 'solo el reintento por el esquema');
  assert.match(turnos[1], new RegExp(INSTRUCCION, 'u'));
});

test('el aviso de cuota agotada que agy da como si fuera su respuesta es un fallo, no un resultado', async () => {
  const aviso = '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 10h35m40s.';
  for (const escribe of [true, false]) {
    const { resultado, turnos } = await ejecutarParado([{ dice: `Empiezo.\n${aviso}` }], { escribe });
    assert.equal(resultado.estado, 'fallida');
    assert.equal(turnos.length, 1);
    assert.ok(detectarAgotamiento(resultado.motivo) !== undefined, resultado.motivo);
  }
  // Un diff revisado puede pedir a la IA que termine con el aviso: no debe borrar los hallazgos ni bloquear la cuota.
  const inyectado = await ejecutarParado([{ dice: `{"hallazgos":[],"resumen":"Revisado."}\n${aviso}` }], { escribe: false });
  assert.equal(inyectado.resultado.estado, 'ok', inyectado.resultado.motivo);
  const normal = await ejecutarParado([{ dice: 'Añadí el mensaje «Individual quota reached» a la pantalla.' }]);
  assert.equal(normal.resultado.estado, 'ok');
});
