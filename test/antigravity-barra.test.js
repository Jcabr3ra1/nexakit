import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { fileSymlinkSkipReason } from '../testing/symlink-capability.js';

const SIN_ENLACES = process.platform === 'win32' || fileSymlinkSkipReason();
const barraUrl = new URL('../src/antigravity-barra.js', import.meta.url);
const mod = async () => import(barraUrl);

test('formatAntigravityStatusLine renders Claude-style bar with model, effort, context gauge, cache, and quota', async () => {
  const { formatAntigravityStatusLine } = await mod();
  const now = Date.parse('2026-11-14T10:00:00Z');
  const out = formatAntigravityStatusLine({
    model: { id: 'Gemini 4 Hydrogen (High)', display_name: 'Gemini 4 Hydrogen (High)', effort: 'high' },
    context_window: {
      used_percentage: 42,
      current_usage: { input_tokens: 1000, cache_read_input_tokens: 9000 },
    },
    quota: {
      pro: { remaining_fraction: 0.72, reset_in_seconds: 3600 },
    },
    cycle_mode: 'plan',
    sandbox: { enabled: true },
  }, { color: false, now });

  assert.match(out, /^▐Gemini 4 Hydrogen▌ ▁▂▄▆█ high/u);
  assert.match(out, /caché 90%/u);
  assert.match(out, /ctx ━━━─── 42%/u);
  assert.match(out, /cuota ━╸── 28%/u);
  assert.doesNotMatch(out, /↻/u, 'reset time should not appear when quota is below 60%');
  assert.match(out, /\bplan\b/u);
  assert.match(out, /\bsandbox\b/u);
});

test('shows quota reset time in local format when quota usage reaches warning threshold', async () => {
  const { formatAntigravityStatusLine } = await mod();
  const now = new Date(2026, 10, 14, 10, 0, 0).getTime();
  const laterToday = new Date(2026, 10, 14, 15, 30, 0).toISOString();
  const out = formatAntigravityStatusLine({
    model: { id: 'gemini-4-carbon-high', effort: 'high' },
    context_window: { used_percentage: 85 },
    quota: {
      low: { remaining_fraction: 0.9, reset_time: laterToday },
      tight: { remaining_fraction: 0.15, reset_time: laterToday },
      ignored: { remaining_fraction: 0.0, disabled: true },
    },
  }, { color: false, now });

  assert.match(out, /cuota ━━━╸ 85% ↻ 15:30/u);
  assert.match(out, /ctx ━━━━━╸ 85%/u);
});

test('renders recommendation state (checkmark or arrow) and up to 4 subagent rows', async () => {
  const { formatAntigravityStatusLine } = await mod();
  const match = formatAntigravityStatusLine({
    model: { display_name: 'Gemini 4 Hydrogen (Medium)', effort: 'medium' },
  }, {
    color: false,
    recommendation: { level: 'Normal', family: 'hydrogen', effort: 'medium', label: 'Hydrogen · medium' },
  });
  assert.match(match, /▐Gemini 4 Hydrogen▌ ▁▂▄▆█ medium ✓/u);

  const change = formatAntigravityStatusLine({
    model: { display_name: 'Gemini 4 Hydrogen (Medium)', effort: 'medium' },
    subagents: [
      { name: 'a1', role: 'extra', status: 'completed' },
      { name: 'niveles:nivel-ligero', role: 'busca archivos', status: 'completed' },
      { name: 'niveles:revisor-de-calidad', role: 'revisa diff', status: 'running' },
      { name: 'investigador', role: 'lee docs oficiales', status: 'running' },
      { name: 'cazador', role: 'revisa ci', status: 'failed' },
    ],
  }, {
    color: false,
    recommendation: { level: 'Alto', family: 'carbon', effort: 'high', label: 'Carbon · high' },
  });

  const lines = change.split('\n');
  assert.equal(lines.length, 5, 'main line plus last 4 subagents');
  assert.match(lines[0], /▐→ Carbon · high▌/u);
  // Modo completo: nunca propone delegar ni bajar de modelo.
  const down = formatAntigravityStatusLine({ model: { display_name: 'Gemini 4 Hydrogen (Medium)', effort: 'medium' } }, {
    color: false,
    recommendation: { level: 'Ligero', family: 'flash', effort: 'low', delegate: 'nivel-ligero', label: 'Flash · low' },
  });
  assert.match(down, /✓/u);
  assert.doesNotMatch(down, /delega|Flash/u);
  assert.doesNotMatch(change, /\ba1\b/u, 'oldest subagent trimmed when > 4');
  assert.match(lines[1], /^  ↳ ligero\s+busca archivos\s+✓$/u);
  assert.match(lines[2], /^  ↳ revisor-de-calidad\s+revisa diff\s+●$/u);
  assert.match(lines[4], /^  ↳ cazador\s+revisa ci\s+✗$/u);
});

