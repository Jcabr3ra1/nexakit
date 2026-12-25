import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as esperar } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { crearConectorAntigravity } from '../dist/fabrica/conectores/antigravity.js';
import { crearConectorCodex } from '../dist/fabrica/conectores/codex.js';
import { detectarAgotamiento, estadoCuota, fechaCuota, guardarCuotaAntigravity, guardarVentanasCodex, leerCuotas, pocaCuota, registrarFalloDeCuota, sinCuota } from '../dist/fabrica/cuotas.js';
import { runToolkitCli } from '../src/toolkit-cli.js';

const SERVIDOR = fileURLToPath(new URL('../test-support/fabrica/servidor-falso.mjs', import.meta.url));

function homeTemporal(t) {
  const home = mkdtempSync(join(tmpdir(), 'fabrica-cuotas-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function servidor(t, ajustar = () => {}) {
  const home = homeTemporal(t);
  const guion = JSON.parse(readFileSync(new URL('../test-support/fabrica/codex-revision.json', import.meta.url), 'utf8'));
  const reinicio = Math.floor(Date.now() / 1000) + 3600;
  const limites = {
    primary: { usedPercent: 85, windowDurationMins: 300, resetsAt: reinicio },
    secondary: { usedPercent: 36, windowDurationMins: 10080, resetsAt: reinicio + 86400 },
  };
  guion.metodos['account/rateLimits/read'] = { resultado: { rateLimits: limites } };
  guion.metodos['turn/start'].notificaciones = [
    { metodo: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { ...limites.primary, usedPercent: 96 } } } },
    { metodo: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'otro', primary: { ...limites.primary, usedPercent: 12 } } } },
  ];
  ajustar(guion.metodos, limites);
  const registro = join(home, 'registro.ndjson');
  const archivo = join(home, 'servidor.json');
  writeFileSync(archivo, JSON.stringify({ ...guion, registro }));
  const invocacion = [process.execPath, SERVIDOR, archivo];
  return { home, reinicio, invocacion, metodos: () => readFileSync(registro, 'utf8').trim().split('\n').map((linea) => JSON.parse(linea).method) };
}

test('Codex lee ambas ventanas sin iniciar un turno y guarda una notificación de cuenta sin threadId', async (t) => {
  const { home, reinicio, invocacion: [orden, ...argsPrefijo], metodos } = servidor(t);
  const codex = await crearConectorCodex({ orden, argsPrefijo, home });
  try {
    const ventanas = await codex.consultarCuota();
    assert.deepEqual(metodos(), ['initialize', 'initialized', 'account/rateLimits/read']);
    assert.deepEqual(ventanas, {
      cincoHoras: { porcentajeUsado: 85, reinicio: new Date(reinicio * 1000).toISOString() },
      semanal: { porcentajeUsado: 36, reinicio: new Date((reinicio + 86400) * 1000).toISOString() },
    });
    assert.equal(leerCuotas(home).codex.fuente, 'consulta');
    await codex.ejecutar({ estacion: 'pruebas', modelo: 'gpt-5.5', esfuerzo: 'high', raiz: home, base: 'base', instrucciones: 'Revisa.', ordenesPermitidas: [] }, new AbortController().signal);
    const { codex: cuota } = leerCuotas(home);
    assert.equal(cuota.fuente, 'notificación');
    assert.equal(cuota.ventanas.cincoHoras.porcentajeUsado, 96);
    assert.equal(cuota.ventanas.semanal.porcentajeUsado, 36);
    assert.equal(estadoCuota(cuota).agotadaHasta, ventanas.cincoHoras.reinicio);
    assert.equal(estadoCuota(cuota, reinicio * 1000).agotadaHasta, undefined);
    if (process.platform !== 'win32') {
      assert.equal(statSync(join(home, '.nexakit', 'fabrica', 'cuotas.json')).mode & 0o777, 0o600);
      assert.equal(statSync(join(home, '.nexakit', 'fabrica')).mode & 0o777, 0o700);
      assert.equal(statSync(join(home, '.nexakit')).mode & 0o777, 0o700);
    }
  } finally {
    await codex.cerrar();
  }
});

test('Codex ignora una lectura con un limitId ajeno y conserva el estado anterior', async (t) => {
  const { home, invocacion: [orden, ...argsPrefijo] } = servidor(t, (metodos, limites) => {
    metodos['account/rateLimits/read'].resultado.rateLimits = { ...limites, limitId: 'otro' };
  });
  const codex = await crearConectorCodex({ orden, argsPrefijo, home });
  t.after(() => codex.cerrar());
  await registrarFalloDeCuota(home, 'codex', 'Quota exhausted');
  const previa = leerCuotas(home).codex;
  await codex.consultarCuota();
  assert.deepEqual(leerCuotas(home).codex, previa);
});

