import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crearConectorCodex } from '../dist/fabrica/conectores/codex.js';
import { detectarAgotamiento, estadoCuota, guardarCuotaAntigravity, leerCuotas, registrarFalloDeCuota } from '../dist/fabrica/cuotas.js';
import { runToolkitCli } from '../src/toolkit-cli.js';

const SERVIDOR = fileURLToPath(new URL('../test-support/fabrica/servidor-falso.mjs', import.meta.url));

function servidor(t) {
  const home = mkdtempSync(join(tmpdir(), 'fabrica-cuotas-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const guion = JSON.parse(readFileSync(new URL('../test-support/fabrica/codex-revision.json', import.meta.url), 'utf8'));
  const reinicio = Math.floor(Date.now() / 1000) + 3600;
  const limites = {
    primary: { usedPercent: 85, windowDurationMins: 300, resetsAt: reinicio },
    secondary: { usedPercent: 36, windowDurationMins: 10080, resetsAt: reinicio + 86400 },
  };
  guion.metodos['account/rateLimits/read'] = { resultado: { rateLimits: limites } };
  guion.metodos['turn/start'].notificaciones = [{
    metodo: 'account/rateLimits/updated',
    params: { rateLimits: { ...limites, primary: { ...limites.primary, usedPercent: 96 } } },
  }];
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

test('reconoce los motivos de cuota con y sin hora y descarta coincidencias incidentales', () => {
  const ahora = new Date(2026, 0, 15, 9, 0).getTime();
  const aLas = (hora, minuto, dia = 15) => new Date(2026, 0, dia, hora, minuto).toISOString();
  for (const [motivo, hasta] of [
    ["Codex no completó la revisión: You've hit your usage limit… try again at 11:51 AM", aLas(11, 51)],
    ['Rate limit exceeded. Try again at 21:30.', aLas(21, 30)],
    ['Quota exhausted. Try again at 12:00 AM', aLas(0, 0, 16)],
    ['Rate limit. Try again at 08:01', aLas(8, 1, 16)],
    ['El proceso terminó. Salida de error: 429 RESOURCE_EXHAUSTED (check quota)', aLas(10, 0)],
    ['quota', aLas(10, 0)],
    ['el conector falló: quota exceeded for this model', aLas(10, 0)],
    ['Quota exceeded. Try again at 31:76', aLas(10, 0)],
    ['Error reading quota configuration', undefined],
    ['Rate limit configuration is missing', undefined],
    ['quota: invalid configuration', undefined],
    ['Method not found: account/rateLimits/read', undefined],
    ['RESOURCE_NOT_FOUND', undefined],
    ['Authentication failed. Try again at 12:00', undefined],
  ]) assert.equal(detectarAgotamiento(motivo, ahora), hasta, motivo);
});

test('nexakit cuotas muestra ambas IA en texto y JSON y conserva el agotamiento reactivo al refrescar', async (t) => {
  const { home, invocacion } = servidor(t);
  await Promise.all([
    registrarFalloDeCuota(home, 'antigravity', 'RESOURCE_EXHAUSTED'),
    registrarFalloDeCuota(home, 'codex', 'Rate limit exceeded'),
  ]);
  async function cli(banderas) {
    let texto = '';
    let error = '';
    const codigo = await runToolkitCli(['cuotas', ...banderas], {
      out: (linea) => { texto += linea; }, err: (linea) => { error += linea; },
      options: { homeDirectory: home, environment: { NEXAKIT_FABRICA_CODEX: JSON.stringify(invocacion) } },
    });
    assert.equal(codigo, 0, error);
    return texto;
  }
  const texto = await cli([]);
  assert.match(texto, /5 h: 85 % usado, reinicio/u);
  assert.match(texto, /semanal: 36 % usado, reinicio/u);
  assert.match(texto, /antigravity sin cuota hasta las \d\d:\d\d/u);
  const json = JSON.parse(await cli(['--json']));
  assert.equal(json.codex.ventanas.cincoHoras.porcentajeUsado, 85);
  assert.equal(json.codex.agotada, true);
  assert.equal(json.antigravity.agotada, true);
  assert.equal(json.antigravity.fuente, 'error');
});

test('guardarCuotaAntigravity guarda y lee la cuota, caduca a las 6 h y respeta agotadaHasta', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'fabrica-cuotas-agy-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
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
  assert.deepEqual(estadoCuota(leida, ahora + 5 * 3600 * 1000), { porcentajeUsado: 42 });
  assert.deepEqual(estadoCuota(leida, ahora + 6 * 3600 * 1000 + 1), {});

  let texto = '';
  let error = '';
  const codigo = await runToolkitCli(['cuotas'], {
    out: (linea) => { texto += linea; },
    err: (linea) => { error += linea; },
    options: { homeDirectory: home, environment: {} },
  });
  assert.equal(codigo, 0, error);
  assert.match(texto, /antigravity: cuota disponible/u);
  assert.match(texto, /42 % usado, reinicio/u);

  await registrarFalloDeCuota(home, 'antigravity', 'RESOURCE_EXHAUSTED');
  const agotadaHasta = leerCuotas(home).antigravity?.agotadaHasta;
  assert.ok(agotadaHasta);
  await guardarCuotaAntigravity(home, { porcentajeUsado: 50, reinicio: new Date(Date.now() + 7200_000).toISOString() });
  const actualizada = leerCuotas(home).antigravity;
  assert.equal(actualizada?.agotadaHasta, agotadaHasta);
  assert.equal(actualizada?.porcentajeUsado, 50);
});