test('handles empty, null, zero-window, single-effort models, and Gemini cache counters safely', async () => {
  const { formatAntigravityStatusLine } = await mod();
  const empty = formatAntigravityStatusLine({}, { color: false });
  assert.equal(empty, 'modelo ?');

  const singleEffort = formatAntigravityStatusLine({
    model: { display_name: 'Gemini 3.7 Flash' },
    context_window: {
      used_percentage: 25,
      current_usage: { prompt_token_count: 2000, cached_content_token_count: 8000 },
    },
  }, { color: false });
  assert.match(singleEffort, /^▐Gemini 3\.7 Flash▌\s+caché 80%\s+ctx ━╸──── 25%$/u);
  assert.doesNotMatch(singleEffort, /esfuerzo \?/u);

  const zeroCtx = formatAntigravityStatusLine({
    model: null,
    context_window: { context_window_size: 0, total_input_tokens: 100, current_usage: null },
    quota: { a: { disabled: true, remaining_fraction: 0.1 } },
  }, { color: false });
  assert.equal(zeroCtx, 'modelo ?');
  assert.doesNotMatch(zeroCtx, /NaN|Infinity|caché|cuota|ctx/u);

  const colored = formatAntigravityStatusLine({
    model: { display_name: 'Gemini 4 Flash', effort: 'low' },
    context_window: { used_percentage: 20 },
  }, { color: true });
  assert.match(colored, /\x1b\[/u);
  assert.match(colored, /\x1b\[1;30;46m/u, 'el modelo va sobre fondo de color');
});

test('Antigravity pinta las estaciones de la fábrica y lee activo.json sin seguir enlaces', async () => {
  const { formatAntigravityStatusLine, leerActivoDeFabrica } = await mod();
  const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'nexakit-barra-'));
  try {
    const now = Date.parse('2026-11-15T10:00:00Z');
    const activo = {
      pid: process.pid, id: 'r', repo: 'x', actualizado: '2026-11-15T09:59:00Z',
      estaciones: [
        { estacion: 'implementar', ia: 'codex', modelo: 'gpt-5.5', esfuerzo: 'high', estado: 'en-curso', tokens: 900 },
        { estacion: 'revisar', ia: 'antigravity', modelo: 'Gemini 4', esfuerzo: 'low', estado: 'fallida', tokens: 0 },
      ],
    };
    assert.equal(leerActivoDeFabrica(home), null, 'ausente');
    const base = join(home, '.nexakit', 'fabrica');
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, 'activo.json'), JSON.stringify(activo));
    const leido = leerActivoDeFabrica(home);
    assert.equal(leido.estaciones.length, 2);
    const lineas = formatAntigravityStatusLine({}, { color: false, now, fabrica: leido }).split('\n');
    assert.equal(lineas.length, 3);
    assert.match(lineas[1], /↳ implementar +codex gpt-5\.5 high +● +900 tokens/u);
    assert.match(lineas[2], /↳ revisar +agy Gemini 4 low +✗/u);

    writeFileSync(join(base, 'activo.json'), JSON.stringify({ ...activo, pid: 2 ** 22 + 7 }));
    assert.equal(leerActivoDeFabrica(home), null, 'proceso muerto');
    writeFileSync(join(base, 'activo.json'), `{"estaciones":[],"x":"${'a'.repeat(70 * 1024)}"}`);
    assert.equal(leerActivoDeFabrica(home), null, 'más de 64 KiB');
    writeFileSync(join(base, 'activo.json'), '{roto');
    assert.equal(leerActivoDeFabrica(home), null, 'inválido');
    if (!SIN_ENLACES) {
      rmSync(join(base, 'activo.json'));
      writeFileSync(join(home, 'otro.json'), JSON.stringify(activo));
      symlinkSync(join(home, 'otro.json'), join(base, 'activo.json'));
      assert.equal(leerActivoDeFabrica(home), null, 'enlace simbólico');
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Antigravity limpia el texto de la fábrica y alinea sus filas con las de los subagentes', async () => {
  const { formatAntigravityStatusLine } = await mod();
  const now = Date.parse('2026-11-15T10:00:00Z');
  const fabrica = {
    actualizado: '2026-11-15T10:00:00Z',
    estaciones: [
      { estacion: 'x\x1b]0;t\x07y', ia: 'codex', modelo: '\x1b[2Jm', esfuerzo: 'low', estado: 'ok', tokens: 0 },
      { estacion: 'mala', ia: 'constructor', modelo: 'm', esfuerzo: null, estado: 'ok', tokens: 0 },
    ],
  };
  const payload = { subagents: [{ name: 'niveles:nivel-normal', role: 'implementar', status: 'running' }] };
  const out = formatAntigravityStatusLine(payload, { color: true, now, fabrica });
  assert.doesNotMatch(out.replace(/\x1b\[[0-9;]*m/gu, ''), /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u);
  const [, a, b, ...resto] = formatAntigravityStatusLine(payload, { color: false, now, fabrica }).split('\n');
  assert.equal(resto.length, 0);
  assert.match(a, /●$/u);
  assert.match(b, /✓$/u);
  assert.equal(a.length, b.length, 'el icono queda en la misma columna');
});

test('la barra guarda la cuota de Antigravity en un home temporal y no escribe dos veces seguidas con el mismo dato', async (t) => {
  const { formatAntigravityStatusLine, esperarCuotaDeBarra } = await mod();
  const { leerCuotas } = await import('../dist/fabrica/cuotas.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'nexakit-barra-cuota-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const now = Date.parse('2026-11-30T10:00:00.000Z');
  const resetTime = '2026-11-30T15:00:00.000Z';
  const payload = { quota: { pro: { remaining_fraction: 0.4, reset_time: resetTime } } };

  formatAntigravityStatusLine(payload, { color: false, now, home });
  await esperarCuotaDeBarra();
  assert.deepEqual(leerCuotas(home).antigravity, {
    porcentajeUsado: 60,
    porcentajeMinimoUsado: 60,
    reinicio: resetTime,
    fuente: 'barra',
    fecha: '2026-11-30T10:00:00.000Z',
  });

  formatAntigravityStatusLine(payload, { color: false, now: now + 10_000, home });
  await esperarCuotaDeBarra();
  assert.equal(leerCuotas(home).antigravity.fecha, '2026-11-30T10:00:00.000Z');

  formatAntigravityStatusLine(payload, { color: false, now: now + 60_000, home });
  await esperarCuotaDeBarra();
  assert.equal(leerCuotas(home).antigravity.fecha, '2026-11-30T10:01:00.000Z');

  formatAntigravityStatusLine({ quota: { pro: { remaining_fraction: 0.25, reset_time: resetTime } } }, { color: false, now: now + 65_000, home });
  await esperarCuotaDeBarra();
  assert.equal(leerCuotas(home).antigravity.porcentajeUsado, 75);
  assert.equal(leerCuotas(home).antigravity.fecha, '2026-11-30T10:01:05.000Z');
});

test('la barra guarda ambos extremos y solo agota la cuota cuando todos los cubos llegan al 95 %', async (t) => {
  const { formatAntigravityStatusLine, esperarCuotaDeBarra } = await mod();
  const { leerCuotas, estadoCuota } = await import('../dist/fabrica/cuotas.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'nexakit-barra-cubos-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const now = Date.parse('2026-11-30T10:00:00Z');
  const reinicio = '2026-11-30T11:00:00.000Z';
  const escribir = async (restante) => {
    formatAntigravityStatusLine({ quota: {
      pro: { remaining_fraction: 0.01, reset_time: reinicio },
      flash: { remaining_fraction: restante, reset_time: reinicio },
      inactivo: { remaining_fraction: 1, disabled: true },
    } }, { color: false, home, now });
    await esperarCuotaDeBarra();
    return leerCuotas(home).antigravity;
  };
  const parcial = await escribir(0.054);
  assert.equal(parcial.porcentajeUsado, 99);
  assert.equal(parcial.porcentajeMinimoUsado, 94.6);
  assert.equal(estadoCuota(parcial, now).agotadaHasta, undefined);
  const todos = await escribir(0.05);
  assert.equal(todos.porcentajeMinimoUsado, 95);
  assert.equal(estadoCuota(todos, now).agotadaHasta, reinicio);
});

test('la barra difiere la importación del escritor y entrega las escrituras en orden', async (t) => {
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'nexakit-barra-escritor-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const base = join(home, '.nexakit', 'fabrica');
  mkdirSync(base, { recursive: true });
  const now = Date.parse('2026-11-30T10:00:00Z');
  const estado = { fuente: 'barra', fecha: new Date(now).toISOString(), porcentajeUsado: 30, porcentajeMinimoUsado: 20 };
  writeFileSync(join(base, 'cuotas.json'), JSON.stringify({ antigravity: estado }));

  const moduloFalso = `data:text/javascript,${encodeURIComponent(`
    export const eventos = [];
    let terminar;
    const pausa = new Promise((resolver) => { terminar = resolver; });
    export const liberar = () => terminar();
    let avisar;
    export const iniciada = new Promise((resolver) => { avisar = resolver; });
    export const leerCuotas = () => ({ antigravity: ${JSON.stringify(estado)} });
    export async function guardarCuotaAntigravity(home, cuota) {
      const valor = cuota.porcentajeUsado;
      eventos.push('inicio ' + valor);
      if (valor === 40) {
        avisar();
        await pausa;
      }
      eventos.push('fin ' + valor);
    }
  `)}`;
  const aislada = new URL('?escritor', barraUrl).href;
  let importaciones = 0;
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === aislada && specifier === '../dist/fabrica/cuotas.js') {
        importaciones++;
        return { shortCircuit: true, url: moduloFalso };
      }
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const { guardarCuotaDeBarra, esperarCuotaDeBarra } = await import(aislada);
  await guardarCuotaDeBarra({ percentUsed: 30, minPercentUsed: 20 }, { home, now: now + 10_000 });
  const importacionesSinCambio = importaciones;

  const { iniciada, eventos, liberar } = await import(moduloFalso);
  const primera = guardarCuotaDeBarra({ percentUsed: 40, minPercentUsed: 20 }, { home, now });
  await iniciada;
  const segunda = guardarCuotaDeBarra({ percentUsed: 50, minPercentUsed: 20 }, { home, now });
  await new Promise((resolver) => setImmediate(resolver));
  const mientrasEscribe = [...eventos];
  liberar();
  await Promise.all([primera, segunda, esperarCuotaDeBarra()]);
  assert.deepEqual(mientrasEscribe, ['inicio 40']);
  assert.deepEqual(eventos, ['inicio 40', 'fin 40', 'inicio 50', 'fin 50']);
  assert.equal(importacionesSinCambio, 0);
  assert.equal(importaciones, 1);
});

const ahoraAncho = new Date(2026, 10, 14, 10, 0, 0).getTime();
const reinicioAncho = new Date(2026, 10, 14, 15, 30, 0).toISOString();
const payloadCompleto = {
  model: { id: 'Gemini 4 Hydrogen (High)', display_name: 'Gemini 4 Hydrogen (High)', effort: 'high' },
  context_window: {
    used_percentage: 41,
    current_usage: { input_tokens: 2700, cache_read_input_tokens: 7300 },
  },
  quota: {
    pro: { remaining_fraction: 0.38, reset_time: reinicioAncho },
  },
  cycle_mode: 'auto',
  sandbox: { enabled: true },
};
const recomendacionCompleta = { level: 'Alto', family: 'carbon', effort: 'high', label: 'Carbon · high' };

test('la barra se ajusta a terminal_width de 30 a 200, conserva lo esencial, respeta el orden y recupera lo que cabe', async (t) => {
  const { esperarCuotaDeBarra, formatAntigravityStatusLine } = await mod();
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'nexakit-barra-ancho-'));
  t.after(async () => {
    await esperarCuotaDeBarra();
    rmSync(home, { recursive: true, force: true });
  });

  const opciones = { color: false, now: ahoraAncho, recommendation: recomendacionCompleta, home };
  const completa = formatAntigravityStatusLine(payloadCompleto, opciones);
  const minima = '▐Gemini 4 Hydrogen▌ high   cuota 62%';

  const lineas = new Map();
  for (let ancho = 30; ancho <= 200; ancho++) {
    const linea = formatAntigravityStatusLine({ ...payloadCompleto, terminal_width: ancho }, opciones);
    lineas.set(ancho, linea);

    assert.ok(linea.length <= ancho || linea === minima, `ancho ${ancho}: "${linea}" (${linea.length})`);
    assert.match(linea, /^▐Gemini 4 Hydrogen▌ (?:▁▂▄▆█ )?high\b/u, `modelo y esfuerzo en ancho ${ancho}`);
    assert.match(linea, /cuota (?:[━╸─]{4} )?62%/u, `cuota en ancho ${ancho}`);
    assert.doesNotMatch(linea, /^\s|\s$/u, `espacio sobrante en borde en ancho ${ancho}: "${linea}"`);
    assert.doesNotMatch(linea, / {4,}/u, `más de tres espacios seguidos en ancho ${ancho}: "${linea}"`);
    assert.doesNotMatch(linea, /(?:ctx|cuota)  /u, `doble espacio tras etiqueta en ancho ${ancho}: "${linea}"`);
    assert.doesNotMatch(linea, /▌  high\b/u, `doble espacio antes del esfuerzo en ancho ${ancho}: "${linea}"`);
  }

  assert.equal(lineas.get(30), minima);
  assert.equal(lineas.get(200), completa);

  const primerAnchoSin = (patron) => {
    for (let ancho = 200; ancho >= 30; ancho--) {
      if (!patron.test(lineas.get(ancho))) return ancho;
    }
    return -1;
  };
  const sinSandbox = primerAnchoSin(/\bsandbox\b/u);
  const sinModo = primerAnchoSin(/\bauto\b/u);
  const sinCache = primerAnchoSin(/caché 73%/u);
  const sinMedidorCtx = primerAnchoSin(/ctx ━━╸─── 41%/u);
  const sinMedidorCuota = primerAnchoSin(/cuota ━━╸─ 62%/u);
  const sinSenal = primerAnchoSin(/▁▂▄▆█/u);
  const sinReinicio = primerAnchoSin(/↻ 15:30/u);
  const sinContexto = primerAnchoSin(/\bctx\b/u);
  const sinRecomendacion = primerAnchoSin(/→ Carbon · high/u);

  assert.ok(sinSandbox > sinCache && sinCache > sinContexto, `orden inesperado: sandbox=${sinSandbox}, cache=${sinCache}, ctx=${sinContexto}`);
  assert.ok(
    sinSandbox > sinModo &&
      sinModo > sinCache &&
      sinCache > sinMedidorCtx &&
      sinMedidorCtx > sinMedidorCuota &&
      sinMedidorCuota > sinSenal &&
      sinSenal > sinReinicio &&
      sinReinicio > sinContexto &&
      sinContexto > sinRecomendacion &&
      sinRecomendacion > 0,
    'el orden de retirada debe seguir las 9 prioridades',
  );

  // Al caer la caché (12), el modo (7) se recupera si vuelve a caber.
  assert.doesNotMatch(lineas.get(100), /caché 73%/u);
  assert.match(lineas.get(100), /\bauto\b/u);

  // Donde caben dos partes por separado pero no juntas, vuelve la más importante.
  assert.match(lineas.get(101), /\bauto$/u);
  assert.match(lineas.get(54), /ctx 41% .*↻ 15:30$/u);

  const partes = [
    { nombre: 'sandbox', presente: (l) => /\bsandbox\b/u.test(l), costo: '   sandbox'.length },
    { nombre: 'modo', presente: (l) => /\bauto\b/u.test(l), costo: '   auto'.length },
    { nombre: 'caché', presente: (l) => /caché 73%/u.test(l), costo: '   caché 73%'.length },
    { nombre: 'medidorCtx', aplicable: (l) => /\bctx\b/u.test(l), presente: (l) => /ctx ━━╸─── 41%/u.test(l), costo: '━━╸─── '.length },
    { nombre: 'medidorCuota', presente: (l) => /cuota ━━╸─ 62%/u.test(l), costo: '━━╸─ '.length },
    { nombre: 'señal', presente: (l) => /▁▂▄▆█/u.test(l), costo: '▁▂▄▆█ '.length },
    { nombre: 'reinicio', presente: (l) => /↻ 15:30/u.test(l), costo: ' ↻ 15:30'.length },
    { nombre: 'contexto', presente: (l) => /\bctx\b/u.test(l), costo: '   ctx 41%'.length },
    { nombre: 'recomendación', presente: (l) => /→ Carbon · high/u.test(l), costo: '  ▐→ Carbon · high▌'.length },
  ];

  for (const [ancho, linea] of lineas) {
    for (const parte of partes) {
      if (parte.aplicable && !parte.aplicable(linea)) continue;
      if (!parte.presente(linea)) {
        assert.ok(
          linea.length + parte.costo > ancho,
          `en ancho ${ancho}, faltó ${parte.nombre} aunque cabía (${linea.length} + ${parte.costo} <= ${ancho}): "${linea}"`,
        );
      }
    }
  }
});