test('la consulta de Codex entra al tope con el rechazo controlado y tolera cerrar el conector', async (t) => {
  const { home, invocacion: [orden, ...argsPrefijo], metodos } = servidor(t, (metodos) => {
    metodos['account/rateLimits/read'] = [
      { error: { code: -32603, message: 'Consulta fallida' } },
      { diferir: true },
    ];
  });
  const codex = await crearConectorCodex({ orden, argsPrefijo, home });
  t.after(() => codex.cerrar());
  const carrera = Promise.race;
  let consulta;
  const espiar = t.mock.method(Promise, 'race', function (promesas) {
    [consulta] = promesas;
    return carrera.call(this, promesas);
  });
  const primera = codex.consultarCuota();
  espiar.mock.restore();
  assert.equal(await primera, undefined);
  assert.ok(consulta);
  assert.equal(await consulta, undefined);

  assert.equal(await codex.consultarCuota(200), undefined);
  assert.equal(metodos().filter((metodo) => metodo === 'account/rateLimits/read').length, 2);
  await codex.cerrar();
  assert.equal(leerCuotas(home).codex, undefined);
});

test('una actualización parcial no renueva la vigencia de la otra ventana sin reinicio conocido', async (t) => {
  const home = homeTemporal(t);
  const ahora = Date.now();
  const medida = new Date(ahora - 3600_001).toISOString();
  await guardarVentanasCodex(home, { semanal: { porcentajeUsado: 99, fecha: medida } }, 'consulta');
  await guardarVentanasCodex(home, { cincoHoras: { porcentajeUsado: 20 } }, 'notificación');
  assert.equal(leerCuotas(home).codex.ventanas.semanal.fecha, medida);
  assert.deepEqual(estadoCuota(leerCuotas(home).codex), { porcentajeUsado: 20 });
});

test('reconoce los motivos de cuota con y sin hora y descarta coincidencias incidentales', () => {
  const ahora = new Date(2026, 0, 15, 9, 0).getTime();
  const aLas = (hora, minuto, dia = 15) => new Date(2026, 0, dia, hora, minuto).toISOString();
  for (const [motivo, hasta] of [
    ["Codex no completó la revisión: You've hit your usage limit… try again at 11:51 AM", aLas(11, 51)],
    ['Rate limit exceeded. Try again at 21:30.', aLas(21, 30)],
    ['Quota exhausted. Try again at 12:00 AM', aLas(0, 0, 16)],
    ['Rate limit. Try again at 08:01', aLas(8, 1, 16)],
    ['Rate limit exceeded', aLas(9, 10)],
    ['429 Too many requests', aLas(9, 10)],
    ['Rate limit', aLas(9, 10)],
    ["You've hit your usage limit. Try again at Dec 3rd, 2026 9:15 AM", new Date(2026, 11, 3, 9, 15).toISOString()],
    ['Quota exhausted. Try again at December 3 21:15', new Date(2026, 11, 3, 21, 15).toISOString()],
    ['Quota exhausted. Try again at Jan 14 08:12', new Date(2027, 0, 14, 8, 12).toISOString()],
    ['Quota exhausted. Try again at Feb 30, 2026 08:12', aLas(10, 0)],
    ['El proceso terminó. Salida de error: 429 RESOURCE_EXHAUSTED (check quota)', aLas(10, 0)],
    ['quota', aLas(10, 0)],
    ['usage limit', aLas(10, 0)],
    ['el conector falló: quota exceeded for this model', aLas(10, 0)],
    ['Quota exceeded. Try again at 31:76', aLas(10, 0)],
    ['Antigravity no completó la revisión: ⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 10h35m40s.', new Date(ahora + ((10 * 60 + 35) * 60 + 40) * 1000).toISOString()],
    ['Quota reached. Resets in 45m.', aLas(9, 45)],
    ['Quota reached. Resets in 2d3h', aLas(12, 0, 17)],
    ['Quota reached. Resets in 900d', aLas(10, 0)],
    ['Quota reached. Resets in a while', aLas(10, 0)],
    ['Error reading quota configuration', undefined],
    ['Rate limit configuration is missing', undefined],
    ['quota: invalid configuration', undefined],
    ['Method not found: account/rateLimits/read', undefined],
    ['RESOURCE_NOT_FOUND', undefined],
    ['Authentication failed. Try again at 12:00', undefined],
  ]) assert.equal(detectarAgotamiento(motivo, ahora), hasta, motivo);
});