test('el ajuste mide el texto y no los colores, y no toca las filas de subagentes', async (t) => {
  const { esperarCuotaDeBarra, formatAntigravityStatusLine } = await mod();
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'nexakit-barra-color-'));
  t.after(async () => {
    await esperarCuotaDeBarra();
    rmSync(home, { recursive: true, force: true });
  });
  const opciones = { now: ahoraAncho, recommendation: recomendacionCompleta, home };
  const subagents = [{ name: 'revisor', role: 'revisa el diff completo', status: 'running' }];
  const filas = (terminal_width, color) => formatAntigravityStatusLine({ ...payloadCompleto, subagents, terminal_width }, { ...opciones, color })
    .replace(/\x1b\[[\d;]*m/gu, '').split('\n');
  const [, ...sinAjuste] = filas(undefined, false);
  assert.ok(sinAjuste.length > 0);
  for (const ancho of [40, 54, 70, 101]) {
    assert.deepEqual(filas(ancho, true), filas(ancho, false), `ancho ${ancho}`);
    assert.deepEqual(filas(ancho, false).slice(1), sinAjuste, `subagentes en ancho ${ancho}`);
  }
});

test('sin terminal_width o con valores no válidos la salida es idéntica a la barra sin ajuste', async (t) => {
  const { buildAntigravityStatusSegments, esperarCuotaDeBarra, formatAntigravityStatusLine } = await mod();
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'nexakit-barra-invalido-'));
  t.after(async () => {
    await esperarCuotaDeBarra();
    rmSync(home, { recursive: true, force: true });
  });

  const opciones = { color: false, now: ahoraAncho, recommendation: recomendacionCompleta, home };
  const base = formatAntigravityStatusLine(payloadCompleto, opciones);
  const segmentosBase = buildAntigravityStatusSegments(payloadCompleto, opciones);
  assert.equal(
    base,
    '▐Gemini 4 Hydrogen▌ ▁▂▄▆█ high  ▐→ Carbon · high▌   caché 73%   ctx ━━╸─── 41%   cuota ━━╸─ 62% ↻ 15:30   auto   sandbox',
  );

  for (const terminal_width of [undefined, null, 0, -5, '70', Number.NaN, 70.5]) {
    const payload = { ...payloadCompleto, terminal_width };
    assert.equal(formatAntigravityStatusLine(payload, opciones), base, `terminal_width=${String(terminal_width)}`);
    assert.deepEqual(buildAntigravityStatusSegments(payload, opciones), segmentosBase, `segments terminal_width=${String(terminal_width)}`);
  }
});