test('formatea hoy, mañana y otros días y muestra la ventana en los avisos de cuota', () => {
  const ahora = new Date(2026, 10, 29, 15).getTime();
  const hoy = new Date(2026, 10, 29, 22, 32, 59).toISOString();
  const mañana = new Date(2026, 10, 30, 8, 41, 39).toISOString();
  const diciembre = new Date(2026, 11, 1, 8, 41, 59).toISOString();
  assert.equal(fechaCuota(diciembre, ahora), '1/12 08:41');
  assert.equal(pocaCuota('codex', 85, hoy, ahora), 'Codex tiene poca cuota (85 % usado, reinicio hoy 22:32)');
  assert.equal(sinCuota('codex', mañana, 'semanal', ahora), 'Codex sin cuota hasta mañana 08:41 (ventana semanal)');
});

// Sin una orden propia, la prueba usaría el `agy` o el `codex` que tenga instalado el equipo.
const SIN_AGY = JSON.stringify([join(tmpdir(), 'nexakit-no-existe', 'agy')]);
const SIN_CODEX = [join(tmpdir(), 'nexakit-no-existe', 'codex')];

async function cliCuotas(home, invocacion, banderas = [], agy = SIN_AGY) {
  let texto = '';
  let error = '';
  const codigo = await runToolkitCli(['cuotas', ...banderas], {
    out: (linea) => { texto += linea; }, err: (linea) => { error += linea; },
    options: { homeDirectory: home, environment: { NEXAKIT_FABRICA_AGY: agy, NEXAKIT_FABRICA_CODEX: JSON.stringify(invocacion ?? SIN_CODEX) } },
  });
  assert.equal(codigo, 0, error);
  return texto;
}

test('nexakit cuotas indica vigencia por IA y ventana y limpia el bloqueo de Codex con una lectura sana', async (t) => {
  const { home, invocacion, reinicio } = servidor(t, (_metodos, limites) => {
    limites.primary.usedPercent = 80;
    limites.secondary.resetsAt = Math.floor(Date.now() / 1000) - 30;
  });
  const fechaBarra = Date.now() - 7 * 3600_000;
  await guardarCuotaAntigravity(home, { porcentajeUsado: 95, porcentajeMinimoUsado: 30, reinicio: new Date(Date.now() + 3600_000).toISOString() }, fechaBarra);
  await Promise.all([
    registrarFalloDeCuota(home, 'antigravity', 'RESOURCE_EXHAUSTED'),
    registrarFalloDeCuota(home, 'codex', 'Rate limit exceeded'),
  ]);
  const texto = await cliCuotas(home, invocacion);
  assert.ok(texto.includes(`5 h: 80 % usado, reinicio ${fechaCuota(new Date(reinicio * 1000).toISOString())}`));
  assert.match(texto, /semanal \(caducada\): 36 % usado/u);
  assert.match(texto, /Codex: cuota baja/u);
  assert.match(texto, /Antigravity sin cuota hasta \S+ \d\d:\d\d/u);
  assert.ok(texto.includes(`Última lectura caducada (${fechaCuota(new Date(fechaBarra).toISOString())}): 95 % usado`));
  assert.match(texto, /se actualiza al usar la barra de agy/u);
  const json = JSON.parse(await cliCuotas(home, invocacion, ['--json']));
  assert.equal(json.codex.ventanas.cincoHoras.porcentajeUsado, 80);
  assert.equal(json.codex.ventanas.cincoHoras.vigente, true);
  assert.equal(json.codex.ventanas.semanal.vigente, false);
  assert.equal(json.codex.vigente, true);
  assert.equal(json.codex.agotada, false);
  assert.equal(json.codex.bloqueo, undefined);
  assert.equal(json.antigravity.agotada, true);
  assert.equal(json.antigravity.vigente, false);
  assert.equal(json.antigravity.fuente, 'barra');
});

test('Antigravity conserva la vigencia y la fuente de la medición al registrar un bloqueo', async (t) => {
  const home = homeTemporal(t);
  const ahora = Date.now();
  const reinicio = new Date(ahora + 10 * 3600 * 1000).toISOString();

  await guardarCuotaAntigravity(home, { porcentajeUsado: 42.4, reinicio }, ahora);
  const leida = leerCuotas(home).antigravity;
  assert.deepEqual(leida, {
    porcentajeUsado: 42,
    reinicio,
    fuente: 'barra',
    fecha: new Date(ahora).toISOString(),
  });
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(home, '.nexakit', 'fabrica', 'cuotas.json')).mode & 0o777, 0o600);
  }
  assert.deepEqual(estadoCuota(leida, ahora + 5 * 3600 * 1000), { porcentajeUsado: 42, reinicio });
  assert.deepEqual(estadoCuota(leida, ahora + 6 * 3600 * 1000 + 1), {});

  const texto = await cliCuotas(home);
  assert.match(texto, /Antigravity: cuota disponible/u);
  assert.match(texto, /42 % usado, reinicio/u);

  await registrarFalloDeCuota(home, 'antigravity', 'RESOURCE_EXHAUSTED');
  const { bloqueo, ...medicion } = leerCuotas(home).antigravity;
  assert.deepEqual(medicion, leida);
  assert.equal(bloqueo.motivo, 'RESOURCE_EXHAUSTED');
  assert.ok(bloqueo.hasta);
  assert.ok(bloqueo.fecha);
  assert.deepEqual(estadoCuota({ ...medicion, bloqueo }, ahora + 6 * 3600_000 + 1), {});
  await guardarCuotaAntigravity(home, { porcentajeUsado: 50, reinicio: new Date(Date.now() + 7200_000).toISOString() });
  const actualizada = leerCuotas(home).antigravity;
  assert.deepEqual(actualizada?.bloqueo, bloqueo);
  assert.equal(actualizada?.porcentajeUsado, 50);
});

// Respuesta de `agy usage --json` (1.6.4): grupos de modelos, cada uno con su ventana semanal y la de 5 h.
const enHoras = (h) => new Date(Math.floor(Date.now() / 1000 + h * 3600) * 1000).toISOString();
const cubo = (libre, reinicio) => ({ ...(libre === undefined ? {} : { remaining_fraction: libre }), ...(reinicio === undefined ? {} : { reset_time: reinicio }) });
const usoAgy = (...grupos) => ({ status: 'SUCCESS', command: { name: 'usage', data: { groups: grupos.map((cubos) => ({ name: 'g', buckets: cubos.map((c, i) => ({ ...c, window: ['weekly', '5h'][i] })) })) } } });

function agyConUso(home, usage) {
  const archivo = join(home, 'agy.json');
  writeFileSync(archivo, JSON.stringify({ usage, metodos: {} }));
  return [process.execPath, SERVIDOR, archivo];
}

async function consultarAgy(home, usage) {
  const [orden, ...argsPrefijo] = agyConUso(home, usage);
  const agy = await crearConectorAntigravity({ orden, argsPrefijo, home });
  try {
    await agy.consultarCuota();
  } finally {
    await agy.cerrar();
  }
  return leerCuotas(home).antigravity;
}

const BLOQUEO_AGY = 'Antigravity no completó la revisión: ⚠ Individual quota reached. Resets in 83h33m51s.';

test('consultar a Antigravity levanta un bloqueo si le reiniciaron la cuota antes de lo previsto', async (t) => {
  const home = homeTemporal(t);
  await registrarFalloDeCuota(home, 'antigravity', BLOQUEO_AGY);
  assert.ok(estadoCuota(leerCuotas(home).antigravity).agotadaHasta);
  const reinicio = enHoras(80);
  const cuota = await consultarAgy(home, usoAgy([cubo(0.9, reinicio), cubo(1, enHoras(5))], [cubo(1), cubo(1)]));
  assert.equal(cuota.bloqueo, undefined);
  assert.equal(cuota.fuente, 'consulta');
  assert.deepEqual(estadoCuota(cuota), { porcentajeUsado: 10, reinicio });
});

test('un grupo de modelos agotado mantiene el bloqueo, y Antigravity solo está agotada si lo están todos', async (t) => {
  const home = homeTemporal(t);
  const reinicio = enHoras(80);
  // Semana gastada con la ventana de 5 h entera: ese grupo no se puede usar.
  const gemini = [cubo(0, reinicio), cubo(1, enHoras(5))];
  assert.equal(estadoCuota(await consultarAgy(home, usoAgy(gemini, [cubo(1), cubo(1)]))).agotadaHasta, undefined);
  assert.equal(estadoCuota(await consultarAgy(home, usoAgy(gemini, [cubo(1), cubo(0.02, enHoras(3))]))).agotadaHasta, reinicio);

  await registrarFalloDeCuota(home, 'antigravity', BLOQUEO_AGY);
  assert.ok((await consultarAgy(home, usoAgy(gemini, [cubo(1), cubo(1)]))).bloqueo, 'los modelos que fallaron siguen sin cuota');
});

test('un reinicio ya pasado en la respuesta de Antigravity no anula la lectura', async (t) => {
  const home = homeTemporal(t);
  const cuota = await consultarAgy(home, usoAgy([cubo(0, enHoras(-1)), cubo(0)]));
  assert.equal(cuota.reinicio, undefined);
  assert.ok(estadoCuota(cuota).agotadaHasta, 'sigue agotada');
  // A igual uso cuenta la ventana que más tarda, también si la otra no dice cuándo se reinicia.
  const reinicio = enHoras(80);
  for (const grupo of [[cubo(0), cubo(0, reinicio)], [cubo(0, reinicio), cubo(0)]]) {
    assert.equal((await consultarAgy(home, usoAgy(grupo))).reinicio, reinicio);
  }
});

test('si la consulta a Antigravity falla o no trae datos, se conserva lo guardado', async (t) => {
  const home = homeTemporal(t);
  await registrarFalloDeCuota(home, 'antigravity', BLOQUEO_AGY);
  const previa = leerCuotas(home).antigravity;
  for (const usage of [undefined, 'esto no es JSON', {}, usoAgy(), usoAgy([cubo(undefined)]), usoAgy([cubo(7)])]) {
    assert.deepEqual(await consultarAgy(home, usage), previa, JSON.stringify(usage));
  }
});

test('nexakit cuotas pregunta a Antigravity', async (t) => {
  const home = homeTemporal(t);
  await registrarFalloDeCuota(home, 'antigravity', BLOQUEO_AGY);
  const agy = JSON.stringify(agyConUso(home, usoAgy([cubo(0.75, enHoras(80))])));
  const texto = await cliCuotas(home, undefined, [], agy);
  assert.match(texto, /Antigravity: cuota disponible/u);
  assert.match(texto, /25 % usado/u);
});

test('el candado de cuotas recupera un bloqueo de más de 10 s y espera a un escritor activo', async (t) => {
  const home = homeTemporal(t);
  const base = join(home, '.nexakit', 'fabrica');
  mkdirSync(base, { recursive: true });
  const candado = join(base, 'cuotas.json.candado');
  const escribirCandado = (edad) => writeFileSync(candado, JSON.stringify({
    pid: process.pid, id: null, fecha: new Date(Date.now() - edad).toISOString(),
  }));
  escribirCandado(11_000);
  await guardarCuotaAntigravity(home, { porcentajeUsado: 25 });
  assert.equal(leerCuotas(home).antigravity.porcentajeUsado, 25);

  escribirCandado(0);
  let termino = false;
  const escritura = guardarCuotaAntigravity(home, { porcentajeUsado: 30 }).then(() => { termino = true; });
  await esperar(350);
  assert.equal(termino, false);
  assert.equal(leerCuotas(home).antigravity.porcentajeUsado, 25);
  rmSync(candado);
  await escritura;
  assert.equal(leerCuotas(home).antigravity.porcentajeUsado, 30);
});

test('los estados anteriores con fuente error conservan el bloqueo y la caducidad de la barra', (t) => {
  const home = homeTemporal(t);
  const base = join(home, '.nexakit', 'fabrica');
  mkdirSync(base, { recursive: true });
  const ahora = Date.now();
  const hasta = new Date(ahora + 60_000).toISOString();
  writeFileSync(join(base, 'cuotas.json'), JSON.stringify({ antigravity: {
    fuente: 'error',
    fecha: new Date(ahora - 7 * 3600_000).toISOString(),
    porcentajeUsado: 99,
    reinicio: new Date(ahora + 3600_000).toISOString(),
    agotadaHasta: hasta,
  } }));
  const cuota = leerCuotas(home).antigravity;
  assert.equal(cuota.fuente, 'barra');
  assert.equal(cuota.bloqueo.hasta, hasta);
  assert.deepEqual(estadoCuota(cuota, ahora), { agotadaHasta: hasta });
});

test('la documentación de cuotas indica dónde se guarda la lectura de Antigravity y cuándo caduca', () => {
  for (const [ruta, changelog] of [
    ['docs/agentes/coordinacion/fabrica.md', false],
    ['docs/guias/guia-de-comandos.md', false],
    ['docs/guias/guia-de-comandos.html', false],
    ['CHANGELOG.md', true],
  ]) {
    const documento = readFileSync(new URL(`../${ruta}`, import.meta.url), 'utf8');
    const seccion = changelog ? documento.split('\n## 0.13.2\n')[1]?.split('\n## ')[0] : documento;
    assert.match(seccion, /~\/\.nexakit\/fabrica\/cuotas\.json[^\n]+cada 60 s[^\n]+6 h/u, ruta);
    assert.match(seccion, /nexakit cuotas[^\n]+proponer[^\n]+encargar/u, ruta);
  }
});
