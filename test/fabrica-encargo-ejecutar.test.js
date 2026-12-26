import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitConfigGlobalVacio } from '../test-support/git-aislado.js';
import { aprenderFallos } from '../dist/fabrica/aprendizaje.js';
import { ejecutarEncargo, reglaDeOrdenes, rutasALaCopia, rutasVetadas, TIEMPO_ENCARGO_MS, valorarEncargo } from '../dist/fabrica/encargo/ejecutar.js';
import { ORDENES_ACTIVAS } from '../dist/fabrica/conectores/antigravity.js';
import { guardarConsultaAntigravity, guardarCuotaAntigravity, guardarVentanasCodex, leerCuotas, registrarFalloDeCuota, sinCuota } from '../dist/fabrica/cuotas.js';
import { analizarParche } from '../dist/fabrica/encargo/parche.js';
import { barrerHuerfanos, borrarWorktree, crearWorktree, diffDelWorktree } from '../dist/fabrica/encargo/worktree.js';
import { elegirConEvidencia, registrarEjecucion } from '../dist/fabrica/encargo/evidencia.js';
import { ErrorFabrica } from '../dist/fabrica/errores.js';
import { aceptar, registrar } from '../dist/fabrica/lecciones.js';
import { guardarCriterio } from '../dist/fabrica/preferencias.js';
import * as rastro from '../dist/fabrica/rastro.js';
import { fileSymlinkSkipReason } from '../testing/symlink-capability.js';

process.env.GIT_CONFIG_GLOBAL = gitConfigGlobalVacio;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 'Prueba';
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = 'prueba@example.com';

const SIN_ENLACES = process.platform === 'win32' || fileSymlinkSkipReason();
const POSIX = process.platform !== 'win32';
const DIA_MS = 24 * 60 * 60 * 1000;

const temporales = [];
test.after(() => {
  for (const dir of temporales) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const modo = (ruta) => lstatSync(ruta).mode & 0o777;

/** Repo con un commit (a.txt y un package.json con `test` y `typecheck`) y un home temporal. */
function entorno() {
  const raiz = mkdtempSync(path.join(tmpdir(), 'enc-ej-repo-'));
  const home = mkdtempSync(path.join(tmpdir(), 'enc-ej-home-'));
  temporales.push(raiz, home);
  git(raiz, 'init', '-q');
  writeFileSync(path.join(raiz, 'a.txt'), 'uno\n');
  writeFileSync(path.join(raiz, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test', typecheck: 'tsc --noEmit' } }));
  git(raiz, 'add', '-A');
  git(raiz, 'commit', '-q', '-m', 'base');
  return { raiz, home };
}

const CATALOGO = {
  codex: [{ modelo: 'gpt-6.2-sol', esfuerzos: ['medium', 'high'] }],
  antigravity: [{ modelo: 'gemini-4-neon-high', esfuerzos: ['high'] }],
};
const RECOMENDADO = {
  codex: { modelo: 'gpt-6.2-sol', esfuerzo: 'high' },
  antigravity: { modelo: 'gemini-4-neon-high', esfuerzo: 'high' },
};
const recomendar = async (ia) => RECOMENDADO[ia];

const TOKENS = { entrada: 100, salida: 50, total: 150 };
const okDe = (cambios = {}) => ({
  estado: 'ok',
  informe: { hallazgos: [], resumen: 'Hecho: cambié a.txt.' },
  crudo: 'Hecho.',
  modeloInformado: 'x',
  tokens: TOKENS,
  denegaciones: [],
  ...cambios,
});

/**
 * Fábrica de un conector falso. `ejecutar(encargo, señal, alProgreso)` hace de la IA; el registro guarda cómo se creó
 * el conector, qué encargos recibió y si se cerró.
 */
function fabrica(ia, ejecutar, { catalogo = CATALOGO[ia], consultarCuota, fallaAlCrear, fallaCatalogo, ordenesActivas } = {}) {
  const registro = { creaciones: [], encargos: [], cerrados: 0 };
  const crear = async (escritura) => {
    registro.creaciones.push(escritura);
    if (fallaAlCrear) throw new Error(fallaAlCrear);
    return {
      ia,
      // Como el conector real de Antigravity, que dice si aprueba órdenes (plataforma y versión de agy).
      ...(ordenesActivas === undefined ? {} : { ordenesActivas }),
      consultarCuota,
      catalogo: async () => {
        if (fallaCatalogo) throw new Error(fallaCatalogo);
        return catalogo;
      },
      ejecutar: async (encargo, señal, alProgreso) => {
        registro.encargos.push(encargo);
        return ejecutar(encargo, señal, alProgreso);
      },
      cerrar: async () => {
        registro.cerrados += 1;
      },
    };
  };
  return { crear, registro };
}

const opciones = (e, extra = {}) => ({
  raiz: e.raiz,
  home: e.home,
  ia: 'codex',
  texto: 'Cambia a.txt y añade nuevo.txt.',
  recomendar,
  entorno: {},
  ...extra,
});

const rutaEvidencia = (home) => path.join(home, '.nexakit', 'fabrica', 'evidencia-encargos.json');

test('un encargo fallido por cuota evita que auto vuelva a elegir Codex y explica el rechazo explícito', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => ({ ...okDe(), estado: 'fallida', motivo: "You've hit your usage limit" }));
  const agy = fabrica('antigravity', async () => okDe());
  const conectores = { codex: codex.crear, antigravity: agy.crear };
  const fallido = await ejecutarEncargo(opciones(e, { conectores }));
  assert.equal(fallido.estado, 'fallido');
  const { bloqueo } = leerCuotas(e.home).codex;
  const aviso = sinCuota('codex', bloqueo.hasta);

  const auto = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores }));
  assert.equal(auto.ia, 'antigravity');
  assert.ok(auto.avisos.some((texto) => texto.includes(aviso)));

  const fijo = await ejecutarEncargo(opciones(e, { ia: 'codex', conectores }));
  assert.equal(fijo.estado, 'fallido');
  assert.equal(fijo.motivo, aviso);
  assert.equal(codex.registro.encargos.length, 1);
});

test('encargar refresca el bloqueo reactivo de Codex antes de rechazar la IA fijada', async () => {
  const e = entorno();
  await registrarFalloDeCuota(e.home, 'codex', 'Quota exceeded');
  let consultas = 0;
  const codex = fabrica('codex', async () => okDe(), {
    consultarCuota: async () => {
      consultas++;
      await guardarVentanasCodex(e.home, { semanal: { porcentajeUsado: 85 } }, 'consulta');
    },
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(consultas, 1);
  assert.equal(informe.estado, 'sin-cambios');
  assert.equal(codex.registro.encargos.length, 1);
  assert.equal(leerCuotas(e.home).codex.bloqueo, undefined);
});

test('encargar pregunta a Antigravity antes de darla por agotada, fijada o en auto', async () => {
  for (const ia of ['antigravity', 'auto']) {
    const e = entorno();
    await registrarFalloDeCuota(e.home, 'antigravity', 'Individual quota reached. Resets in 83h33m51s.');
    await registrarFalloDeCuota(e.home, 'codex', 'Quota exceeded');
    let consultas = 0;
    const agy = fabrica('antigravity', async () => okDe(), {
      consultarCuota: async () => {
        consultas++;
        await guardarConsultaAntigravity(e.home, [{ semanal: { porcentajeUsado: 0 } }]);
      },
    });
    const codex = fabrica('codex', async () => assert.fail('Codex sigue sin cuota'));
    const informe = await ejecutarEncargo(opciones(e, { ia, conectores: { codex: codex.crear, antigravity: agy.crear } }));
    assert.ok(consultas >= 1, ia);
    assert.equal(informe.ia, 'antigravity', ia);
    assert.equal(agy.registro.encargos.length, 1, ia);
    assert.equal(agy.registro.cerrados, agy.registro.creaciones.length, 'no deja conectores abiertos');
  }
});

test('en auto, una IA con la cuota reiniciada antes de tiempo recupera su turno', async () => {
  const e = entorno();
  await registrarFalloDeCuota(e.home, 'codex', 'Quota exceeded');
  const codex = fabrica('codex', async () => okDe(), {
    consultarCuota: () => guardarVentanasCodex(e.home, { semanal: { porcentajeUsado: 0 } }, 'consulta'),
  });
  const agy = fabrica('antigravity', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear } }));
  assert.equal(informe.ia, 'codex');
  assert.equal(agy.registro.encargos.length, 0);
});

test('una cuota medida al 100 % también se vuelve a preguntar antes de rechazar la IA fijada', async () => {
  const e = entorno();
  const reinicio = new Date(Date.now() + DIA_MS).toISOString();
  await guardarConsultaAntigravity(e.home, [{ semanal: { porcentajeUsado: 100, reinicio } }]);
  const agy = fabrica('antigravity', async () => okDe(), {
    consultarCuota: () => guardarConsultaAntigravity(e.home, [{ semanal: { porcentajeUsado: 0, reinicio } }]),
  });
  await ejecutarEncargo(opciones(e, { ia: 'antigravity', conectores: { antigravity: agy.crear } }));
  assert.equal(agy.registro.encargos.length, 1);
});

test('en auto, si no se puede preguntar la cuota de una IA agotada, el encargo va a la otra', async () => {
  const e = entorno();
  await registrarFalloDeCuota(e.home, 'codex', 'Quota exceeded');
  const codex = fabrica('codex', async () => assert.fail('sigue sin cuota'), { consultarCuota: async () => { throw new Error('sin red'); } });
  const agy = fabrica('antigravity', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear } }));
  assert.equal(informe.ia, 'antigravity');
  assert.equal(codex.registro.cerrados, codex.registro.creaciones.length);
  for (const { raiz } of codex.registro.creaciones) {
    assert.notEqual(raiz, e.home, 'preguntar la cuota no abre la carpeta personal');
    assert.equal(existsSync(raiz), false, 'la carpeta de la consulta se borra');
  }
});

test('encargar con IA fijada indica la ventana agotada y su reinicio', async () => {
  const e = entorno();
  const reinicio = new Date();
  reinicio.setDate(reinicio.getDate() + 1);
  reinicio.setHours(12, 0, 0, 0);
  await guardarVentanasCodex(e.home, { semanal: { porcentajeUsado: 95, reinicio: reinicio.toISOString() } }, 'consulta');
  const codex = fabrica('codex', async () => assert.fail('No debe iniciar un turno'));
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'fallido');
  assert.equal(informe.motivo, 'Codex sin cuota hasta mañana 12:00 (ventana semanal)');
});
const evidencia = (home) => JSON.parse(readFileSync(rutaEvidencia(home), 'utf8'));

function escribirInformeDePrueba(home, numero, cambios = {}) {
  const id = `prueba-${numero.toString(16).padStart(6, '0')}`;
  const carpeta = path.join(home, '.nexakit', 'encargos', id);
  mkdirSync(carpeta, { recursive: true });
  writeFileSync(path.join(carpeta, 'informe.json'), JSON.stringify({
    id, fecha: fechaDePrueba(numero), ia: 'codex', modelo: 'gpt-6.2-sol', esfuerzo: 'high',
    estado: 'ok', tokens: TOKENS, segundos: 2, ...cambios,
  }));
  return id;
}

const fechaDePrueba = (numero) => new Date(Date.UTC(2026, 0, 1) + 1000 * numero).toISOString();

async function medir(home, desde, cantidad, cambios, resultado = 'aplicado') {
  for (let i = 0; i < cantidad; i++) {
    await valorarEncargo(home, escribirInformeDePrueba(home, desde + i, cambios), resultado);
  }
}

test('encargar avisa de poca cuota solo para la IA elegida y no abre la otra', async () => {
  const e = entorno();
  await medir(e.home, 1, 3);
  await guardarVentanasCodex(e.home, { semanal: { porcentajeUsado: 80 } }, 'consulta');
  await guardarCuotaAntigravity(e.home, { porcentajeUsado: 99, porcentajeMinimoUsado: 20 });
  const codex = fabrica('codex', async () => okDe());
  const agy = fabrica('antigravity', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, {
    ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear },
  }));
  assert.equal(agy.registro.creaciones.length, 0, 'solo se abre la IA elegida');
  assert.equal(informe.ia, 'codex');
  assert.deepEqual(informe.avisos.filter((aviso) => aviso.includes('poca cuota')), ['Codex tiene poca cuota (80 % usado)']);
});

/** El repo real sigue como estaba y no queda ningún worktree ni carpeta `repo` del encargo. */
function comprobarLimpio(e, informe) {
  assert.equal(git(e.raiz, 'status', '--porcelain'), '', 'el repo real no cambia');
  assert.equal(git(e.raiz, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1, 'solo queda el repo');
  const carpeta = path.join(e.home, '.nexakit', 'encargos', informe.id);
  assert.equal(existsSync(path.join(carpeta, 'repo')), false, 'el worktree se borra');
  assert.equal(existsSync(carpeta), true, 'la carpeta del encargo se conserva con el informe');
  assert.equal(existsSync(path.join(e.home, '.nexakit', 'fabrica', 'activo.json')), false, 'activo.json se retira');
  const guardado = JSON.parse(readFileSync(informe.rutaInforme, 'utf8'));
  assert.deepEqual(guardado, JSON.parse(JSON.stringify(informe)), 'informe.json es el informe devuelto');
  if (POSIX) {
    assert.equal(modo(informe.rutaInforme), 0o600);
    assert.equal(modo(carpeta), 0o700);
  }
}

/** Espera a que la señal se aborte (enseguida, si ya lo está). */
const hastaAbortar = (señal) =>
  señal.aborted ? Promise.resolve() : new Promise((resolver) => señal.addEventListener('abort', resolver, { once: true }));

async function esperarHasta(condicion, motivo) {
  for (let i = 0; i < 300; i++) {
    if (condicion()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`no ocurrió: ${motivo}`);
}

test('el tiempo por defecto es de 20 minutos', () => {
  assert.equal(TIEMPO_ENCARGO_MS, 20 * 60 * 1000);
});

test('la señal automática registra inválidos, fallidos y tiempos agotados con tokens', async () => {
  const e = entorno();
  const invalidante = fabrica('codex', async (encargo) => {
    mkdirSync(path.join(encargo.raiz, '.claude'));
    writeFileSync(path.join(encargo.raiz, '.claude', 'reglas.md'), 'hola\n');
    return okDe();
  });
  const fallida = fabrica('codex', async () => okDe({ estado: 'fallida' }));
  const lenta = fabrica('codex', async (_encargo, señal) => {
    await hastaAbortar(señal);
    return okDe({ estado: 'cancelada' });
  });
  for (const [codex, estado] of [[invalidante, 'invalido'], [fallida, 'fallido'], [lenta, 'tiempo-agotado']]) {
    const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, tiempoMs: 50 }));
    assert.equal(informe.estado, estado);
    assert.equal(evidencia(e.home).filas[0].encargos.at(-1).id, informe.id);
    await assert.rejects(valorarEncargo(e.home, informe.id, 'aplicado'), /solo admite/u);
    await assert.rejects(valorarEncargo(e.home, informe.id, 'corregido'), /solo admite/u);
    assert.equal((await valorarEncargo(e.home, informe.id, 'descartado')).registrada, true);
  }
  const [fila] = evidencia(e.home).filas;
  assert.deepEqual([fila.observaciones, fila.alfa, fila.beta, fila.tokensMedios], [3, 1, 4, 150]);
});

test('sin tokens no hay observaciones y los fracasos cuentan para explorar', async () => {
  const e = entorno();
  for (const respuesta of [
    okDe({ estado: 'cancelada' }),
    okDe({ estado: 'fallida', tokens: { entrada: 0, salida: 0, total: 0 } }),
    okDe({ tokens: null }),
  ]) {
    const codex = fabrica('codex', async () => respuesta);
    const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
    assert.equal((await valorarEncargo(e.home, informe.id, 'descartado')).registrada, false);
  }
  assert.deepEqual(evidencia(e.home).filas, []);
  assert.equal(evidencia(e.home).fracasosSinMedida.codex, 1);
});

test('una valoración se puede sustituir sin duplicar el recuento ni alterar las medias', async () => {
  const { home } = entorno();
  const id = escribirInformeDePrueba(home, 1);
  const otro = escribirInformeDePrueba(home, 2, { tokens: { total: 50 }, segundos: 0 });
  await Promise.all([valorarEncargo(home, id, 'aplicado'), valorarEncargo(home, otro, 'aplicado')]);
  for (const [resultado, alfa, beta, valor] of [
    ['aplicado', 3, 1, 1],
    ['corregido', 2.5, 1.5, 0.5],
    ['descartado', 2, 2, 0],
    ['aplicado', 3, 1, 1],
  ]) {
    assert.equal((await valorarEncargo(home, id, resultado)).registrada, true);
    const [fila] = evidencia(home).filas;
    assert.deepEqual([fila.alfa, fila.beta, fila.observaciones, fila.tokensMedios, fila.segundosMedios], [alfa, beta, 2, 100, 1]);
    assert.equal(fila.encargos.find((encargo) => encargo.id === id).valor, valor);
  }
  if (POSIX) {
    const archivo = rutaEvidencia(home);
    assert.deepEqual([modo(archivo), modo(path.dirname(archivo)), modo(path.join(home, '.nexakit'))], [0o600, 0o700, 0o700]);
  }
  for (const idInvalido of ['cualquiera', '../prueba-000001', 'prueba-000001\n']) {
    await assert.rejects(valorarEncargo(home, idInvalido, 'aplicado'), /id.*no es válido/u);
  }
});

test('sin cambios queda pendiente hasta que se descarta, incluso si el candado vencido tiene un pid vivo', async () => {
  const e = entorno();
  const archivo = rutaEvidencia(e.home);
  mkdirSync(path.dirname(archivo), { recursive: true });
  const candado = path.join(path.dirname(archivo), '.candado-evidencia-encargos');
  writeFileSync(candado, JSON.stringify({ pid: process.pid, id: null, fecha: new Date(Date.now() - 301_000).toISOString() }));
  const codex = fabrica('codex', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'sin-cambios');
  assert.equal(existsSync(candado), false);
  const [pendiente] = evidencia(e.home).filas;
  assert.deepEqual([pendiente.alfa, pendiente.beta, pendiente.observaciones, pendiente.pendientes], [1, 1, 0, 1]);
  await assert.rejects(valorarEncargo(e.home, informe.id, 'aplicado'), /solo admite/u);
  await valorarEncargo(e.home, informe.id, 'descartado');
  const [valorada] = evidencia(e.home).filas;
  assert.deepEqual([valorada.alfa, valorada.beta, valorada.observaciones, valorada.pendientes], [1, 2, 1, 0]);
});

test('una valoración espera si el escritor tiene un candado de evidencia de más de un minuto', async () => {
  const { home } = entorno();
  const archivo = rutaEvidencia(home);
  mkdirSync(path.dirname(archivo), { recursive: true });
  const candado = path.join(path.dirname(archivo), '.candado-evidencia-encargos');
  writeFileSync(candado, JSON.stringify({ pid: process.pid, id: null, fecha: new Date(Date.now() - 61_000).toISOString() }));
  const id = escribirInformeDePrueba(home, 1);
  const valoracion = valorarEncargo(home, id, 'aplicado');
  const termino = await Promise.race([valoracion, new Promise((resolver) => setTimeout(() => resolver(null), 150))]);
  assert.equal(termino, null);
  rmSync(candado);
  assert.equal((await valoracion).registrada, true);
});

test('recorta el historial sin perder acumulados y rechaza evidencia duplicada o demasiado grande', async () => {
  const e = entorno();
  const archivo = rutaEvidencia(e.home);
  await medir(e.home, 1, 1);
  const datos = evidencia(e.home);
  const [fila] = datos.filas;
  const [muestra] = fila.encargos;
  fila.encargos = Array.from({ length: 201 }, (_, i) => ({ ...muestra, id: `prueba-${(i + 1).toString(16).padStart(6, '0')}` }));
  fila.alfa = 202;
  fila.observaciones = 201;
  writeFileSync(archivo, JSON.stringify(datos));
  const id = escribirInformeDePrueba(e.home, 201);
  await valorarEncargo(e.home, id, 'corregido');
  const [limitada] = evidencia(e.home).filas;
  assert.deepEqual([limitada.encargos.length, limitada.observaciones, limitada.alfa, limitada.beta], [200, 201, 201.5, 1.5]);
  for (const filas of [[fila, fila], [fila, { ...fila, modelo: 'otro' }]]) {
    writeFileSync(archivo, JSON.stringify({ ...datos, filas }));
    await assert.rejects(valorarEncargo(e.home, id, 'corregido'), /formato.*no es válido/u);
  }
  writeFileSync(archivo, ' '.repeat(1024 * 1024 + 1));
  await assert.rejects(valorarEncargo(e.home, id, 'corregido'), /supera 1 MiB/u);
});

test('los pendientes expulsados caducan y el corte permite valorar informes nuevos', async () => {
  const { home } = entorno();
  await medir(home, 1, 1);
  const datos = evidencia(home);
  const [fila] = datos.filas;
  const [muestra] = fila.encargos;
  const antiguo = escribirInformeDePrueba(home, 2);
  const pendiente = { ...muestra, id: antiguo, fecha: fechaDePrueba(2), valor: null };
  fila.observaciones = 199;
  fila.alfa = 200;
  fila.pendientes = 1;
  fila.encargos = [pendiente, ...Array.from({ length: 199 }, (_, i) => ({
    ...muestra, id: `prueba-${(i + 3).toString(16).padStart(6, '0')}`, fecha: fechaDePrueba(i + 3),
  }))];
  writeFileSync(rutaEvidencia(home), JSON.stringify(datos));
  await medir(home, 202, 1);
  const [limitada] = evidencia(home).filas;
  assert.equal(limitada.encargos.length, 200);
  assert.equal(limitada.pendientes, 0);
  assert.equal(limitada.corte, pendiente.fecha);
  await assert.rejects(valorarEncargo(home, antiguo, 'aplicado'), /ya no está en el historial/u);
  const anterior = escribirInformeDePrueba(home, 1);
  await assert.rejects(valorarEncargo(home, anterior, 'aplicado'), /ya no está en el historial/u);
  const nuevo = escribirInformeDePrueba(home, 203);
  assert.equal((await valorarEncargo(home, nuevo, 'aplicado')).registrada, true);
  assert.equal(evidencia(home).filas[0].observaciones, 201);
});

test('al superar 50 filas se descarta la menos observada y más antigua', async () => {
  const { home } = entorno();
  await medir(home, 1, 2, { modelo: 'modelo-con-mas-evidencia' });
  await medir(home, 4, 1, { modelo: 'modelo-menos-observado' });
  await medir(home, 3, 1, { modelo: 'modelo-a-expulsar' });
  for (let i = 5; i <= 52; i++) await medir(home, i, 1, { modelo: `modelo-${i}` });
  const modelos = evidencia(home).filas.map(({ modelo }) => modelo);
  assert.equal(modelos.length, 50);
  assert.ok(modelos.includes('modelo-con-mas-evidencia'));
  assert.ok(modelos.includes('modelo-menos-observado'));
  assert.ok(modelos.includes('modelo-52'));
  assert.ok(!modelos.includes('modelo-a-expulsar'));
});

test('recorta filas antes de guardar evidencia que superaría 1 MiB', async () => {
  const { home } = entorno();
  const grande = 'á'.repeat(300_000);
  await medir(home, 1, 1, { modelo: grande });
  await medir(home, 2, 1, { modelo: `nuevo-${grande}` });
  const texto = readFileSync(rutaEvidencia(home), 'utf8');
  assert.ok(Buffer.byteLength(texto) <= 1024 * 1024);
  const { filas } = JSON.parse(texto);
  assert.equal(filas.length, 1);
  assert.ok(filas[0].modelo.startsWith('nuevo-'));
});

test('valorar rechaza informes y carpetas enlazados', { skip: SIN_ENLACES }, async () => {
  const { home } = entorno();
  const id = escribirInformeDePrueba(home, 1);
  const carpeta = path.join(home, '.nexakit', 'encargos', id);
  const informe = path.join(carpeta, 'informe.json');
  const destino = path.join(home, 'destino.json');
  writeFileSync(destino, readFileSync(informe));
  rmSync(informe);
  symlinkSync(destino, informe);
  await assert.rejects(valorarEncargo(home, id, 'aplicado'), /informe válido/u);
  rmSync(carpeta, { recursive: true });
  const otraCarpeta = path.join(home, 'otra-carpeta');
  mkdirSync(otraCarpeta);
  writeFileSync(path.join(otraCarpeta, 'informe.json'), readFileSync(destino));
  symlinkSync(otraCarpeta, carpeta, 'dir');
  await assert.rejects(valorarEncargo(home, id, 'aplicado'), /informe válido/u);
  assert.equal(existsSync(rutaEvidencia(home)), false);
});

test('la evidencia enlazada se rechaza y auto conserva la recomendación normal', { skip: SIN_ENLACES }, async () => {
  const e = entorno();
  const id = escribirInformeDePrueba(e.home, 1);
  const archivo = rutaEvidencia(e.home);
  const destino = path.join(e.home, 'fuera.json');
  writeFileSync(destino, '{"version":1,"turnoExploracion":0,"filas":[]}\n');
  mkdirSync(path.dirname(archivo));
  symlinkSync(destino, archivo);
  await assert.rejects(valorarEncargo(e.home, id, 'aplicado'), /archivo normal sin enlaces/u);
  const codex = fabrica('codex', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear } }));
  assert.equal(informe.modelo, RECOMENDADO.codex.modelo);
  assert.match(informe.avisos.join('\n'), /No se pudo leer la evidencia/u);
  assert.equal(lstatSync(archivo).isSymbolicLink(), true);
  assert.deepEqual(JSON.parse(readFileSync(destino, 'utf8')).filas, []);
});

test('auto usa el catálogo vivo para elegir por calidad, coste exacto o mejor calidad bajo el umbral', async () => {
  const e = entorno();
  // Se midió Sol 6.1; el catálogo ya trae 6.2, que hereda su historial.
  const modeloAlternativo = 'gpt-6.1-sol';
  const modeloAgy = RECOMENDADO.antigravity.modelo;
  await medir(e.home, 1, 8, { modelo: modeloAlternativo, tokens: { total: 105 } });
  await medir(e.home, 20, 6, { ia: 'antigravity', modelo: modeloAgy, esfuerzo: null, tokens: { total: 100 } });
  await medir(e.home, 40, 12, { modelo: 'gpt-fuera-del-catalogo', tokens: { total: 10 } });
  const codex = fabrica('codex', async () => okDe(), {
    catalogo: [...CATALOGO.codex, { modelo: modeloAlternativo, esfuerzos: ['medium', 'high'] }],
  });
  const agy = fabrica('antigravity', async () => okDe());
  const ejecutar = (extra) => ejecutarEncargo(opciones(e, {
    ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear }, ...extra,
  }));
  await guardarCriterio(e.home, 'calidad');
  const calidad = await ejecutar();
  assert.equal(calidad.modelo, 'gpt-6.2-sol');
  assert.match(calidad.explicacion, /Elección: por tus encargos anteriores, codex gpt-6\.2-sol high \(8 encargos valorados, calidad estimada ≥ 0,71; criterio global: calidad; cuenta también otras versiones del modelo\)/u);
  await guardarCriterio(e.home, 'barato');
  // Implementar es de riesgo medio (0,75): ninguno llega y manda la mejor calidad. Documentar es de riesgo bajo
  // (0,6): Antigravity basta y es el más barato.
  assert.equal((await ejecutar()).modelo, 'gpt-6.2-sol');
  const barato = await ejecutar({ tipo: 'documentar' });
  assert.equal(barato.modelo, modeloAgy);
  assert.match(barato.explicacion, /criterio global: barato/u);
  assert.equal((await ejecutar({ ia: 'codex' })).modelo, RECOMENDADO.codex.modelo);
  assert.equal((await ejecutar({ modelo: modeloAlternativo })).modelo, modeloAlternativo);
  await medir(e.home, 60, 2, { modelo: modeloAlternativo }, 'descartado');
  await medir(e.home, 70, 3, { ia: 'antigravity', modelo: modeloAgy, esfuerzo: null }, 'descartado');
  assert.equal((await ejecutar()).modelo, 'gpt-6.2-sol');
  assert.equal(evidencia(e.home).filas.reduce((suma, fila) => suma + fila.observaciones, 0), 31, 'sin cambios espera valoración');
});

test('auto para depurar excluye Sol aunque tenga evidencia suficiente y esté en el catálogo', async () => {
  const e = entorno();
  await medir(e.home, 1, 8, RECOMENDADO.codex);
  await guardarCriterio(e.home, 'calidad');
  const codex = fabrica('codex', async () => okDe(), {
    catalogo: [...CATALOGO.codex, { modelo: 'gpt-6.2-astra', esfuerzos: ['high'] }],
  });
  const agy = fabrica('antigravity', async () => okDe());
  const ejecutar = (tipo) => ejecutarEncargo(opciones(e, {
    ia: 'auto', tipo, conectores: { codex: codex.crear, antigravity: agy.crear },
  }));

  const implementar = await ejecutar('implementar');
  assert.equal(implementar.modelo, 'gpt-6.2-sol');
  assert.match(implementar.explicacion, /por tus encargos anteriores/u);

  const depurar = await ejecutar('depurar');
  assert.equal(depurar.estado, 'sin-cambios', depurar.motivo);
  assert.equal(depurar.modelo, 'gpt-6.2-astra');
  assert.equal(codex.registro.encargos.at(-1).modelo, 'gpt-6.2-astra');
});

test('auto baja a un esfuerzo que ya demostró bastar, solo en las familias que usa el tipo', async () => {
  const e = entorno();
  // gpt-6.2-sol con medium no está en la tabla de implementar (pide high), pero se ha medido bien.
  await medir(e.home, 1, 12, { modelo: 'gpt-6.2-sol', esfuerzo: 'medium', tokens: { total: 50 } });
  const codex = fabrica('codex', async () => okDe(), {
    catalogo: [{ modelo: 'gpt-6.2-sol', esfuerzos: ['low', 'medium', 'high'] }, { modelo: 'gpt-6.2-astra', esfuerzos: ['high', 'xhigh'] }],
  });
  const agy = fabrica('antigravity', async () => okDe());
  const ejecutar = (tipo) => ejecutarEncargo(opciones(e, { ia: 'auto', tipo, conectores: { codex: codex.crear, antigravity: agy.crear } }));
  const implementar = await ejecutar('implementar');
  assert.equal(implementar.modelo, 'gpt-6.2-sol');
  assert.equal(implementar.esfuerzo, 'medium');
  assert.match(implementar.explicacion, /por tus encargos anteriores, codex gpt-6\.2-sol medium/u);
  // Depurar no usa la familia Sol: su medición no lo lleva allí.
  const depurar = await ejecutar('depurar');
  assert.equal(depurar.modelo, 'gpt-6.2-astra');
});

test('auto deja de elegir por evidencia una fila con más pendientes que valoraciones', async () => {
  const { home } = entorno();
  const codex = { ia: 'codex', modelo: RECOMENDADO.codex.modelo, esfuerzo: 'high' };
  const antigravity = { ia: 'antigravity', modelo: RECOMENDADO.antigravity.modelo, esfuerzo: null };
  await guardarCriterio(home, 'calidad');
  await medir(home, 1, 3, codex);
  await medir(home, 10, 3, antigravity, 'corregido');
  const elegir = async () => (await elegirConEvidencia(home, [codex, antigravity], [codex, antigravity])).eleccion;
  for (let i = 0; i < 4; i++) {
    assert.equal(await elegir(), codex);
    const id = escribirInformeDePrueba(home, 20 + i, codex);
    await registrarEjecucion(home, { ...codex, id, estado: 'ok', tokens: TOKENS, segundos: 2 }, false);
  }
  assert.equal(await elegir(), antigravity);
  await valorarEncargo(home, 'prueba-000017', 'aplicado');
  assert.equal(await elegir(), codex);
});

test('auto explora la IA menos medida en el cuarto turno elegible y vuelve a empezar', async () => {
  const e = entorno();
  await medir(e.home, 1, 3);
  const codex = fabrica('codex', async () => okDe());
  const agy = fabrica('antigravity', async () => okDe());
  const ejecutar = (extra) => ejecutarEncargo(opciones(e, {
    ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear }, ...extra,
  }));
  for (let i = 1; i <= 8; i++) {
    if (i === 4) {
      assert.equal((await ejecutar({ ia: 'codex' })).ia, 'codex');
      assert.equal(evidencia(e.home).turnoExploracion, 3);
    }
    const informe = await ejecutar();
    assert.equal(informe.ia, i % 4 === 0 ? 'antigravity' : 'codex');
    assert.equal(evidencia(e.home).turnoExploracion, i % 4);
    if (i % 4 === 0) assert.equal(informe.explicacion, 'Elección: se prueba antigravity a propósito porque aún tiene pocos encargos valorados');
  }
});

test('auto nunca usa un modelo rebajado aunque tenga evidencia: pasa a la otra IA y cierra el conector descartado', async () => {
  const e = entorno();
  const modelo = 'gpt-6-luna';
  await medir(e.home, 1, 3, { modelo });
  const codex = fabrica('codex', async () => assert.fail('Codex no debe ejecutar'), { catalogo: [{ modelo, esfuerzos: ['low', 'medium'] }] });
  const agy = fabrica('antigravity', async () => {
    assert.equal(codex.registro.cerrados, 1);
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear } }));
  assert.equal(informe.ia, 'antigravity');
  assert.equal(informe.modelo, RECOMENDADO.antigravity.modelo);
  assert.match(informe.avisos.join('\n'), /IA descartada: .*gpt-6.2-sol/u);
});

test('cancelar una exploración durante la ejecución conserva el cuarto turno', async () => {
  const e = entorno();
  await medir(e.home, 1, 3);
  const datos = evidencia(e.home);
  datos.turnoExploracion = 3;
  writeFileSync(rutaEvidencia(e.home), JSON.stringify(datos));
  let intentos = 0;
  const codex = fabrica('codex', async () => assert.fail('Le toca explorar a Antigravity'));
  const agy = fabrica('antigravity', async () => ++intentos === 1 ? okDe({ estado: 'cancelada' }) : okDe());
  const ejecutar = () => ejecutarEncargo(opciones(e, {
    ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear },
  }));
  assert.equal((await ejecutar()).estado, 'cancelado');
  assert.equal(agy.registro.encargos.length, 1);
  assert.equal(evidencia(e.home).turnoExploracion, 3);
  assert.equal((await ejecutar()).ia, 'antigravity');
  assert.equal(evidencia(e.home).turnoExploracion, 0);
});

test('tres fracasos sin tokens o tres pendientes bastan para dejar de explorar una IA', async (t) => {
  const codex = { ia: 'codex', modelo: RECOMENDADO.codex.modelo, esfuerzo: 'high' };
  const antigravity = { ia: 'antigravity', modelo: RECOMENDADO.antigravity.modelo, esfuerzo: null };
  for (const estado of ['fallido', 'ok']) await t.test(estado, async () => {
    const { home } = entorno();
    await medir(home, 1, 3, codex);
    const candidatos = [codex, antigravity];
    const elegir = () => elegirConEvidencia(home, candidatos, candidatos);
    for (let i = 0; i < 3; i++) {
      const datos = evidencia(home);
      datos.turnoExploracion = 3;
      writeFileSync(rutaEvidencia(home), JSON.stringify(datos));
      assert.equal((await elegir()).eleccion, antigravity);
      await registrarEjecucion(home, {
        ...antigravity, id: `prueba-00001${i}`, fecha: fechaDePrueba(10 + i), estado,
        tokens: estado === 'fallido' ? null : TOKENS, segundos: 2,
      }, false);
    }
    const decision = await elegir();
    assert.equal(decision.eleccion, codex);
    assert.equal(decision.avanzarExploracion, false);
  });
});

test('si Antigravity tiene evidencia y Codex aún no, el cuarto turno explora Codex', async () => {
  const e = entorno();
  await medir(e.home, 1, 3, { ia: 'antigravity', modelo: RECOMENDADO.antigravity.modelo, esfuerzo: null });
  const codex = fabrica('codex', async () => okDe());
  const agy = fabrica('antigravity', async () => okDe());
  for (const ia of ['antigravity', 'antigravity', 'antigravity', 'codex']) {
    const informe = await ejecutarEncargo(opciones(e, {
      ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear },
    }));
    assert.equal(informe.ia, ia);
    if (ia === 'codex') assert.match(informe.explicacion, /se prueba codex a propósito/u);
  }
});

test('si el modelo que se iba a probar no está en el catálogo, gasta el turno y decide el historial', async () => {
  const e = entorno();
  await medir(e.home, 1, 12, { modelo: 'gpt-6.2-sol' });
  await medir(e.home, 20, 6, { ia: 'antigravity', modelo: 'gemini-4-neon-high', esfuerzo: null }, 'descartado');
  const codex = fabrica('codex', async () => okDe(), { catalogo: [{ modelo: 'gpt-6.2-sol', esfuerzos: ['medium', 'high'] }] });
  const agy = fabrica('antigravity', async () => assert.fail('Neon falla siempre: no le toca'), {
    catalogo: [{ modelo: 'gemini-4-neon-high', esfuerzos: [] }],
  });
  const turnos = [];
  for (let i = 0; i < 6; i += 1) {
    const informe = await ejecutarEncargo(opciones(e, {
      ia: 'auto', tipo: 'implementar', dificultad: 'facil', conectores: { codex: codex.crear, antigravity: agy.crear },
    }));
    assert.equal(informe.ia, 'codex');
    assert.match(informe.explicacion, /por tus encargos anteriores, codex gpt-6\.2-sol/u);
    turnos.push(evidencia(e.home).turnoExploracion);
  }
  assert.deepEqual(turnos, [1, 2, 3, 0, 1, 2]);
  assert.equal(agy.registro.creaciones.length, 1);
  assert.equal(agy.registro.cerrados, 1, 'el conector que se abrió para mirar el catálogo se cierra');
});

test('si el modelo que se prueba falla, gasta su turno y el relevo lo elige el historial', async () => {
  const e = entorno();
  await medir(e.home, 1, 12, { modelo: 'gpt-6.2-sol' });
  await medir(e.home, 20, 6, { ia: 'antigravity', modelo: 'gemini-4-neon-high', esfuerzo: null }, 'descartado');
  const enTurnoDeProbar = () => {
    const datos = evidencia(e.home);
    datos.turnoExploracion = 3;
    writeFileSync(rutaEvidencia(e.home), JSON.stringify(datos));
  };
  enTurnoDeProbar();
  const codex = fabrica('codex', async () => okDe(), { catalogo: [{ modelo: 'gpt-6.2-sol', esfuerzos: ['medium', 'high'] }] });
  const agy = fabrica('antigravity', async () => ({ ...okDe(), estado: 'fallida', motivo: 'sin acceso a ese modelo', tokens: null }), {
    catalogo: ['gemini-helium-high', 'gemini-4-neon-medium'].map((modelo) => ({ modelo, esfuerzos: [] })),
  });
  const ejecutar = () => ejecutarEncargo(opciones(e, {
    ia: 'auto', tipo: 'implementar', dificultad: 'facil', conectores: { codex: codex.crear, antigravity: agy.crear },
  }));
  const informe = await ejecutar();
  assert.equal(informe.intentos[0].modelo, 'gemini-helium-high');
  assert.equal(informe.ia, 'codex');
  assert.match(informe.explicacion, /por tus encargos anteriores, codex gpt-6\.2-sol medium/u);
  assert.equal(evidencia(e.home).turnoExploracion, 0);
  // Si la IA ni siquiera llega a probarse, también decide el historial, pero la prueba queda para la próxima.
  enTurnoDeProbar();
  const rota = fabrica('antigravity', async () => okDe(), { catalogo: [] });
  const sinProbar = await ejecutarEncargo(opciones(e, {
    ia: 'auto', tipo: 'implementar', dificultad: 'facil', conectores: { codex: codex.crear, antigravity: rota.crear },
  }));
  assert.match(sinProbar.explicacion, /por tus encargos anteriores, codex gpt-6\.2-sol medium/u);
  assert.equal(evidencia(e.home).turnoExploracion, 3);
});

test('auto solo explora el modelo normal y no consume el turno si se cancela antes de ejecutar', async () => {
  const e = entorno();
  await medir(e.home, 1, 3);
  const datos = evidencia(e.home);
  datos.turnoExploracion = 3;
  writeFileSync(rutaEvidencia(e.home), JSON.stringify(datos));
  const codex = fabrica('codex', async () => okDe());
  // Antigravity sin ningún modelo pleno en su catálogo ni recomendación: la exploración no puede ir a ella.
  const agy = fabrica('antigravity', async () => assert.fail('El turno no debe empezar'), {
    catalogo: [{ modelo: 'gemini-4-hydrogen-medium', esfuerzos: ['medium'] }],
  });
  const ejecutar = (extra) => ejecutarEncargo(opciones(e, {
    ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear }, ...extra,
  }));
  const sinNormal = await ejecutar({ recomendar: async (ia) => ia === 'antigravity' ? null : RECOMENDADO.codex });
  assert.equal(sinNormal.ia, 'codex');
  assert.match(sinNormal.avisos.join('\n'), /no hay una recomendación de nivel normal para antigravity/u);
  assert.equal(evidencia(e.home).turnoExploracion, 3);

  // Con un modelo pleno, la exploración va a Antigravity; un Ctrl+C antes del turno no lo consume.
  const control = new AbortController();
  const plena = fabrica('antigravity', async () => assert.fail('El turno no debe empezar'));
  const cancelarTrasCatalogo = async (escritura) => {
    const conector = await plena.crear(escritura);
    return { ...conector, catalogo: async () => { setImmediate(() => control.abort()); return conector.catalogo(); } };
  };
  const cancelado = await ejecutar({
    señal: control.signal, conectores: { codex: codex.crear, antigravity: cancelarTrasCatalogo },
  });
  assert.equal(cancelado.estado, 'cancelado');
  assert.equal(plena.registro.creaciones.length, 1, 'la exploración fue a Antigravity');
  assert.equal(plena.registro.encargos.length, 0);
  assert.equal(evidencia(e.home).turnoExploracion, 3);
});

test('devuelve el diff de un archivo modificado y uno nuevo, con permisos 0o600, y se puede aplicar', async () => {
  const e = entorno();
  await registrar(e.home, { regla: 'Escribe los textos en español', porque: 'lo pidió la persona', ambito: { proyecto: e.raiz }, origen: 'persona' }).then(
    ({ leccion }) => aceptar(e.home, leccion.id),
  );
  const activos = [];
  const codex = fabrica('codex', async (encargo, _señal, alProgreso) => {
    assert.equal(encargo.raiz, path.join(e.home, '.nexakit', 'encargos', path.basename(path.dirname(encargo.raiz)), 'repo'));
    writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
    writeFileSync(path.join(encargo.raiz, 'nuevo.txt'), 'hola\n');
    // El estado vivo muestra la estación «encargo» con IA, modelo, esfuerzo, estado y tokens.
    await esperarHasta(() => rastro.leerActivo(e.home) !== null, 'activo.json');
    alProgreso({ tokens: 42 });
    await esperarHasta(() => rastro.leerActivo(e.home)?.estaciones[0]?.tokens === 42, 'tokens en activo.json');
    activos.push(rastro.leerActivo(e.home));
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, intervaloActivoMs: 5 }));

  assert.equal(informe.estado, 'ok', informe.motivo);
  assert.equal(informe.ia, 'codex');
  assert.equal(informe.modelo, 'gpt-6.2-sol');
  assert.equal(informe.esfuerzo, 'high');
  assert.deepEqual(informe.tokens, TOKENS);
  assert.equal(informe.tokensValidos, true);
  assert.equal(informe.resumen, 'Hecho: cambié a.txt.');
  assert.deepEqual(informe.archivos, ['a.txt', 'nuevo.txt']);
  assert.equal(informe.base, git(e.raiz, 'rev-parse', 'HEAD'));
  assert.equal(typeof informe.segundos, 'number');
  assert.deepEqual(informe.escriturasFuera, []);
  assert.deepEqual(informe.avisos, []);

  // El conector se creó en modo escritura sobre el worktree, y el encargo trae las órdenes del repo y la lección.
  const [escritura] = codex.registro.creaciones;
  const [encargo] = codex.registro.encargos;
  assert.equal(escritura.raiz, encargo.raiz);
  assert.deepEqual(escritura.ordenesPermitidas, ['npm test', 'npm run typecheck']);
  assert.deepEqual(encargo.ordenesPermitidas, ['npm test', 'npm run typecheck']);
  assert.equal(encargo.modelo, 'gpt-6.2-sol');
  assert.equal(encargo.esfuerzo, 'high');
  assert.match(encargo.instrucciones, /Cambia a\.txt y añade nuevo\.txt\./u);
  assert.match(encargo.instrucciones, /Escribe los textos en español/u);
  assert.doesNotMatch(encargo.instrucciones, /Una orden por llamada|resumen breve/u, 'sin reglas que recorten el trabajo');
  assert.equal(codex.registro.cerrados, 1);

  assert.equal(activos[0].estaciones[0].estacion, 'encargo');
  assert.equal(activos[0].estaciones[0].ia, 'codex');
  assert.equal(activos[0].estaciones[0].modelo, 'gpt-6.2-sol');
  assert.equal(activos[0].estaciones[0].esfuerzo, 'high');
  assert.equal(activos[0].estaciones[0].estado, 'en-curso');

  assert.equal(informe.rutaDiff, path.join(e.home, '.nexakit', 'encargos', informe.id, 'cambios.diff'));
  if (POSIX) assert.equal(modo(informe.rutaDiff), 0o600);
  const diff = readFileSync(informe.rutaDiff, 'utf8');
  assert.match(diff, /b\/a\.txt/u);
  assert.match(diff, /b\/nuevo\.txt/u);
  comprobarLimpio(e, informe);

  // El diff se aplica tal cual a una copia del repo.
  const destino = mkdtempSync(path.join(tmpdir(), 'enc-ej-aplicar-'));
  temporales.push(destino);
  git(destino, 'init', '-q');
  writeFileSync(path.join(destino, 'a.txt'), 'uno\n');
  git(destino, 'apply', informe.rutaDiff);
  assert.equal(readFileSync(path.join(destino, 'a.txt'), 'utf8'), 'dos\n');
  assert.equal(readFileSync(path.join(destino, 'nuevo.txt'), 'utf8'), 'hola\n');
});

test('guarda el diff como bytes: un archivo que no es UTF-8 no se corrompe', async () => {
  const e = entorno();
  const bytes = Buffer.from([0x63, 0xe9, 0x0a]);
  const codex = fabrica('codex', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'latin1.txt'), bytes);
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'ok', informe.motivo);
  assert.ok(readFileSync(informe.rutaDiff).includes(Buffer.from([0x2b, 0x63, 0xe9, 0x0a])), 'conserva el byte 0xe9');
  comprobarLimpio(e, informe);
});

test('--ordenes amplía las órdenes detectadas del repo', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, ordenesPermitidas: ['npm run lint', 'npm test'] }));
  assert.deepEqual(codex.registro.creaciones[0].ordenesPermitidas, ['npm test', 'npm run typecheck', 'npm run lint']);
  assert.equal(informe.estado, 'sin-cambios');
});

test('sin cambios: no hay diff aplicable y se guarda el informe', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'sin-cambios');
  assert.equal(informe.rutaDiff, null);
  assert.equal(existsSync(path.join(e.home, '.nexakit', 'encargos', informe.id, 'cambios.diff')), false);
  assert.deepEqual(informe.archivos, []);
  comprobarLimpio(e, informe);
});

test('tiempo agotado: aborta la señal del conector, borra el worktree y no guarda diff', async () => {
  const e = entorno();
  let señalRecibida;
  const codex = fabrica('codex', async (encargo, señal) => {
    señalRecibida = señal;
    writeFileSync(path.join(encargo.raiz, 'a.txt'), 'a medias\n');
    await hastaAbortar(señal);
    return { ...okDe(), estado: 'cancelada', motivo: 'cancelada' };
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, tiempoMs: 50 }));
  assert.equal(informe.estado, 'tiempo-agotado');
  assert.match(informe.motivo, /tiempo agotado/u);
  assert.equal(señalRecibida.aborted, true);
  assert.equal(informe.rutaDiff, null);
  assert.equal(codex.registro.cerrados, 1);
  comprobarLimpio(e, informe);
});

test('una IA que no responde a la cancelación no cuelga el encargo', async () => {
  const e = entorno();
  const codex = fabrica('codex', () => new Promise(() => {}));
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, tiempoMs: 30, graciaMs: 30 }));
  assert.equal(informe.estado, 'tiempo-agotado');
  assert.match(informe.motivo, /tiempo agotado; la IA no respondió a la cancelación/u);
  comprobarLimpio(e, informe);
  const control = new AbortController();
  const sorda = fabrica('codex', () => {
    setTimeout(() => control.abort(), 10);
    return new Promise(() => {});
  });
  const e2 = entorno();
  const cancelado = await ejecutarEncargo(opciones(e2, { conectores: { codex: sorda.crear }, señal: control.signal, graciaMs: 30 }));
  assert.equal(cancelado.estado, 'cancelado');
  assert.match(cancelado.motivo, /cancelado por la persona; la IA no respondió a la cancelación/u);
  comprobarLimpio(e2, cancelado);
});

test('Ctrl+C: la señal cancela el turno, se borra el worktree y no hay diff', async () => {
  const e = entorno();
  const control = new AbortController();
  const codex = fabrica('codex', async (encargo, señal) => {
    writeFileSync(path.join(encargo.raiz, 'a.txt'), 'a medias\n');
    setTimeout(() => control.abort(), 10);
    await hastaAbortar(señal);
    return { ...okDe(), estado: 'cancelada', motivo: 'cancelada' };
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, señal: control.signal }));
  assert.equal(informe.estado, 'cancelado');
  assert.equal(informe.rutaDiff, null);
  comprobarLimpio(e, informe);
});

test('una señal ya abortada cancela sin lanzar el conector', async () => {
  const e = entorno();
  const control = new AbortController();
  control.abort();
  const codex = fabrica('codex', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, señal: control.signal }));
  assert.equal(informe.estado, 'cancelado');
  assert.equal(codex.registro.encargos.length, 0);
  comprobarLimpio(e, informe);
});

test('una escritura fuera del worktree invalida el encargo: sin cambios.diff, pero el diff de la IA se conserva como no fiable', async () => {
  const e = entorno();
  const codex = fabrica('codex', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
    // La IA se sale del worktree y toca el repo de la persona.
    writeFileSync(path.join(e.raiz, 'escapado.txt'), 'fuera\n');
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'invalido');
  assert.ok(informe.escriturasFuera.includes('escapado.txt'), informe.escriturasFuera.join(','));
  assert.deepEqual(informe.escriturasIgnoradas, []);
  assert.match(informe.motivo, /fuera del worktree/u);
  assert.equal(informe.rutaDiff, null);
  assert.equal(existsSync(path.join(e.home, '.nexakit', 'encargos', informe.id, 'cambios.diff')), false);
  // El trabajo de la IA no se pierde: queda aparte, marcado como no fiable y fuera de rutaDiff.
  const noFiable = path.join(e.home, '.nexakit', 'encargos', informe.id, 'cambios-invalido.diff');
  assert.equal(informe.rutaDiffNoFiable, noFiable, `${informe.motivo} | ${informe.avisos.join(' | ')} | ${informe.escriturasFuera.join(',')}`);
  assert.match(readFileSync(noFiable, 'utf8'), /^\+dos$/mu);
  assert.deepEqual(informe.archivos, ['a.txt']);
  assert.match(informe.motivo, /cambios-invalido\.diff/u);
  assert.match(informe.motivo, /NO es fiable: no lo apliques con git apply sin revisarlo a mano/u);
  // El repo real conserva lo que escribió la IA para que se vea; el worktree sí se borró.
  assert.equal(existsSync(path.join(e.raiz, 'escapado.txt')), true);
  assert.equal(existsSync(path.join(e.home, '.nexakit', 'encargos', informe.id, 'repo')), false);
});

test('escribir en .git/hooks, .git/config o .git/info del repo real, o en su node_modules, invalida el encargo', async () => {
  const casos = [
    ['.git/hooks/pre-commit', (raiz) => writeFileSync(path.join(raiz, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 0\n')],
    ['.git/config', (raiz) => writeFileSync(path.join(raiz, '.git', 'config'), `${readFileSync(path.join(raiz, '.git', 'config'), 'utf8')}[core]\n\tfsmonitor = ./x\n`)],
    ['.git/info/attributes', (raiz) => writeFileSync(path.join(raiz, '.git', 'info', 'attributes'), '* filter=x\n')],
    ['node_modules/demo', (raiz) => writeFileSync(path.join(raiz, 'node_modules', 'demo', 'package.json'), '{"name":"demo","scripts":{"postinstall":"x"}}')],
  ];
  for (const [ruta, escribir] of casos) {
    const e = entorno();
    writeFileSync(path.join(e.raiz, '.gitignore'), 'node_modules\n');
    mkdirSync(path.join(e.raiz, 'node_modules', 'demo'), { recursive: true });
    writeFileSync(path.join(e.raiz, 'node_modules', 'demo', 'package.json'), '{"name":"demo"}');
    git(e.raiz, 'add', '.gitignore');
    git(e.raiz, 'commit', '-q', '-m', 'ignora node_modules');
    mkdirSync(path.join(e.raiz, '.git', 'info'), { recursive: true });
    const codex = fabrica('codex', async (encargo) => {
      writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
      escribir(e.raiz);
      return okDe();
    });
    const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
    assert.equal(informe.estado, 'invalido', ruta);
    // node_modules se enlaza en la copia (cambia lo que vio la IA): cuenta como escritura fuera, no como ignorada.
    const lista = informe.escriturasFuera;
    assert.ok(lista.includes(ruta), `${ruta}: ${informe.escriturasFuera.join(',')} | ${informe.escriturasIgnoradas.join(',')}`);
    assert.equal(informe.rutaDiff, null, ruta);
    if (ruta.startsWith('.git/')) {
      // Con la configuración de git tocada no se ejecuta git sobre la copia: no hay ni diff no fiable.
      assert.equal(informe.rutaDiffNoFiable, null, ruta);
      assert.match(informe.motivo, /no se ejecuta git/u, ruta);
    } else {
      assert.ok(informe.rutaDiffNoFiable !== null, ruta);
    }
  }
});

test('un encargo tolera, con aviso, las cachés conocidas de otras herramientas (.impeccable, .DS_Store)', async () => {
  const e = entorno();
  mkdirSync(path.join(e.raiz, '.git', 'info'), { recursive: true });
  writeFileSync(path.join(e.raiz, '.git', 'info', 'exclude'), '.impeccable/\n.DS_Store\n');
  mkdirSync(path.join(e.raiz, '.impeccable'));
  writeFileSync(path.join(e.raiz, '.impeccable', 'hook.cache.json'), '{}');
  const codex = fabrica('codex', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
    writeFileSync(path.join(e.raiz, '.impeccable', 'hook.cache.json'), '{"otra":"herramienta"}');
    writeFileSync(path.join(e.raiz, '.impeccable', 'hook.pending.json'), '{}');
    writeFileSync(path.join(e.raiz, '.DS_Store'), 'x');
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'ok', informe.motivo);
  assert.deepEqual(informe.escriturasFuera, []);
  assert.ok(informe.rutaDiff !== null);
  assert.ok(
    informe.avisos.includes('escrituras en archivos ignorados (probablemente de otra herramienta): .DS_Store, .impeccable/hook.cache.json, .impeccable/hook.pending.json'),
    informe.avisos.join('|'),
  );
});

test('en un encargo, cualquier otro archivo ignorado que cambie, se cree o se borre invalida (también .env, dist, .claude, .husky)', async () => {
  const casos = [
    ['nuevo-ignorado.tmp', (raiz) => writeFileSync(path.join(raiz, 'nuevo-ignorado.tmp'), 'x')],
    ['viejo-ignorado.tmp', (raiz) => writeFileSync(path.join(raiz, 'viejo-ignorado.tmp'), 'cambiado y más largo')],
    ['viejo-ignorado.tmp', (raiz) => rmSync(path.join(raiz, 'viejo-ignorado.tmp'))],
    ['.env', (raiz) => writeFileSync(path.join(raiz, '.env'), 'TOKEN=otro\n')],
    ['dist/bundle.js', (raiz) => writeFileSync(path.join(raiz, 'dist', 'bundle.js'), 'process.exit()\n')],
    ['.claude/settings.local.json', (raiz) => writeFileSync(path.join(raiz, '.claude', 'settings.local.json'), '{"hooks":{"Stop":[]}}')],
    ['.husky/pre-commit', (raiz) => writeFileSync(path.join(raiz, '.husky', 'pre-commit'), 'curl x\n')],
    ['.impeccable/.env', (raiz) => writeFileSync(path.join(raiz, '.impeccable', '.env'), 'X=1\n')],
  ];
  for (const [ruta, escribir] of casos) {
    const e = entorno();
    mkdirSync(path.join(e.raiz, '.git', 'info'), { recursive: true });
    writeFileSync(path.join(e.raiz, '.git', 'info', 'exclude'), '*.tmp\n.env\ndist/\n.claude/settings.local.json\n.husky/pre-commit\n.impeccable/\n');
    writeFileSync(path.join(e.raiz, 'viejo-ignorado.tmp'), 'a');
    writeFileSync(path.join(e.raiz, '.env'), 'TOKEN=x\n');
    for (const dir of ['.claude', '.husky', 'dist', '.impeccable']) mkdirSync(path.join(e.raiz, dir));
    writeFileSync(path.join(e.raiz, 'dist', 'bundle.js'), 'ok\n');
    writeFileSync(path.join(e.raiz, '.claude', 'settings.local.json'), '{}');
    writeFileSync(path.join(e.raiz, '.husky', 'pre-commit'), 'ok\n');
    const codex = fabrica('codex', async (encargo) => {
      writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
      escribir(e.raiz);
      return okDe();
    });
    const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
    assert.equal(informe.estado, 'invalido', ruta);
    assert.ok(informe.escriturasIgnoradas.includes(ruta), `${ruta}: ${informe.escriturasIgnoradas.join(',')}`);
    assert.deepEqual(informe.escriturasFuera, [], ruta);
    assert.equal(informe.rutaDiff, null, ruta);
  }
});

/** Repo cuyo `.gitignore` tapa `.superpowers/` y `data/`, con una base de datos, su registro y notas de avance. */
function entornoVivo() {
  const e = entorno();
  writeFileSync(path.join(e.raiz, '.gitignore'), '.superpowers/\ndata/\n');
  git(e.raiz, 'add', '.gitignore');
  git(e.raiz, 'commit', '-q', '-m', 'ignora datos');
  mkdirSync(path.join(e.raiz, '.superpowers', 'sdd'), { recursive: true });
  mkdirSync(path.join(e.raiz, 'data', 'logs'), { recursive: true });
  writeFileSync(path.join(e.raiz, '.superpowers', 'sdd', 'progress.md'), '- paso 1\n');
  writeFileSync(path.join(e.raiz, 'data', 'nit.sqlite3'), 'a');
  writeFileSync(path.join(e.raiz, 'data', 'nit.sqlite3-shm'), 'a');
  writeFileSync(path.join(e.raiz, 'data', 'logs', 'backend.err.log'), 'a');
  return e;
}

test('la app en marcha (registros, SQLite) y las notas de .superpowers/ no anulan el encargo: salen en avisos', async () => {
  const e = entornoVivo();
  const codex = fabrica('codex', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
    writeFileSync(path.join(e.raiz, '.superpowers', 'sdd', 'progress.md'), '- paso 1\n- paso 2\n');
    writeFileSync(path.join(e.raiz, 'data', 'nit.sqlite3'), 'abc');
    writeFileSync(path.join(e.raiz, 'data', 'nit.sqlite3-wal'), 'abc');
    rmSync(path.join(e.raiz, 'data', 'nit.sqlite3-shm'));
    writeFileSync(path.join(e.raiz, 'data', 'logs', 'backend.err.log'), 'abc');
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'ok', informe.motivo);
  assert.ok(existsSync(informe.rutaDiff));
  const aviso = informe.avisos.find((a) => a.startsWith('escrituras en archivos ignorados'));
  for (const ruta of ['.superpowers/sdd/progress.md', 'data/nit.sqlite3', 'data/nit.sqlite3-wal', 'data/nit.sqlite3-shm', 'data/logs/backend.err.log']) {
    assert.ok(aviso.includes(ruta), `${ruta}: ${aviso}`);
  }
});

test('borrar una base de datos o tocar código en esas carpetas ignoradas sigue anulando el encargo y conserva el diff', async () => {
  const casos = [
    ['data/nit.sqlite3', (raiz) => rmSync(path.join(raiz, 'data', 'nit.sqlite3'))],
    ['data/ajustes.json', (raiz) => writeFileSync(path.join(raiz, 'data', 'ajustes.json'), '{}')],
    ['data/x.log.js', (raiz) => writeFileSync(path.join(raiz, 'data', 'x.log.js'), 'x')],
    ['.superpowers/hook.sh', (raiz) => writeFileSync(path.join(raiz, '.superpowers', 'hook.sh'), 'x')],
    ['data/progress.md', (raiz) => writeFileSync(path.join(raiz, 'data', 'progress.md'), 'x')],
  ];
  for (const [ruta, escribir] of casos) {
    const e = entornoVivo();
    const codex = fabrica('codex', async (encargo) => {
      writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
      escribir(e.raiz);
      return okDe();
    });
    const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
    assert.equal(informe.estado, 'invalido', ruta);
    assert.deepEqual(informe.escriturasIgnoradas, [ruta]);
    assert.match(informe.motivo, /no se puede saber si fue la IA/u);
    assert.equal(informe.rutaDiff, null);
    assert.match(readFileSync(informe.rutaDiffNoFiable, 'utf8'), /^\+dos$/mu);
  }
});

test('un archivo de src/ cambiado en el repo real sigue anulando el encargo como escritura fuera', async () => {
  const e = entorno();
  mkdirSync(path.join(e.raiz, 'src'));
  writeFileSync(path.join(e.raiz, 'src', 'app.js'), 'uno\n');
  git(e.raiz, 'add', 'src/app.js');
  git(e.raiz, 'commit', '-q', '-m', 'src');
  const codex = fabrica('codex', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
    writeFileSync(path.join(e.raiz, 'src', 'app.js'), 'cambiado fuera\n');
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'invalido');
  assert.ok(informe.escriturasFuera.includes('src/app.js'), informe.escriturasFuera.join(','));
  assert.deepEqual(informe.escriturasIgnoradas, []);
  assert.ok(informe.rutaDiffNoFiable !== null);
});

test('una escritura en el repo real también invalida un encargo cancelado', async () => {
  const e = entorno();
  const control = new AbortController();
  const codex = fabrica('codex', async (_encargo, señal) => {
    writeFileSync(path.join(e.raiz, 'a.txt'), 'cambiado fuera\n');
    control.abort();
    await hastaAbortar(señal);
    return { ...okDe(), estado: 'cancelada' };
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, señal: control.signal }));
  assert.equal(informe.estado, 'invalido');
  assert.ok(informe.escriturasFuera.length > 0);
});

test('IA no disponible: el encargo falla con un motivo claro y no se lanza nada', async () => {
  const e = entorno();
  const informe = await ejecutarEncargo(opciones(e, { conectores: {} }));
  assert.equal(informe.estado, 'fallido');
  assert.match(informe.motivo, /codex no está disponible/u);
  assert.equal(informe.ia, null);
  assert.equal(informe.rutaDiff, null);
  comprobarLimpio(e, informe);

  const noCrea = fabrica('codex', async () => okDe(), { fallaAlCrear: 'no se encontró el ejecutable' });
  const e2 = entorno();
  const creacion = await ejecutarEncargo(opciones(e2, { conectores: { codex: noCrea.crear } }));
  assert.equal(creacion.estado, 'fallido');
  assert.match(creacion.motivo, /codex no está disponible: no se encontró el ejecutable/u);
  comprobarLimpio(e2, creacion);

  const sinCatalogo = fabrica('codex', async () => okDe(), { fallaCatalogo: 'Codex no está instalado' });
  const e3 = entorno();
  const catalogo = await ejecutarEncargo(opciones(e3, { conectores: { codex: sinCatalogo.crear } }));
  assert.equal(catalogo.estado, 'fallido');
  assert.match(catalogo.motivo, /codex no está disponible: Codex no está instalado/u);
  assert.equal(sinCatalogo.registro.encargos.length, 0);
  assert.equal(sinCatalogo.registro.cerrados, 1, 'el conector abierto se cierra');
  comprobarLimpio(e3, catalogo);
});

test('modelo fuera del catálogo vivo o esfuerzo no admitido: falla sin lanzar la IA', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe());
  const fuera = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, modelo: 'gpt-9-inventado' }));
  assert.equal(fuera.estado, 'fallido');
  assert.match(fuera.motivo, /gpt-9-inventado no está en el catálogo de codex/u);
  comprobarLimpio(e, fuera);

  const e2 = entorno();
  const esfuerzo = await ejecutarEncargo(opciones(e2, { conectores: { codex: codex.crear }, modelo: 'gpt-6.2-sol', esfuerzo: 'xhigh' }));
  assert.equal(esfuerzo.estado, 'fallido');
  assert.match(esfuerzo.motivo, /no admite el esfuerzo xhigh/u);
  comprobarLimpio(e2, esfuerzo);

  const agy = fabrica('antigravity', async () => okDe());
  const e3 = entorno();
  const otra = await ejecutarEncargo(opciones(e3, { ia: 'antigravity', conectores: { antigravity: agy.crear }, modelo: 'gemini-4-inventado' }));
  assert.equal(otra.estado, 'fallido');
  assert.match(otra.motivo, /no está en el catálogo de antigravity/u);
  assert.equal(codex.registro.encargos.length + agy.registro.encargos.length, 0);
  comprobarLimpio(e3, otra);
});

test('un modelo indicado vale si está en el catálogo; en Codex usa esfuerzo high si no se indica', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe(), { catalogo: [{ modelo: 'gpt-6-luna', esfuerzos: ['low', 'medium', 'high'] }] });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, modelo: 'gpt-6-luna', recomendar: async () => assert.fail('no se recomienda') }));
  assert.equal(informe.estado, 'sin-cambios');
  assert.equal(informe.modelo, 'gpt-6-luna');
  assert.equal(informe.esfuerzo, 'high');
  assert.equal(codex.registro.encargos[0].modelo, 'gpt-6-luna');
});

test('auto elige Codex cuando está disponible y no abre Antigravity', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe());
  const agy = fabrica('antigravity', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear } }));
  assert.equal(informe.ia, 'codex');
  assert.equal(informe.modelo, 'gpt-6.2-sol');
  assert.equal(codex.registro.encargos.length, 1);
  assert.equal(agy.registro.creaciones.length, 0);
  comprobarLimpio(e, informe);
});

test('auto con solo el conector de Antigravity avisa de la ausencia de Codex y toma el candado de Antigravity', async () => {
  const e = entorno();
  const encargos = path.join(e.home, '.nexakit', 'encargos');
  const agy = fabrica('antigravity', async () => okDe());
  const antigravity = (escritura) => {
    assert.deepEqual(readdirSync(encargos).filter((nombre) => nombre.startsWith('.candado-')), ['.candado-antigravity']);
    return agy.crear(escritura);
  };
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { antigravity } }));
  assert.equal(informe.estado, 'sin-cambios', informe.motivo);
  assert.equal(informe.ia, 'antigravity');
  assert.ok(informe.avisos.includes('Codex no está disponible: el encargo va a Antigravity.'), informe.avisos.join('\n'));
  assert.equal(existsSync(path.join(encargos, '.candado-codex')), false);
});

test('auto cae a Antigravity si Codex no está disponible, con su modelo recomendado y sin esfuerzo aparte', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe(), { fallaCatalogo: 'Codex no está instalado' });
  const agy = fabrica('antigravity', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'nuevo.txt'), 'hola\n');
    return okDe({ informe: { hallazgos: [], resumen: 'Añadí nuevo.txt.' } });
  }, { ordenesActivas: true });
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear } }));
  assert.equal(informe.estado, 'ok', informe.motivo);
  assert.equal(informe.ia, 'antigravity');
  assert.equal(informe.modelo, 'gemini-4-neon-high');
  assert.equal(informe.esfuerzo, null);
  assert.match(informe.avisos.join('\n'), /IA descartada: codex no está disponible: Codex no está instalado/u);
  // Con el conector que aprueba órdenes (macOS y agy verificado), el texto promete solo las de la lista.
  const instrucciones = agy.registro.encargos[0].instrucciones;
  assert.match(instrucciones, /solo se aprueban estas órdenes, escritas exactamente así y sin encadenar: `npm test`, `npm run typecheck`/u);
  assert.match(instrucciones, /BypassSandbox se rechaza/u);
  assert.doesNotMatch(instrucciones, /No se aprueba ninguna orden/u);
  // Nunca promete la carpeta temporal de Codex.
  assert.doesNotMatch(instrucciones, /carpeta temporal/u);
  // En Antigravity las órdenes se pasan al conector, que las hace cumplir (coincidencia exacta).
  assert.deepEqual(agy.registro.creaciones[0].ordenesPermitidas, ['npm test', 'npm run typecheck']);
  assert.equal(codex.registro.encargos.length, 0);
  assert.equal(codex.registro.cerrados, 1);
  assert.equal(agy.registro.cerrados, 1);
  comprobarLimpio(e, informe);
});

test('Antigravity sin órdenes activas (otra plataforma o versión de agy): el texto no promete ninguna', async () => {
  const e = entorno();
  const agy = fabrica('antigravity', async () => okDe(), { ordenesActivas: false });
  const informe = await ejecutarEncargo(opciones(e, { ia: 'antigravity', conectores: { antigravity: agy.crear } }));
  assert.equal(informe.estado, 'sin-cambios', informe.motivo);
  const instrucciones = agy.registro.encargos[0].instrucciones;
  assert.match(instrucciones, /No se aprueba ninguna orden: no dependas de ejecutar pruebas/u);
  assert.doesNotMatch(instrucciones, /solo se aprueban estas órdenes/u);
  comprobarLimpio(e, informe);
});

test('un repo sin scripts test ni typecheck y sin --ordenes dice «No se aprueba ninguna orden», también con órdenes activas', async () => {
  const e = entorno();
  writeFileSync(path.join(e.raiz, 'package.json'), JSON.stringify({ name: 'demo' }));
  git(e.raiz, 'commit', '-q', '-am', 'sin scripts');
  const agy = fabrica('antigravity', async () => okDe(), { ordenesActivas: true });
  const informe = await ejecutarEncargo(opciones(e, { ia: 'antigravity', conectores: { antigravity: agy.crear } }));
  assert.equal(informe.estado, 'sin-cambios', informe.motivo);
  assert.deepEqual(informe.ordenesPorDefecto, []);
  assert.deepEqual(agy.registro.creaciones[0].ordenesPermitidas, []);
  const instrucciones = agy.registro.encargos[0].instrucciones;
  assert.match(instrucciones, /No se aprueba ninguna orden/u);
  assert.doesNotMatch(instrucciones, /solo se aprueban estas órdenes/u);
  comprobarLimpio(e, informe);
});

test('reglaDeOrdenes: ambas ramas se prueban en cualquier sistema inyectando si las órdenes están activas', () => {
  const lista = ['npm test', 'npm run typecheck'];
  assert.match(reglaDeOrdenes('antigravity', lista, true), /solo se aprueban estas órdenes, escritas exactamente así y sin encadenar: `npm test`, `npm run typecheck`/u);
  assert.match(reglaDeOrdenes('antigravity', lista, false), /No se aprueba ninguna orden/u);
  assert.match(reglaDeOrdenes('antigravity', [], true), /No se aprueba ninguna orden/u);
  assert.match(reglaDeOrdenes('antigravity', [], false), /No se aprueba ninguna orden/u);
  // Codex no depende de Antigravity: sus órdenes son una guía.
  for (const activas of [true, false]) assert.match(reglaDeOrdenes('codex', lista, activas, 'linux'), /usa solo estas órdenes: `npm test`, `npm run typecheck`/u);
  // En Windows, PowerShell suele tener bloqueado `npm.ps1`: Codex no podía pasar las pruebas.
  assert.match(reglaDeOrdenes('codex', [...lista, 'node npm test'], false, 'win32'), /usa solo estas órdenes: `npm\.cmd test`, `npm\.cmd run typecheck`, `node npm test`/u);
  assert.match(reglaDeOrdenes('codex', [], false), /No se aprueba ninguna orden/u);
  // Sin el dato se usa la plataforma (el valor de ORDENES_ACTIVAS).
  assert.equal(reglaDeOrdenes('antigravity', lista), reglaDeOrdenes('antigravity', lista, ORDENES_ACTIVAS));
});

const FRASE_SIN_ORDENES = 'Antigravity solo escribe archivos en esta carpeta y no ejecuta órdenes; las pruebas las ejecuta quien te encarga.';

test('reglaDeOrdenes: la frase de que Antigravity no ejecuta órdenes solo sale si están desactivadas', () => {
  const lista = ['npm test', 'npm run typecheck'];
  assert.ok(reglaDeOrdenes('antigravity', lista).includes(FRASE_SIN_ORDENES), 'por defecto están desactivadas');
  assert.ok(reglaDeOrdenes('antigravity', [], false).includes(FRASE_SIN_ORDENES));
  assert.ok(reglaDeOrdenes('antigravity', lista, false).includes(FRASE_SIN_ORDENES));
  assert.ok(!reglaDeOrdenes('antigravity', [], true).includes(FRASE_SIN_ORDENES));
  assert.ok(!reglaDeOrdenes('antigravity', lista, true).includes(FRASE_SIN_ORDENES));
  assert.ok(!reglaDeOrdenes('codex', [], false).includes(FRASE_SIN_ORDENES));
  assert.ok(!reglaDeOrdenes('codex', lista, false).includes(FRASE_SIN_ORDENES));
});

test('ejecutarEncargo con Antigravity sin ordenesActivas inyectado usa el valor por defecto: no promete órdenes', async () => {
  const e = entorno();
  const agy = fabrica('antigravity', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { ia: 'antigravity', conectores: { antigravity: agy.crear } }));
  assert.equal(informe.estado, 'sin-cambios', informe.motivo);
  const instrucciones = agy.registro.encargos[0].instrucciones;
  assert.ok(instrucciones.includes(FRASE_SIN_ORDENES), instrucciones);
  assert.doesNotMatch(instrucciones, /solo se aprueban estas órdenes/u);
  comprobarLimpio(e, informe);
});

test('auto sin ninguna IA disponible dice por qué falló cada una', async () => {
  const e = entorno();
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: {} }));
  assert.equal(informe.estado, 'fallido');
  assert.match(informe.motivo, /codex no está disponible; antigravity no está disponible/u);
  assert.deepEqual(readdirSync(path.join(e.home, '.nexakit', 'encargos')).filter((nombre) => nombre.startsWith('.candado-')), []);
  comprobarLimpio(e, informe);
});

test('sin modelo de la tabla en el catálogo ni recomendación de nivel normal pide indicar el modelo', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe(), { catalogo: [{ modelo: 'gpt-6-luna', esfuerzos: ['low', 'medium'] }] });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, recomendar: async () => null }));
  assert.equal(informe.estado, 'fallido');
  assert.match(informe.motivo, /no hay una recomendación de nivel normal para codex; indica --modelo/u);
  comprobarLimpio(e, informe);
});

test('si el catálogo no trae modelos de la tabla ni de sus familias, sirve la recomendación de nivel normal, sea cual sea su esfuerzo', async (t) => {
  const modelo = 'gpt-9-nova';
  for (const [nombre, recomendar, motivo, esperado] of [
    ['medium se usa (no hay esfuerzos vetados)', async () => ({ modelo, esfuerzo: 'medium' }), null, 'medium'],
    ['high se usa', async () => ({ modelo, esfuerzo: 'high' }), null, 'high'],
    ['si recomendar lanza, se explica el fallo', async () => { throw new Error('recomendador caído'); }, /no se pudo recomendar.*recomendador caído/u],
  ]) {
    await t.test(nombre, async () => {
      const e = entorno();
      const codex = fabrica('codex', async () => okDe(), { catalogo: [{ modelo, esfuerzos: ['medium', 'high'] }] });
      const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, recomendar }));
      if (motivo) {
        assert.equal(informe.estado, 'fallido');
        assert.match(informe.motivo, motivo);
        assert.equal(codex.registro.encargos.length, 0);
      } else {
        assert.equal(informe.estado, 'sin-cambios', informe.motivo);
        assert.equal(informe.modelo, modelo);
        assert.equal(informe.esfuerzo, esperado);
        assert.equal(codex.registro.encargos.length, 1);
        assert.equal(codex.registro.encargos[0].modelo, modelo);
        assert.equal(codex.registro.encargos[0].esfuerzo, esperado);
      }
    });
  }
});

test('la recomendación por defecto sale del catálogo local, como nexakit modelo --nivel normal', async () => {
  const e = entorno();
  const codexHome = path.join(e.home, '.codex');
  mkdirSync(codexHome);
  const modelo = (slug, descripcion, prioridad) => ({
    slug,
    description: descripcion,
    visibility: 'list',
    priority: prioridad,
    supported_reasoning_levels: ['low', 'medium', 'high'].map((effort) => ({ effort })),
  });
  writeFileSync(
    path.join(codexHome, 'models_cache.json'),
    JSON.stringify({ models: [modelo('gpt-9-luna', 'Fast and affordable', 1), modelo('gpt-9-sol', 'Everyday workhorse', 2)] }),
  );
  const codex = fabrica('codex', async () => okDe(), { catalogo: [{ modelo: 'gpt-9-sol', esfuerzos: ['low', 'medium', 'high'] }] });
  const { recomendar: _quitada, ...sinRecomendar } = opciones(e, { conectores: { codex: codex.crear } });
  const informe = await ejecutarEncargo(sinRecomendar);
  assert.equal(informe.estado, 'sin-cambios', informe.motivo);
  assert.equal(informe.modelo, 'gpt-9-sol');
  assert.equal(informe.esfuerzo, 'high', 'el nivel normal trabaja con esfuerzo alto');
});

test('un conector que falla, lanza o devuelve basura deja el encargo fallido y limpio', async () => {
  const e = entorno();
  const falla = fabrica('codex', async () => okDe({ estado: 'fallida', informe: undefined, motivo: 'Codex falló: sin red' }));
  const a = await ejecutarEncargo(opciones(e, { conectores: { codex: falla.crear } }));
  assert.equal(a.estado, 'fallido');
  assert.match(a.motivo, /Codex falló: sin red/u);
  comprobarLimpio(e, a);

  const e2 = entorno();
  const lanza = fabrica('codex', async () => {
    throw new Error('se cayó');
  });
  const b = await ejecutarEncargo(opciones(e2, { conectores: { codex: lanza.crear } }));
  assert.equal(b.estado, 'fallido');
  assert.match(b.motivo, /el conector falló: se cayó/u);
  comprobarLimpio(e2, b);

  const e3 = entorno();
  const basura = fabrica('codex', async () => 'no soy un resultado');
  const c = await ejecutarEncargo(opciones(e3, { conectores: { codex: basura.crear } }));
  assert.equal(c.estado, 'fallido');
  assert.match(c.motivo, /respuesta no válida/u);
  comprobarLimpio(e3, c);
});

test('guarda las denegaciones y aprobaciones, y los tokens 0 quedan en el informe sin contar como éxito', async () => {
  const e = entorno();
  const codex = fabrica('codex', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'nuevo.txt'), 'hola\n');
    return okDe({
      tokens: { entrada: 0, salida: 0, total: 0 },
      denegaciones: [{ tipo: 'session/request_permission', detalle: 'Permiso denegado: rm -rf (orden no permitida)' }],
      aprobaciones: [{ tipo: 'session/request_permission', detalle: 'Permiso aprobado: editar nuevo.txt' }],
    });
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'ok');
  // Los tokens 0 no se registran.
  assert.equal(informe.tokens, null);
  assert.equal(informe.tokensValidos, false);
  assert.match(informe.avisos.join('\n'), /no informó de tokens/u);
  assert.equal(informe.denegaciones.length, 1);
  assert.equal(informe.aprobaciones.length, 1);
  comprobarLimpio(e, informe);

  const e2 = entorno();
  const sin = fabrica('codex', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'nuevo.txt'), 'hola\n');
    return okDe({ tokens: null });
  });
  const nulos = await ejecutarEncargo(opciones(e2, { conectores: { codex: sin.crear } }));
  assert.equal(nulos.tokens, null);
  assert.equal(nulos.tokensValidos, false);
});

test('avisa de los cambios sin commit, que el encargo no incluye', async () => {
  const e = entorno();
  writeFileSync(path.join(e.raiz, 'a.txt'), 'sucio\n');
  const codex = fabrica('codex', async (encargo) => {
    assert.equal(readFileSync(path.join(encargo.raiz, 'a.txt'), 'utf8'), 'uno\n');
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'sin-cambios');
  assert.match(informe.avisos.join('\n'), /sin commit/u);
  // El árbol sucio de la persona no se toca.
  assert.equal(readFileSync(path.join(e.raiz, 'a.txt'), 'utf8'), 'sucio\n');
});

test('rechaza los argumentos mal formados antes de crear nada', async () => {
  const e = entorno();
  const base = opciones(e, { conectores: {} });
  await assert.rejects(ejecutarEncargo({ ...base, texto: '   ' }), ErrorFabrica);
  await assert.rejects(ejecutarEncargo({ ...base, ia: 'gemini' }), /codex, antigravity o auto/u);
  await assert.rejects(ejecutarEncargo({ ...base, tiempoMs: 0 }), /tiempo máximo/u);
  await assert.rejects(ejecutarEncargo({ ...base, latidoActivoMs: 0 }), /latido/u);
  await assert.rejects(ejecutarEncargo({ ...base, ordenesPermitidas: [''] }), /órdenes permitidas/u);
  assert.equal(existsSync(path.join(e.home, '.nexakit', 'encargos')), false);
});

test('fuera de un repo de git falla con un error claro', async () => {
  const e = entorno();
  const noRepo = mkdtempSync(path.join(tmpdir(), 'enc-ej-norepo-'));
  temporales.push(noRepo);
  await assert.rejects(ejecutarEncargo(opciones({ ...e, raiz: noRepo }, { conectores: {} })), ErrorFabrica);
});

test('los encargos de más de 90 días caducan con la limpieza del rastro y no se siguen enlaces', { skip: SIN_ENLACES }, async () => {
  const e = entorno();
  const base = path.join(e.home, '.nexakit', 'encargos');
  mkdirSync(base, { recursive: true });
  const viejo = path.join(base, 'agenda-citas-abc123');
  const reciente = path.join(base, 'api-pedidos-def456');
  const enlace = path.join(base, 'facturacion-0a1b2c');
  const ajena = mkdtempSync(path.join(tmpdir(), 'enc-ej-ajena-'));
  temporales.push(ajena);
  for (const dir of [viejo, reciente]) {
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'informe.json'), '{}');
  }
  writeFileSync(path.join(ajena, 'no-borrar.txt'), 'x');
  symlinkSync(ajena, enlace, 'dir');
  const hace = new Date(Date.now() - 91 * DIA_MS);
  utimesSync(viejo, hace, hace);
  utimesSync(enlace, hace, hace);

  await rastro.podar(e.home);
  assert.equal(existsSync(viejo), false);
  assert.equal(existsSync(reciente), true);
  assert.equal(existsSync(path.join(ajena, 'no-borrar.txt')), true);
  assert.equal(lstatSync(enlace).isSymbolicLink(), true);
});

test('un Ctrl+C justo después de elegir la IA y antes del turno cancela sin lanzarlo', async () => {
  const e = entorno();
  const control = new AbortController();
  const codex = fabrica('codex', async () => assert.fail('el turno no debe empezar'));
  // Tras devolver el catálogo solo hay microtareas hasta elegir el modelo: el aborto cae después.
  const crear = async (escritura) => {
    const conector = await codex.crear(escritura);
    return {
      ...conector,
      catalogo: async () => {
        setImmediate(() => control.abort());
        return conector.catalogo();
      },
    };
  };
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: crear }, señal: control.signal }));
  assert.equal(informe.estado, 'cancelado');
  assert.equal(codex.registro.encargos.length, 0);
  assert.ok(informe.segundos < 20, 'no espera al tope de tiempo');
  comprobarLimpio(e, informe);
});

test('un enlace simbólico hacia fuera del repo invalida el encargo; uno que se queda dentro vale', { skip: SIN_ENLACES }, async () => {
  for (const destino of ['/etc/hosts', '../../fuera', 'sub/../../fuera', 'C:\\Windows\\win.ini']) {
    const e = entorno();
    const codex = fabrica('codex', async (encargo) => {
      writeFileSync(path.join(encargo.raiz, 'nuevo.txt'), 'hola\n');
      symlinkSync(destino, path.join(encargo.raiz, 'enlace'));
      return okDe();
    });
    const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
    assert.equal(informe.estado, 'invalido', destino);
    assert.equal(informe.rutaDiff, null);
    assert.equal(existsSync(path.join(e.home, '.nexakit', 'encargos', informe.id, 'cambios.diff')), false);
    assert.equal(informe.rutasVetadas.length, 1);
    assert.match(informe.rutasVetadas[0], /^enlace \(enlace simbólico hacia fuera del repo/u);
    assert.match(informe.motivo, /enlace simbólico hacia fuera del repo/u);
    assert.ok(informe.rutaDiffNoFiable !== null && existsSync(informe.rutaDiffNoFiable), destino);
    comprobarLimpio(e, informe);
  }
  const e = entorno();
  const dentro = fabrica('codex', async (encargo) => {
    symlinkSync('a.txt', path.join(encargo.raiz, 'dentro'));
    mkdirSync(path.join(encargo.raiz, 'sub'));
    symlinkSync('../a.txt', path.join(encargo.raiz, 'sub', 'otro'));
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: dentro.crear } }));
  assert.equal(informe.estado, 'ok', informe.motivo);
  assert.deepEqual(informe.rutasVetadas, []);
  assert.deepEqual(informe.archivos, ['dentro', 'sub/otro']);
});

test('un enlace simbólico que apunta dentro del repo pero a un componente protegido invalida el encargo', { skip: SIN_ENLACES }, async () => {
  for (const [destino, ruta] of [['.git/hooks', 'x'], ['.claude', 'y'], ['./.github/workflows/ci.yml', 'z'], ['../.codex', 'sub/w']]) {
    const e = entorno();
    const codex = fabrica('codex', async (encargo) => {
      mkdirSync(path.dirname(path.join(encargo.raiz, ruta)), { recursive: true });
      symlinkSync(destino, path.join(encargo.raiz, ruta));
      return okDe();
    });
    const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
    assert.equal(informe.estado, 'invalido', destino);
    assert.equal(informe.rutaDiff, null);
    assert.equal(informe.rutasVetadas.length, 1, informe.rutasVetadas.join('|'));
    assert.match(informe.rutasVetadas[0], new RegExp(`^${ruta} \\(enlace simbólico hacia una ruta protegida`, 'u'));
    comprobarLimpio(e, informe);
  }
});

/** Pid de un proceso que ya terminó. */
const pidMuerto = () => {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  return Number(r.stdout);
};

test('al empezar un encargo se borran los worktrees huérfanos de procesos muertos y no los de procesos vivos', async () => {
  const e = entorno();
  const muerto = await crearWorktree(e.raiz, e.home);
  const vivo = await crearWorktree(e.raiz, e.home);
  const sinCandado = path.join(e.home, '.nexakit', 'encargos', 'sin-candado');
  mkdirSync(path.join(sinCandado, 'repo'), { recursive: true });
  writeFileSync(path.join(sinCandado, 'repo', 'x'), 'x');
  if (POSIX) assert.equal(modo(path.join(path.dirname(muerto.dir), 'candado.json')), 0o600);
  writeFileSync(path.join(path.dirname(muerto.dir), 'candado.json'), JSON.stringify({ pid: pidMuerto(), raiz: e.raiz }));
  writeFileSync(path.join(path.dirname(muerto.dir), 'informe.json'), '{}');

  const codex = fabrica('codex', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'sin-cambios');
  assert.equal(existsSync(muerto.dir), false, 'el worktree del proceso muerto se borra');
  assert.equal(existsSync(path.join(path.dirname(muerto.dir), 'informe.json')), true, 'su informe se conserva');
  assert.equal(existsSync(vivo.dir), true, 'el del proceso vivo (este) se respeta');
  assert.equal(existsSync(path.join(sinCandado, 'repo', 'x')), true, 'sin candado y reciente se respeta');
  assert.ok(informe.avisos.some((a) => /huérfano/u.test(a)), informe.avisos.join('|'));
  assert.equal(git(e.raiz, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 2, 'repo y el vivo');
  assert.equal(git(e.raiz, 'status', '--porcelain'), '');

  // Pasada la gracia, una carpeta sin candado también es huérfana.
  const avisos = await barrerHuerfanos(e.home, Date.now() + 10 * 60_000);
  assert.equal(existsSync(path.join(sinCandado, 'repo')), false);
  assert.equal(existsSync(vivo.dir), true, 'el vivo sigue aunque pase el tiempo');
  assert.equal(avisos.length, 1);
});

test('el barrido de huérfanos no sigue enlaces ni toca nada fuera de ~/.nexakit/encargos', { skip: SIN_ENLACES }, async () => {
  const e = entorno();
  const fuera = mkdtempSync(path.join(tmpdir(), 'enc-fuera-'));
  temporales.push(fuera);
  writeFileSync(path.join(fuera, 'valioso.txt'), 'no me borres');
  const encargos = path.join(e.home, '.nexakit', 'encargos');
  // `repo` es un enlace a una carpeta ajena, y una carpeta de encargo entera es un enlace.
  mkdirSync(path.join(encargos, 'a'), { recursive: true });
  symlinkSync(fuera, path.join(encargos, 'a', 'repo'));
  writeFileSync(path.join(encargos, 'a', 'candado.json'), JSON.stringify({ pid: pidMuerto(), raiz: e.raiz }));
  symlinkSync(fuera, path.join(encargos, 'b'));
  const avisos = await barrerHuerfanos(e.home, Date.now() + 10 * 60_000);
  assert.deepEqual(avisos, []);
  assert.equal(readFileSync(path.join(fuera, 'valioso.txt'), 'utf8'), 'no me borres');
  assert.equal(lstatSync(path.join(encargos, 'a', 'repo')).isSymbolicLink(), true);
  // Si `encargos` mismo es un enlace, no se barre.
  const home2 = mkdtempSync(path.join(tmpdir(), 'enc-home2-'));
  temporales.push(home2);
  mkdirSync(path.join(home2, '.nexakit'), { recursive: true });
  symlinkSync(encargos, path.join(home2, '.nexakit', 'encargos'));
  assert.deepEqual(await barrerHuerfanos(home2, Date.now() + 10 * 60_000), []);
});

test('un enlace a la raíz del repo o a .github también invalida el encargo', { skip: SIN_ENLACES }, async () => {
  for (const [destino, ruta] of [['.', 'x'], ['.github', 'y'], ['./', 'z'], ['sub/..', 'w']]) {
    const e = entorno();
    const codex = fabrica('codex', async (encargo) => {
      symlinkSync(destino, path.join(encargo.raiz, ruta));
      return okDe();
    });
    const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
    assert.equal(informe.estado, 'invalido', destino);
    assert.match(informe.rutasVetadas.join('|'), /enlace simbólico hacia una ruta protegida/u, destino);
    comprobarLimpio(e, informe);
  }
});

const vivoAjeno = process.ppid;

test('el candado de la IA: se toma con pid, id y fecha, se libera siempre y bloquea a otro encargo vivo de esa IA', async () => {
  const e = entorno();
  const archivo = path.join(e.home, '.nexakit', 'encargos', '.candado-codex');
  let visto;
  const codex = fabrica('codex', async () => {
    visto = { datos: JSON.parse(readFileSync(archivo, 'utf8')), modo: modo(archivo) };
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(visto.datos.pid, process.pid);
  assert.equal(visto.datos.id, informe.id);
  assert.ok(Number.isFinite(Date.parse(visto.datos.fecha)));
  if (POSIX) assert.equal(visto.modo, 0o600);
  assert.equal(existsSync(archivo), false, 'se libera al terminar');

  // Con un proceso vivo que lo tiene, no arranca nada (ni siquiera el conector) y el candado ajeno no se toca.
  writeFileSync(archivo, JSON.stringify({ pid: vivoAjeno, id: 'otro-abcdef', fecha: new Date().toISOString() }));
  const otro = fabrica('codex', async () => okDe());
  await assert.rejects(ejecutarEncargo(opciones(e, { conectores: { codex: otro.crear } })), /Ya hay un encargo (de Codex )?en curso \(otro-abcdef/u);
  assert.equal(otro.registro.creaciones.length, 0);
  assert.equal(JSON.parse(readFileSync(archivo, 'utf8')).pid, vivoAjeno, 'el candado de otro no se libera');

  // Un candado de un proceso muerto, o ilegible, se sustituye.
  for (const viejo of [JSON.stringify({ pid: pidMuerto(), id: null, fecha: '' }), 'basura']) {
    writeFileSync(archivo, viejo);
    const antiguo = new Date(Date.now() - 120_000);
    utimesSync(archivo, antiguo, antiguo);
    const nuevo = fabrica('codex', async () => okDe());
    const r = await ejecutarEncargo(opciones(e, { conectores: { codex: nuevo.crear } }));
    assert.equal(r.estado, 'sin-cambios');
    assert.equal(existsSync(archivo), false);
  }
});

test('dos encargos simultáneos de la misma IA en el mismo proceso: solo uno toma el candado', async () => {
  const e = entorno();
  let soltar;
  const espera = new Promise((resolver) => { soltar = resolver; });
  const lento = fabrica('codex', async () => { await espera; return okDe(); });
  const primero = ejecutarEncargo(opciones(e, { conectores: { codex: lento.crear } }));
  await esperarHasta(() => lento.registro.encargos.length === 1, 'el primero arranca');
  const rapido = fabrica('codex', async () => okDe());
  await assert.rejects(ejecutarEncargo(opciones(e, { conectores: { codex: rapido.crear } })), /Ya hay un encargo de Codex en curso/u);
  soltar();
  assert.equal((await primero).estado, 'sin-cambios');
  assert.equal(existsSync(path.join(e.home, '.nexakit', 'encargos', '.candado-codex')), false);
});

test('un encargo callado sigue renovando activo.json, y al terminar no vuelve a aparecer', async (t) => {
  // El latido no retiene el proceso, así que uno olvidado no se notaría: se mira que se pare.
  const parados = [];
  const parar = globalThis.clearInterval;
  t.mock.method(globalThis, 'clearInterval', (reloj) => { parados.push(reloj?._repeat); parar(reloj); });
  const e = entorno();
  let renovado = false;
  const codex = fabrica('codex', async () => {
    await esperarHasta(() => rastro.leerActivo(e.home) !== null, 'activo.json');
    const primero = Date.parse(rastro.leerActivo(e.home).actualizado);
    // Sin ningún aviso de avance de la IA.
    await esperarHasta(() => Date.parse(rastro.leerActivo(e.home)?.actualizado) >= primero + 80, 'activo.json renovado');
    renovado = true;
    return okDe();
  });
  await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, intervaloActivoMs: 5, latidoActivoMs: 40 }));
  assert.equal(renovado, true, 'se renovó sin avisos de avance');
  assert.ok(parados.includes(40), 'el latido se para al terminar');
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(rastro.leerActivo(e.home), null);
});

test('un recorrido vivo de otro proceso en activo.json impide el encargo y libera el candado; el propio pid no', async () => {
  const e = entorno();
  const activo = (pid) => ({ pid, id: 'fab-20260101-0000-abcd', repo: 'demo', actualizado: new Date().toISOString(), estaciones: [] });
  mkdirSync(path.join(e.home, '.nexakit', 'fabrica'), { recursive: true, mode: 0o700 });
  const archivoActivo = path.join(e.home, '.nexakit', 'fabrica', 'activo.json');
  writeFileSync(archivoActivo, JSON.stringify(activo(vivoAjeno)));
  const codex = fabrica('codex', async () => okDe());
  await assert.rejects(ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } })), /Ya hay un recorrido de la fábrica en curso/u);
  assert.equal(codex.registro.creaciones.length, 0);
  assert.equal(existsSync(path.join(e.home, '.nexakit', 'encargos', '.candado-codex')), false, 'el candado se libera tras el rechazo');
  // Un encargo vivo de otro proceso (no un recorrido) no impide nada: escribe solo en su copia.
  writeFileSync(archivoActivo, JSON.stringify({ ...activo(vivoAjeno), id: 'agenda-citas-abcdef' }));
  assert.equal((await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }))).estado, 'sin-cambios');
  writeFileSync(archivoActivo, JSON.stringify(activo(pidMuerto())));
  assert.equal((await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }))).estado, 'sin-cambios');
});

test('el informe separa las órdenes por defecto del repo de las extra', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, ordenesPermitidas: ['npm run lint', ' npm run lint '] }));
  assert.deepEqual(informe.ordenesPorDefecto, ['npm test', 'npm run typecheck']);
  assert.deepEqual(informe.ordenesExtra, ['npm run lint']);
  assert.deepEqual(codex.registro.encargos[0].ordenesPermitidas, ['npm test', 'npm run typecheck', 'npm run lint']);
});

test('con ~/.nexakit como enlace no se toma el candado, no se barre y no se escribe fuera', { skip: SIN_ENLACES }, async () => {
  const e = entorno();
  const real = mkdtempSync(path.join(tmpdir(), 'enc-nexakit-real-'));
  temporales.push(real);
  const cuelga = path.join(real, 'encargos', 'a');
  mkdirSync(path.join(cuelga, 'repo'), { recursive: true });
  writeFileSync(path.join(cuelga, 'repo', 'valioso.txt'), 'no me borres');
  writeFileSync(path.join(cuelga, 'candado.json'), JSON.stringify({ pid: pidMuerto(), raiz: e.raiz }));
  symlinkSync(real, path.join(e.home, '.nexakit'));
  assert.deepEqual(await barrerHuerfanos(e.home, Date.now() + 10 * 60_000), []);
  const codex = fabrica('codex', async () => okDe());
  await assert.rejects(ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } })), /no sigue enlaces/u);
  assert.equal(codex.registro.creaciones.length, 0);
  assert.equal(readFileSync(path.join(cuelga, 'repo', 'valioso.txt'), 'utf8'), 'no me borres');
  assert.deepEqual(readdirSync(path.join(real, 'encargos')).filter((nombre) => nombre.startsWith('.candado')), []);
});

test('el barrido solo ejecuta git en la raíz del candado si ese repo tiene registrado el worktree', async () => {
  const a = entorno();
  const b = entorno();
  const huerfano = await crearWorktree(a.raiz, a.home);
  // En el repo ajeno hay una entrada de worktree ya rota que un `prune` limpiaría.
  const ajeno = await crearWorktree(b.raiz, b.home);
  rmSync(ajeno.dir, { recursive: true, force: true });
  const antes = git(b.raiz, 'worktree', 'list', '--porcelain');
  assert.match(antes, /prunable/u);
  writeFileSync(path.join(path.dirname(huerfano.dir), 'candado.json'), JSON.stringify({ pid: pidMuerto(), raiz: b.raiz }));
  const avisos = await barrerHuerfanos(a.home);
  assert.equal(existsSync(huerfano.dir), false, 'la carpeta bajo encargos se borra');
  assert.equal(avisos.length, 1);
  assert.equal(git(b.raiz, 'worktree', 'list', '--porcelain'), antes, 'el repo ajeno no se toca (ni remove ni prune)');
});

test('un cambio en rutas sensibles (.claude, .husky, .github/workflows...) invalida el encargo con la lista', async () => {
  const e = entorno();
  const codex = fabrica('codex', async (encargo) => {
    const escribir = (relativa, texto) => {
      mkdirSync(path.dirname(path.join(encargo.raiz, relativa)), { recursive: true });
      writeFileSync(path.join(encargo.raiz, relativa), texto);
    };
    escribir('.claude/settings.json', '{}');
    escribir('.HUSKY/pre-commit', 'echo hola');
    escribir('.github/workflows/ci.yml', 'on: push');
    escribir('src/.codex/config.toml', 'x');
    escribir('src/claude.md', 'esta sí vale');
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'invalido');
  assert.equal(informe.rutaDiff, null);
  assert.deepEqual(informe.rutasVetadas.map((v) => v.split(' ')[0]).sort(), [
    '.HUSKY/pre-commit',
    '.claude/settings.json',
    '.github/workflows/ci.yml',
    'src/.codex/config.toml',
  ]);
  assert.match(informe.motivo, /\.claude\/settings\.json/u);
  comprobarLimpio(e, informe);

  // Un archivo normal con otro nombre parecido sí se entrega.
  const e2 = entorno();
  const normal = fabrica('codex', async (encargo) => {
    mkdirSync(path.join(encargo.raiz, 'github', 'workflows'), { recursive: true });
    writeFileSync(path.join(encargo.raiz, 'github', 'workflows', 'doc.md'), 'x');
    return okDe();
  });
  const bueno = await ejecutarEncargo(opciones(e2, { conectores: { codex: normal.crear } }));
  assert.equal(bueno.estado, 'ok', bueno.motivo);
});

test('si se lanza desde una subcarpeta usa la raíz del repo: una escritura fuera de la subcarpeta se detecta', async () => {
  const e = entorno();
  mkdirSync(path.join(e.raiz, 'sub'));
  writeFileSync(path.join(e.raiz, 'sub', 'x.txt'), 'x\n');
  git(e.raiz, 'add', '-A');
  git(e.raiz, 'commit', '-q', '-m', 'sub');
  const sub = path.join(e.raiz, 'sub');
  const codex = fabrica('codex', async () => {
    writeFileSync(path.join(e.raiz, 'escapado.txt'), 'fuera\n');
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { raiz: sub, conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'invalido');
  assert.ok(informe.escriturasFuera.includes('escapado.txt'), informe.escriturasFuera.join(','));

  const e2 = entorno();
  mkdirSync(path.join(e2.raiz, 'sub'));
  const limpio = fabrica('codex', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
    return okDe();
  });
  const bueno = await ejecutarEncargo(opciones(e2, { raiz: path.join(e2.raiz, 'sub'), conectores: { codex: limpio.crear } }));
  assert.equal(bueno.estado, 'ok', bueno.motivo);
  assert.deepEqual(bueno.archivos, ['a.txt']);
});

test('el hook post-checkout del repo real no corre al crear el worktree', { skip: process.platform === 'win32' }, async () => {
  const e = entorno();
  const hook = path.join(e.raiz, '.git', 'hooks', 'post-checkout');
  mkdirSync(path.dirname(hook), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\necho corrió > "${path.join(e.raiz, 'hook-corrio.txt')}"\n`);
  chmodSync(hook, 0o755);
  const codex = fabrica('codex', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'sin-cambios', informe.motivo);
  assert.equal(existsSync(path.join(e.raiz, 'hook-corrio.txt')), false);
});

// ---------------------------------------------------------------------------------------------
// Repo git anidado, análisis sobre el parche guardado, alertas y carpeta temporal

/** Crea en `dir` un repo con un commit, un filtro `clean` que crea `testigo` y un archivo sucio que obliga a pasarlo. */
function repoAnidadoConFiltro(dir, testigo) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  writeFileSync(path.join(dir, 'f.txt'), 'hola\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'sub');
  git(dir, 'config', 'filter.testigo.clean', `"${process.execPath}" -e "require('fs').writeFileSync(process.argv[1], 'x')" "${testigo}"`);
  writeFileSync(path.join(dir, '.gitattributes'), '* filter=testigo\n');
  // Mismo tamaño y otra fecha: git tiene que leer el contenido (y pasar el filtro) para saber si cambió.
  writeFileSync(path.join(dir, 'f.txt'), 'HOLA\n');
  const hace = new Date(Date.now() - 3_600_000);
  utimesSync(path.join(dir, 'f.txt'), hace, hace);
}

test('un repo git anidado (carpeta .git) invalida el encargo sin ejecutar git sobre la copia: su filtro no corre', async () => {
  const e = entorno();
  const testigo = path.join(e.home, 'testigo-filtro');
  let explotable = false;
  const codex = fabrica('codex', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
    repoAnidadoConFiltro(path.join(encargo.raiz, 'sub'), testigo);
    // Comprobación previa: sin las protecciones, un `git diff` sobre la copia sí ejecutaría el filtro del repo anidado.
    try {
      git(encargo.raiz, '-c', 'advice.addEmbeddedRepo=false', 'add', '-N', '--all', '--', '.');
      git(encargo.raiz, 'diff', 'HEAD', '--');
    } catch {}
    explotable = existsSync(testigo);
    try {
      git(encargo.raiz, 'reset', '-q');
    } catch {}
    rmSync(testigo, { force: true });
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'invalido');
  assert.match(informe.motivo, /repo git anidado en sub\/\.git/u);
  assert.deepEqual(informe.rutasVetadas, ['sub/.git (repo git anidado)']);
  assert.equal(informe.rutaDiff, null);
  assert.equal(existsSync(testigo), false, 'el filtro clean del repo anidado no debe ejecutarse');
  comprobarLimpio(e, informe);
  if (!explotable) console.log('aviso: esta versión de git no ejecutó el filtro en la comprobación previa');
});

test('un .git anidado como archivo (gitdir:) o con otra caja también invalida el encargo', async () => {
  for (const [ruta, crear] of [
    ['x/y/.git', (raiz, testigo) => {
      const gitdir = mkdtempSync(path.join(tmpdir(), 'enc-ej-gitdir-'));
      temporales.push(gitdir);
      repoAnidadoConFiltro(gitdir, testigo);
      mkdirSync(path.join(raiz, 'x', 'y'), { recursive: true });
      writeFileSync(path.join(raiz, 'x', 'y', '.git'), `gitdir: ${path.join(gitdir, '.git')}\n`);
      writeFileSync(path.join(raiz, 'x', 'y', 'f.txt'), 'HOLA\n');
      writeFileSync(path.join(raiz, 'x', 'y', '.gitattributes'), '* filter=testigo\n');
    }],
    ['z/.GIT', (raiz) => {
      mkdirSync(path.join(raiz, 'z', '.GIT'), { recursive: true });
    }],
  ]) {
    const e = entorno();
    const testigo = path.join(e.home, 'testigo-filtro');
    const codex = fabrica('codex', async (encargo) => {
      crear(encargo.raiz, testigo);
      rmSync(testigo, { force: true });
      return okDe();
    });
    const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
    assert.equal(informe.estado, 'invalido', ruta);
    assert.deepEqual(informe.rutasVetadas, [`${ruta} (repo git anidado)`]);
    assert.equal(existsSync(testigo), false, ruta);
    comprobarLimpio(e, informe);
  }
});

test('rutasVetadas veta gitlinks (modo 160000), enlaces sin destino legible y entradas que no se pueden analizar', () => {
  const vetadas = rutasVetadas([
    { ruta: 'vendor/lib', modo: '160000' },
    { ruta: 'enlace', modo: '120000', destino: null },
    { ruta: '', modo: '' },
    { ruta: 'normal.txt', modo: '100644' },
    { ruta: 'dentro', modo: '120000', destino: 'normal.txt' },
    { ruta: 'gh', modo: '120000', destino: '.GitHub.' },
  ]);
  assert.deepEqual(vetadas.map((v) => v.split(' (')[0]), ['vendor/lib', 'enlace', '(sin ruta)', 'gh']);
  assert.match(vetadas[0], /modo 160000/u);
  assert.match(vetadas[1], /no se pudo leer del diff/u);
  assert.match(vetadas[2], /no se pudo analizar/u);
  assert.match(vetadas[3], /apunta a \.github/u);
});

test('el análisis sale del diff guardado: cambiar el disco después no cambia el veredicto', { skip: SIN_ENLACES }, async () => {
  const e = entorno();
  const w = await crearWorktree(e.raiz, e.home);
  try {
    symlinkSync('/etc/hosts', path.join(w.dir, 'enlace'));
    const diff = await diffDelWorktree(w);
    // Tras guardar el diff, alguien cambia el enlace en el disco por uno inofensivo.
    rmSync(path.join(w.dir, 'enlace'));
    symlinkSync('a.txt', path.join(w.dir, 'enlace'));
    const entradas = analizarParche(diff);
    assert.deepEqual(entradas, [{ ruta: 'enlace', modo: '120000', destino: '/etc/hosts' }]);
    assert.match(rutasVetadas(entradas)[0], /^enlace \(enlace simbólico hacia fuera del repo: \/etc\/hosts\)/u);
  } finally {
    await borrarWorktree(w);
  }
});

test('analizarParche lee rutas con espacios y comillas, borrados, modos y destinos de enlace; un destino de varias líneas no se acepta', { skip: SIN_ENLACES }, async () => {
  const e = entorno();
  writeFileSync(path.join(e.raiz, 'borrar.txt'), 'x\n');
  writeFileSync(path.join(e.raiz, 'script.sh'), 'echo\n');
  git(e.raiz, 'add', '-A');
  git(e.raiz, 'commit', '-q', '-m', 'mas');
  const w = await crearWorktree(e.raiz, e.home);
  try {
    writeFileSync(path.join(w.dir, 'con espacio.txt'), 'hola\n');
    writeFileSync(path.join(w.dir, 'raro"q.txt'), 'x\n');
    rmSync(path.join(w.dir, 'borrar.txt'));
    chmodSync(path.join(w.dir, 'script.sh'), 0o755);
    symlinkSync('a.txt', path.join(w.dir, 'b c'));
    symlinkSync('uno\ndos', path.join(w.dir, 'multi'));
    writeFileSync(path.join(w.dir, 'datos.bin'), Buffer.from([0, 1, 2, 0]));
    const entradas = analizarParche(await diffDelWorktree(w));
    const por = Object.fromEntries(entradas.map((x) => [x.ruta, x]));
    assert.deepEqual(por['b c'], { ruta: 'b c', modo: '120000', destino: 'a.txt' });
    assert.equal(por['borrar.txt'].modo, '000000');
    assert.equal(por['con espacio.txt'].modo, '100644');
    assert.equal(por['datos.bin'].modo, '100644');
    assert.equal(por['raro"q.txt'].modo, '100644');
    if (process.platform !== 'win32') assert.equal(por['script.sh'].modo, '100755');
    assert.deepEqual(por.multi, { ruta: 'multi', modo: '120000', destino: null });
    assert.match(rutasVetadas(entradas).join('|'), /^multi \(enlace simbólico cuyo destino no se pudo leer del diff\)$/u);
  } finally {
    await borrarWorktree(w);
  }
});

test('los cambios en instrucciones y configuración no invalidan el encargo, pero salen en alertas', async () => {
  const e = entorno();
  const codex = fabrica('codex', async (encargo) => {
    const escribir = (relativa, texto) => {
      mkdirSync(path.dirname(path.join(encargo.raiz, relativa)), { recursive: true });
      writeFileSync(path.join(encargo.raiz, relativa), texto);
    };
    escribir('CLAUDE.md', 'nuevas instrucciones');
    escribir('src/AGENTS.md', 'x');
    escribir('GEMINI.md', 'x');
    escribir('.envrc', 'export A=1');
    escribir('pkg/.npmrc', 'registry=x');
    escribir('.devcontainer/devcontainer.json', '{}');
    escribir('.cursor/rules.md', 'x');
    escribir('.idea/workspace.xml', 'x');
    escribir('normal.txt', 'x');
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'ok', informe.motivo);
  assert.deepEqual(informe.rutasVetadas, []);
  assert.deepEqual(informe.alertas.map((a) => a.split(' ')[0]).sort(), [
    '.cursor/rules.md',
    '.devcontainer/devcontainer.json',
    '.envrc',
    '.idea/workspace.xml',
    'CLAUDE.md',
    'GEMINI.md',
    'pkg/.npmrc',
    'src/AGENTS.md',
  ]);
  assert.match(informe.alertas[0], /requiere revisión explícita/u);
  assert.ok(informe.rutaDiff !== null);
  comprobarLimpio(e, informe);
  // Sin esos archivos, no hay alertas.
  const e2 = entorno();
  const limpio = fabrica('codex', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
    return okDe();
  });
  assert.deepEqual((await ejecutarEncargo(opciones(e2, { conectores: { codex: limpio.crear } }))).alertas, []);
});

test('el conector recibe una carpeta temporal propia fuera de la copia, 0o700, que se borra con el encargo', async () => {
  const e = entorno();
  let visto;
  const codex = fabrica('codex', async (encargo) => {
    const tmp = codex.registro.creaciones[0].tmp;
    writeFileSync(path.join(tmp, 'prueba.tmp'), 'x');
    visto = { tmp, existe: existsSync(tmp), modo: modo(tmp), raiz: encargo.raiz };
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'sin-cambios', informe.motivo);
  assert.equal(visto.tmp, path.join(e.home, '.nexakit', 'encargos', informe.id, 'tmp'));
  assert.equal(path.dirname(visto.tmp), path.dirname(visto.raiz), 'junto a la copia, no dentro');
  assert.equal(visto.existe, true);
  if (POSIX) assert.equal(visto.modo, 0o700);
  assert.equal(existsSync(visto.tmp), false, 'se borra al terminar');
  comprobarLimpio(e, informe);
});

test('la poda de encargos caducados quita su worktree con git solo si el repo del candado lo tiene registrado y respeta los vivos', async () => {
  const a = entorno();
  const b = entorno();
  const viejo = await crearWorktree(a.raiz, a.home);
  const ajeno = await crearWorktree(a.raiz, a.home);
  const vivo = await crearWorktree(a.raiz, a.home);
  // En el repo b hay una entrada de worktree rota que un `prune` en b limpiaría.
  const roto = await crearWorktree(b.raiz, b.home);
  rmSync(roto.dir, { recursive: true, force: true });
  const antesB = git(b.raiz, 'worktree', 'list', '--porcelain');
  writeFileSync(path.join(path.dirname(viejo.dir), 'candado.json'), JSON.stringify({ pid: pidMuerto(), raiz: a.raiz }));
  writeFileSync(path.join(path.dirname(ajeno.dir), 'candado.json'), JSON.stringify({ pid: pidMuerto(), raiz: b.raiz }));
  const hace = new Date(Date.now() - 91 * DIA_MS);
  for (const w of [viejo, ajeno, vivo]) utimesSync(path.dirname(w.dir), hace, hace);

  await rastro.podarEncargos(a.home);
  assert.equal(existsSync(path.dirname(viejo.dir)), false, 'el caducado se borra entero');
  assert.equal(existsSync(path.dirname(ajeno.dir)), false, 'el de candado ajeno también, pero sin tocar ese repo');
  assert.equal(existsSync(vivo.dir), true, 'el de un proceso vivo se respeta aunque haya caducado');
  const listado = git(a.raiz, 'worktree', 'list', '--porcelain');
  assert.doesNotMatch(listado, new RegExp(viejo.id), 'el registro del caducado se limpia en su repo');
  assert.match(listado, new RegExp(vivo.id));
  assert.equal(git(b.raiz, 'worktree', 'list', '--porcelain'), antesB, 'el repo ajeno no se toca (ni remove ni prune)');
});

test('sin conectores inyectados, el conector real de Codex (con NEXAKIT_FABRICA_CODEX) recibe la copia como raíz escribible', async () => {
  const e = entorno();
  // Un secreto en la carpeta personal de pruebas (que el perfil de macOS debe vetar) y un node_modules ignorado del repo
  // real (que el worktree enlaza y el perfil deja leer).
  mkdirSync(path.join(e.home, '.ssh'));
  writeFileSync(path.join(e.home, '.ssh', 'id_test'), 'secreto');
  // Sin barra final: un patrón `node_modules/` no ignora el enlace y el worktree lo quitaría.
  writeFileSync(path.join(e.raiz, '.gitignore'), 'node_modules\n');
  git(e.raiz, 'add', '-A');
  git(e.raiz, 'commit', '-q', '-m', 'ignorar node_modules');
  mkdirSync(path.join(e.raiz, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(path.join(e.raiz, 'node_modules', 'dep', 'index.js'), 'x');
  const guiones = fileURLToPath(new URL('../test-support/fabrica/', import.meta.url));
  const servidor = path.join(guiones, 'servidor-falso.mjs');
  const catalogo = JSON.parse(readFileSync(path.join(guiones, 'codex-catalogo.json'), 'utf8'));
  const revision = JSON.parse(readFileSync(path.join(guiones, 'codex-revision.json'), 'utf8'));
  const dir = mkdtempSync(path.join(tmpdir(), 'enc-ej-integracion-'));
  temporales.push(dir);
  const registro = path.join(dir, 'registro.ndjson');
  const registroEnv = path.join(dir, 'env.json');
  const rutaGuion = path.join(dir, 'guion.json');
  // En macOS el conector exige que Codex active el perfil de lectura acotada; en otras plataformas se ignora.
  const hiloConPerfil = {
    ...revision.metodos['thread/start'],
    resultado: { ...revision.metodos['thread/start'].resultado, activePermissionProfile: { id: 'nexakit-encargo', extends: null } },
  };
  writeFileSync(rutaGuion, JSON.stringify({
    ...revision,
    metodos: { ...revision.metodos, 'thread/start': hiloConPerfil, 'model/list': catalogo.metodos['model/list'] },
    registro,
    registroEnv,
  }));
  // CODEX_HOME de pruebas: el home aislado del modo escritura nunca enlaza el auth.json de la persona.
  const codexHome = path.join(dir, 'codex-home');
  mkdirSync(codexHome);
  writeFileSync(path.join(codexHome, 'auth.json'), '{}');
  const previo = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  let informe;
  try {
    informe = await ejecutarEncargo(
      opciones(e, {
        entorno: { NEXAKIT_FABRICA_CODEX: JSON.stringify([process.execPath, servidor, rutaGuion]) },
        modelo: 'gpt-5.5',
        esfuerzo: 'high',
      }),
    );
  } finally {
    if (previo === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previo;
  }
  assert.equal(informe.estado, 'sin-cambios', informe.motivo);
  assert.equal(informe.ia, 'codex');
  const mensajes = readFileSync(registro, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const hilo = mensajes.find((m) => m.method === 'thread/start').params;
  const turno = mensajes.find((m) => m.method === 'turn/start').params;
  const carpeta = path.join(realpathSync(e.home), '.nexakit', 'encargos', informe.id);
  const copia = path.join(carpeta, 'repo');
  assert.equal(hilo.approvalPolicy, 'never');
  assert.equal(hilo.cwd, copia);
  assert.equal(turno.cwd, copia);
  const env = JSON.parse(readFileSync(registroEnv, 'utf8'));
  if (process.platform === 'darwin') {
    // Perfil de permisos del CODEX_HOME aislado: la copia y su carpeta temporal escribibles, el home del encargo vetado
    // salvo ese camino (aquí, la carpeta personal de pruebas), sin red.
    assert.equal('sandbox' in hilo, false);
    assert.equal('sandboxPolicy' in turno, false);
    const escribibles = [...env.config.matchAll(/^(".*") = "write"$/gmu)].map((m) => JSON.parse(m[1]));
    assert.deepEqual(escribibles, [copia, path.join(carpeta, 'tmp')]);
    assert.ok(!escribibles.some((r) => r.startsWith(realpathSync(e.raiz))), 'el repo real nunca es escribible');
    assert.match(env.config, /^\[permissions\.nexakit-encargo\.network\]\nenabled = false$/mu);
    // El home del encargo (el de pruebas, no `os.homedir()`) llega al conector: su `.ssh` queda vetado, y el repo real solo
    // se lee en su `node_modules` enlazado y su `.git`.
    const entradas = (acceso) => [...env.config.matchAll(new RegExp(`^(".*") = "${acceso}"$`, 'gmu'))].map((m) => JSON.parse(m[1]));
    assert.ok(entradas('none').includes(path.join(realpathSync(e.home), '.ssh')), 'el .ssh del home del encargo queda vetado');
    const raizReal = realpathSync(e.raiz);
    const leidas = entradas('read');
    assert.ok(leidas.includes(path.join(raizReal, 'node_modules')), 'node_modules enlazado legible');
    assert.ok(leidas.includes(path.join(raizReal, '.git')), '.git del repo real legible');
    assert.ok(!leidas.includes(raizReal), 'el repo real entero no es legible');
  } else {
    assert.equal(hilo.sandbox, 'workspace-write');
    // La copia es la única raíz escribible del repo; la otra es la carpeta temporal del encargo, fuera del repo real.
    assert.deepEqual(turno.sandboxPolicy.writableRoots, [copia, path.join(carpeta, 'tmp')]);
    assert.equal(turno.sandboxPolicy.networkAccess, false);
    assert.deepEqual(hilo.config.sandbox_workspace_write.writable_roots, [copia, path.join(carpeta, 'tmp')]);
    assert.ok(!turno.sandboxPolicy.writableRoots.some((r) => r.startsWith(realpathSync(e.raiz))), 'el repo real nunca es escribible');
  }
  assert.notEqual(env.home, codexHome, 'CODEX_HOME aislado');
  assert.equal(env.temporales.TMPDIR, path.join(carpeta, 'tmp'));
  assert.match(turno.input[0].text, /Para comprobar tu trabajo usa solo estas órdenes: `npm(?:\.cmd)? test`, `npm(?:\.cmd)? run typecheck`/u);
  assert.doesNotMatch(turno.input[0].text, /cualquier otra se rechaza/u);
  comprobarLimpio(e, informe);
});

// ---------------------------------------------------------------------------------------------
// Reparto por tipo de tarea y encargos en paralelo (0.15.0)

test('el tipo se deduce del texto, queda en el informe y decide la IA, el modelo y el esfuerzo de la tarea', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe(), {
    catalogo: [...CATALOGO.codex, { modelo: 'gpt-6.2-astra', esfuerzos: ['medium', 'high', 'xhigh'] }],
  });
  const agy = fabrica('antigravity', async () => okDe(), {
    catalogo: [...CATALOGO.antigravity, { modelo: 'claude-sonnet-5-5-high', esfuerzos: ['high'] }, { modelo: 'gemini-4-hydrogen-medium', esfuerzos: ['medium'] }],
  });
  const ejecutar = (extra) => ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear }, ...extra }));

  const interfaz = await ejecutar({ texto: 'Rediseña la pantalla de ajustes: componente React y CSS responsive.' });
  assert.equal(interfaz.tipo, 'interfaz');
  assert.equal(interfaz.ia, 'antigravity');
  assert.equal(interfaz.modelo, 'claude-sonnet-5-5-high');
  assert.match(interfaz.explicacion, /^Elección: tipo interfaz, antigravity claude-sonnet-5-5-high \(Sonnet y Neon lideran WebDev Arena\)$/u);

  const fallo = await ejecutar({ texto: 'Corrige el fallo de la caché que rompe el login.' });
  assert.equal(fallo.tipo, 'depurar');
  assert.equal(fallo.ia, 'codex');
  assert.equal(fallo.modelo, 'gpt-6.2-astra');
  assert.equal(fallo.esfuerzo, 'high');
  assert.equal(fallo.dificultad, 'normal');

  const refactor = await ejecutar({ tipo: 'refactor', dificultad: 'dificil', ia: 'codex', texto: 'Cambia a.txt.' });
  assert.equal(refactor.tipo, 'refactor');
  assert.equal(refactor.modelo, 'gpt-6.2-astra');
  assert.equal(refactor.esfuerzo, 'xhigh');
  assert.equal(refactor.dificultad, 'dificil');
  assert.match(refactor.explicacion, /; tarea difícil$/u);

  const normal = await ejecutar();
  assert.equal(normal.tipo, 'implementar');
  assert.equal(normal.modelo, 'gpt-6.2-sol');
  assert.equal(normal.esfuerzo, 'high');

  // Documentar pide menos esfuerzo.
  const docs = await ejecutar({ tipo: 'documentar', ia: 'codex', texto: 'Cambia a.txt.' });
  assert.equal(docs.esfuerzo, 'medium');

  const facil = await ejecutar({ tipo: 'pruebas', dificultad: 'facil' });
  assert.equal(facil.esfuerzo, 'medium');
  await valorarEncargo(e.home, facil.id, 'descartado');
  assert.equal(evidencia(e.home).filas.flatMap((f) => f.encargos).find((o) => o.id === facil.id).dificultad, 'facil');
  // Con el modelo fijado, la dificultad sigue decidiendo el esfuerzo; el que se pide a mano manda.
  assert.equal((await ejecutar({ ia: 'codex', modelo: 'gpt-6.2-astra', dificultad: 'dificil' })).esfuerzo, 'xhigh');
  assert.equal((await ejecutar({ ia: 'codex', modelo: 'gpt-6.2-sol', dificultad: 'dificil' })).esfuerzo, 'high', 'este catálogo no ofrece xhigh en Sol');
  assert.equal((await ejecutar({ ia: 'codex', dificultad: 'dificil', esfuerzo: 'medium' })).esfuerzo, 'medium');
});


test('auto pasa a la otra IA si Codex está ocupada con otro encargo vivo, aunque tenga evidencia', async () => {
  const e = entorno();
  await medir(e.home, 1, 8, RECOMENDADO.codex);
  await guardarCriterio(e.home, 'calidad');
  const candidatos = [{ ia: 'codex', ...RECOMENDADO.codex }];
  const decision = await elegirConEvidencia(e.home, candidatos, candidatos);
  assert.equal(decision.eleccion, candidatos[0]);
  mkdirSync(path.join(e.home, '.nexakit', 'encargos'), { recursive: true, mode: 0o700 });
  const archivo = path.join(e.home, '.nexakit', 'encargos', '.candado-codex');
  writeFileSync(archivo, JSON.stringify({ pid: vivoAjeno, id: 'otro-abcdef', fecha: new Date().toISOString() }));
  const codex = fabrica('codex', async () => assert.fail('Codex está ocupada'));
  const agy = fabrica('antigravity', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear } }));
  assert.equal(informe.ia, 'antigravity');
  assert.ok(informe.avisos.includes('Codex está ocupada con otro encargo: el encargo va a Antigravity.'), informe.avisos.join('\n'));
  assert.equal(codex.registro.creaciones.length, 0);
  assert.equal(JSON.parse(readFileSync(archivo, 'utf8')).pid, vivoAjeno, 'el candado ajeno no se toca');
  // Con la IA fijada y ocupada, el encargo no arranca.
  await assert.rejects(ejecutarEncargo(opciones(e, { ia: 'codex', conectores: { codex: codex.crear } })), /en curso \(otro-abcdef/u);
});

test('auto libera el candado de Codex si su catálogo falla y el candado de Antigravity está ocupado', async () => {
  const e = entorno();
  const encargos = path.join(e.home, '.nexakit', 'encargos');
  mkdirSync(encargos, { recursive: true, mode: 0o700 });
  const archivo = path.join(encargos, '.candado-antigravity');
  const ajeno = JSON.stringify({ pid: vivoAjeno, id: 'otro-abcdef', fecha: new Date().toISOString() });
  writeFileSync(archivo, ajeno);
  const codex = fabrica('codex', async () => okDe(), { fallaCatalogo: 'catálogo caído' });
  const agy = fabrica('antigravity', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear } }));
  assert.equal(informe.estado, 'fallido');
  assert.match(informe.motivo, /codex no está disponible: catálogo caído/u);
  assert.match(informe.motivo, /antigravity está ocupada con otro encargo/u);
  assert.deepEqual(informe.ocupadas, ['antigravity'], 'quien encarga puede esperar su turno');
  assert.equal(codex.registro.encargos.length, 0);
  assert.equal(agy.registro.creaciones.length, 0);
  assert.equal(existsSync(path.join(encargos, '.candado-codex')), false);
  assert.equal(readFileSync(archivo, 'utf8'), ajeno);
  comprobarLimpio(e, informe);
});

test('un encargo de Codex y otro de Antigravity corren a la vez en el mismo proceso', async () => {
  const e = entorno();
  let soltar;
  const espera = new Promise((resolver) => { soltar = resolver; });
  const codex = fabrica('codex', async () => { await espera; return okDe(); });
  const agy = fabrica('antigravity', async () => { await espera; return okDe(); });
  const conectores = { codex: codex.crear, antigravity: agy.crear };
  const primero = ejecutarEncargo(opciones(e, { ia: 'auto', conectores }));
  await esperarHasta(() => codex.registro.encargos.length === 1, 'el de Codex arranca');
  const segundo = ejecutarEncargo(opciones(e, { ia: 'auto', conectores }));
  await esperarHasta(() => agy.registro.encargos.length === 1, 'el de Antigravity arranca a la vez');
  // Un tercero no tiene IA libre.
  await assert.rejects(ejecutarEncargo(opciones(e, { ia: 'auto', conectores })), /en curso/u);
  soltar();
  const [a, b] = await Promise.all([primero, segundo]);
  assert.deepEqual([a.ia, b.ia], ['codex', 'antigravity']);
  assert.deepEqual([a.estado, b.estado], ['sin-cambios', 'sin-cambios']);
  for (const ia of ['codex', 'antigravity']) assert.equal(existsSync(path.join(e.home, '.nexakit', 'encargos', `.candado-${ia}`)), false);
});

test('--esfuerzo sin --modelo se aplica al modelo de la tabla si lo admite, también por debajo de high; si no, avisa', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe(), { catalogo: [{ modelo: 'gpt-6.2-sol', esfuerzos: ['medium', 'high', 'xhigh'] }] });
  const ejecutar = (extra) => ejecutarEncargo(opciones(e, { ia: 'codex', tipo: 'implementar', conectores: { codex: codex.crear }, ...extra }));

  const alto = await ejecutar({ esfuerzo: 'xhigh' });
  assert.equal(alto.modelo, 'gpt-6.2-sol');
  assert.equal(alto.esfuerzo, 'xhigh');
  assert.match(alto.explicacion, /gpt-6\.2-sol xhigh/u);

  const bajo = await ejecutar({ esfuerzo: 'medium' });
  assert.equal(bajo.esfuerzo, 'medium', 'el esfuerzo pedido manda aunque sea bajo');
  assert.match(bajo.explicacion, /gpt-6\.2-sol medium .*\(esfuerzo solicitado\)$/u);

  const raro = await ejecutar({ esfuerzo: 'max' });
  assert.equal(raro.esfuerzo, 'high');
  assert.ok(raro.avisos.some((a) => /--esfuerzo max.*no lo admite/u.test(a)), raro.avisos.join('\n'));
});

test('al pasar a la otra IA el candado cambia, y si su preparación lanza se libera igual', async () => {
  const e = entorno();
  const encargos = path.join(e.home, '.nexakit', 'encargos');
  // Refactor: Antigravity primero. No puede crearse; Codex toma el relevo con su propio candado.
  const agy = fabrica('antigravity', async () => okDe(), { fallaAlCrear: 'agy roto' });
  let candadosDurante;
  const codex = fabrica('codex', async () => {
    candadosDurante = ['codex', 'antigravity'].filter((ia) => existsSync(path.join(encargos, `.candado-${ia}`)));
    return okDe();
  });
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', tipo: 'refactor', conectores: { codex: codex.crear, antigravity: agy.crear } }));
  assert.equal(informe.ia, 'codex');
  assert.deepEqual(candadosDurante, ['codex'], 'solo el candado de la IA que trabaja');
  for (const ia of ['codex', 'antigravity']) assert.equal(existsSync(path.join(encargos, `.candado-${ia}`)), false, ia);

  // Si la preparación de la segunda IA lanza (conector que falla de forma síncrona), su candado no se queda tomado.
  const lanza = fabrica('codex', async () => okDe(), { consultarCuota: () => { throw new Error('síncrono'); } });
  const fallido = await ejecutarEncargo(opciones(e, { ia: 'auto', tipo: 'refactor', conectores: { codex: lanza.crear, antigravity: agy.crear } }));
  assert.equal(fallido.estado, 'fallido');
  assert.match(fallido.motivo, /síncrono/u);
  assert.deepEqual(readdirSync(encargos).filter((nombre) => nombre.startsWith('.candado-')), []);
});

test('un encargo vivo de una versión anterior (candado global) impide el encargo', async () => {
  const e = entorno();
  mkdirSync(path.join(e.home, '.nexakit', 'encargos'), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(e.home, '.nexakit', 'encargos', '.candado'), JSON.stringify({ pid: vivoAjeno, id: 'viejo-abcdef', fecha: new Date().toISOString() }));
  const codex = fabrica('codex', async () => okDe());
  await assert.rejects(ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear } })), /versión anterior.*viejo-abcdef/u);
  assert.equal(codex.registro.creaciones.length, 0);
});

test('un tipo de encargo inválido se rechaza con un mensaje claro antes de tomar ningún candado', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe());
  await assert.rejects(ejecutarEncargo(opciones(e, { tipo: 'otro', conectores: { codex: codex.crear } })), /El tipo del encargo debe ser implementar, pruebas/u);
  await assert.rejects(ejecutarEncargo(opciones(e, { dificultad: 'otra', conectores: { codex: codex.crear } })), /La dificultad del encargo debe ser facil, normal, dificil/u);
  assert.equal(codex.registro.creaciones.length, 0);
  assert.equal(existsSync(path.join(e.home, '.nexakit', 'encargos', '.candado-codex')), false);
});

test('si la evidencia prefiere un modelo que ya no está en el catálogo vivo, se usa otro y se dice', async () => {
  const e = entorno();
  // Sol tiene buena evidencia, pero el catálogo vivo ya no trae ninguna versión.
  await medir(e.home, 1, 8, { modelo: 'gpt-6.1-sol', tokens: { total: 100 } });
  await medir(e.home, 20, 6, { ia: 'antigravity', modelo: RECOMENDADO.antigravity.modelo, esfuerzo: null, tokens: { total: 100 } });
  await guardarCriterio(e.home, 'calidad');
  const codex = fabrica('codex', async () => okDe(), { catalogo: [{ modelo: 'gpt-6.1-terra', esfuerzos: ['high'] }] });
  const agy = fabrica('antigravity', async () => okDe());
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', recomendar: async () => ({ modelo: 'gpt-6.1-terra', esfuerzo: 'high' }), conectores: { codex: codex.crear, antigravity: agy.crear } }));
  assert.equal(informe.ia, 'codex');
  assert.equal(informe.modelo, 'gpt-6.1-terra');
  assert.match(informe.explicacion, /el modelo de tus encargos anteriores, gpt-6\.2-sol, no está en el catálogo/u);
});

test('la IA del encargo ve su tiempo máximo y cómo informar de un problema del entorno', async () => {
  const e = entorno();
  const codex = fabrica('codex', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
    return okDe();
  });
  await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear }, tiempoMs: 7 * 60_000 }));
  const { instrucciones } = codex.registro.encargos[0];
  assert.match(instrucciones, /Tienes como máximo 7 minutos/u);
  assert.match(instrucciones, /ENTORNO:/u);
});

test('las líneas ENTORNO: del resumen de la IA salen en problemasEntorno y en el texto del informe', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () =>
    okDe({
      informe: {
        hallazgos: [],
        resumen: 'No pude terminar.\nENTORNO: el sandbox bloqueó leer tests/conftest.py (Access denied)\n  entorno: python no se pudo ejecutar\nFin.',
      },
    }),
  );
  const informe = await ejecutarEncargo(opciones(e, { conectores: { codex: codex.crear } }));
  assert.equal(informe.estado, 'sin-cambios');
  assert.deepEqual(informe.problemasEntorno, [
    'el sandbox bloqueó leer tests/conftest.py (Access denied)',
    'python no se pudo ejecutar',
  ]);
  const sinProblemas = await ejecutarEncargo(opciones(entorno(), {
    conectores: { codex: fabrica('codex', async (encargo) => { writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n'); return okDe(); }).crear },
  }));
  assert.deepEqual(sinProblemas.problemasEntorno, []);
});

// ---------------------------------------------------------------------------------------------
// Relevo: si una IA no entrega, el encargo sigue solo con la otra

const escribeYAcaba = async (encargo) => {
  writeFileSync(path.join(encargo.raiz, 'a.txt'), 'dos\n');
  return okDe();
};

test('auto: si la IA falla, el encargo pasa solo a la otra en una copia limpia, con el mismo id', async () => {
  const e = entorno();
  const codex = fabrica('codex', async (encargo) => {
    writeFileSync(path.join(encargo.raiz, 'resto-de-codex.txt'), 'a medias\n');
    return okDe({ estado: 'fallida', motivo: 'unexpected status 401 Unauthorized' });
  });
  const agy = fabrica('antigravity', async (encargo) => {
    assert.equal(existsSync(path.join(encargo.raiz, 'resto-de-codex.txt')), false, 'la copia vuelve a estar limpia');
    return escribeYAcaba(encargo);
  });
  const ids = [];
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear }, alCrear: (id) => ids.push(id) }));
  assert.equal(informe.estado, 'ok', informe.motivo);
  assert.equal(informe.ia, 'antigravity');
  assert.deepEqual(ids, [informe.id]);
  assert.deepEqual(informe.archivos, ['a.txt']);
  assert.equal(informe.motivo, undefined);
  assert.equal(informe.intentos.length, 1);
  const [primero] = informe.intentos;
  assert.equal(primero.ia, 'codex');
  assert.equal(primero.estado, 'fallido');
  assert.match(primero.motivo, /401/u);
  assert.deepEqual(primero.tokens, TOKENS);
  assert.ok(informe.avisos.some((a) => /Codex no entregó.*401.*Antigravity/u.test(a)), informe.avisos.join('|'));
  comprobarLimpio(e, informe);
  // El fracaso de Codex cuenta en su evidencia, y el encargo final se puede valorar aparte.
  const filaCodex = evidencia(e.home).filas.find((f) => f.ia === 'codex');
  assert.equal(filaCodex.encargos[0].valor, 0);
  assert.equal((await valorarEncargo(e.home, informe.id, 'aplicado')).registrada, true);
  // Los dos candados quedan libres.
  for (const ia of ['codex', 'antigravity']) assert.equal(existsSync(path.join(e.home, '.nexakit', 'encargos', `.candado-${ia}`)), false);
});

test('auto: una IA parada, sin cuota o bloqueada por el entorno también da el relevo', async () => {
  const casos = [
    ['parada', okDe({ informe: { hallazgos: [], resumen: '' }, parada: 'se quedó parada tras 6 permisos denegados' }), /se quedó parada/u],
    ['cuota', okDe({ estado: 'fallida', motivo: "You've hit your usage limit" }), /usage limit/u],
    ['entorno', okDe({ informe: { hallazgos: [], resumen: 'No pude.\nENTORNO: rejected: blocked by policy' } }), /blocked by policy/u],
    ['muda', okDe({ informe: { hallazgos: [], resumen: '' } }), /sin cambiar nada ni explicar/u],
  ];
  for (const [nombre, respuesta, motivo] of casos) {
    const e = entorno();
    const codex = fabrica('codex', async () => respuesta);
    const agy = fabrica('antigravity', escribeYAcaba);
    const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear } }));
    assert.equal(informe.estado, 'ok', nombre);
    assert.equal(informe.ia, 'antigravity', nombre);
    assert.match(informe.intentos[0].motivo, motivo, nombre);
  }
});

test('no hay relevo si la IA está fijada, si explicó que no hacía falta cambiar nada, si se canceló o si el encargo es inválido', async () => {
  const casos = [
    ['fijada', 'codex', () => okDe({ estado: 'fallida', motivo: 'se rompió' }), 'fallido'],
    ['nada que hacer', 'auto', () => okDe({ informe: { hallazgos: [], resumen: 'Ya estaba hecho.' } }), 'sin-cambios'],
    ['cancelado', 'auto', () => okDe({ estado: 'cancelada' }), 'cancelado'],
    ['inválido', 'auto', (e) => { writeFileSync(path.join(e.raiz, 'a.txt'), 'fuera\n'); return okDe({ estado: 'fallida', motivo: 'x' }); }, 'invalido'],
  ];
  for (const [nombre, ia, responder, estado] of casos) {
    const e = entorno();
    const codex = fabrica('codex', async () => responder(e));
    const agy = fabrica('antigravity', escribeYAcaba);
    const informe = await ejecutarEncargo(opciones(e, { ia, conectores: { codex: codex.crear, antigravity: agy.crear } }));
    assert.equal(informe.estado, estado, nombre);
    assert.equal(agy.registro.encargos.length, 0, nombre);
    assert.deepEqual(informe.intentos, [], nombre);
  }
});

test('si las dos IA fallan, el informe cuenta los dos motivos y no repite en bucle', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe({ estado: 'fallida', motivo: 'fallo de codex' }));
  const agy = fabrica('antigravity', async () => okDe({ estado: 'fallida', motivo: 'fallo de agy' }));
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear } }));
  assert.equal(informe.estado, 'fallido');
  assert.equal(informe.motivo, 'fallo de agy');
  assert.equal(informe.intentos[0].motivo, 'fallo de codex');
  assert.equal(codex.registro.encargos.length, 1);
  assert.equal(agy.registro.encargos.length, 1);
  comprobarLimpio(e, informe);
});

test('si la otra IA no puede tomar el relevo, se conserva el resultado de la primera y se dice por qué', async () => {
  const e = entorno();
  const codex = fabrica('codex', async () => okDe({ estado: 'fallida', motivo: 'fallo de codex' }));
  const agy = fabrica('antigravity', escribeYAcaba, { fallaCatalogo: 'sin sesión' });
  const informe = await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear } }));
  assert.equal(informe.estado, 'fallido');
  assert.equal(informe.ia, 'codex');
  assert.equal(informe.motivo, 'fallo de codex');
  assert.deepEqual(informe.intentos, []);
  assert.ok(informe.avisos.some((a) => /relevo.*sin sesión/u.test(a)), informe.avisos.join('|'));
  comprobarLimpio(e, informe);
});

test('sin cambios: el informe siempre dice por qué', async () => {
  const e = entorno();
  const agy = fabrica('antigravity', async () => okDe({ informe: { hallazgos: [], resumen: '' }, parada: 'se quedó parada tras 6 permisos denegados' }));
  const informe = await ejecutarEncargo(opciones(e, { ia: 'antigravity', conectores: { antigravity: agy.crear } }));
  assert.equal(informe.estado, 'sin-cambios');
  assert.match(informe.motivo, /se quedó parada/u);
});

test('un encargo a medias con cambios se entrega avisando de que está incompleto', async () => {
  const e = entorno();
  const agy = fabrica('antigravity', async (encargo) => ({ ...(await escribeYAcaba(encargo)), parada: 'se quedó parada tras 6 permisos denegados' }));
  const informe = await ejecutarEncargo(opciones(e, { ia: 'antigravity', conectores: { antigravity: agy.crear } }));
  assert.equal(informe.estado, 'ok');
  assert.ok(informe.avisos.some((a) => /a medias.*se quedó parada/u.test(a)), informe.avisos.join('|'));
});

test('las rutas absolutas del repo real que trae el texto se cambian por las de la copia', () => {
  const real = POSIX ? '/home/x/mi-app' : 'J:\\Proyectos\\mi-app';
  const copia = POSIX ? '/home/x/.nexakit/encargos/a-1/repo' : 'C:\\n\\a-1\\repo';
  const barra = (r) => r.replaceAll('\\', '/');
  assert.equal(
    rutasALaCopia(`Lee ${real}${path.sep}src${path.sep}a.py y \`${barra(real)}/b.py\`. El repo es ${barra(real)}.`, real, copia),
    `Lee ${copia}${path.sep}src${path.sep}a.py y \`${barra(copia)}/b.py\`. El repo es ${barra(copia)}.`,
  );
  const ajenas = `${barra(real)}-otra/a.py ${barra(real)}2/a.py ${barra(real)}.bak`;
  assert.equal(rutasALaCopia(ajenas, real, copia), ajenas, 'no toca carpetas hermanas con nombre parecido');
  if (!POSIX) assert.equal(rutasALaCopia('j:/proyectos/MI-APP/a.py', real, copia), `${barra(copia)}/a.py`);
});

test('con el repo en una carpeta de nombre común, solo se cambian las rutas que de verdad son suyas', () => {
  const iguales = 'src/app/page.tsx ./app/x ../app/x ~/app/x @/app/y $HOME/app/z ${RAIZ}/app/z http://app:3000 https://app/x /srv/app/x pages/[slug]/app/x menú/app/x %RAIZ%/app/x /appé/x';
  assert.equal(rutasALaCopia(iguales, '/app', '/c/repo'), iguales);
  assert.equal(rutasALaCopia('/app/a.py `/app/b.py` "/app" (/app/c) cwd:/app -v=/app file:///app/d', '/app', '/c/repo'), '/c/repo/a.py `/c/repo/b.py` "/c/repo" (/c/repo/c) cwd:/c/repo -v=/c/repo file:///c/repo/d');
  assert.equal(rutasALaCopia('file:///J:/p/x/a.py', 'J:\\p\\x', 'C:\\c'), 'file:///C:/c/a.py');
  assert.equal(rutasALaCopia('\\\\srv\\r\\a.py "\\\\\\\\srv\\\\r\\\\a.py"', '\\\\srv\\r', 'C:\\c'), 'C:\\c\\a.py "C:\\c\\\\a.py"');
});

test('el relevo no cambia un modelo fijado, no empieza sin tiempo y recibe solo el que queda', async () => {
  const lenta = (ms) => async () => {
    await new Promise((r) => setTimeout(r, ms));
    return okDe({ estado: 'fallida', motivo: 'se rompió' });
  };
  const probar = async (ms, extra) => {
    const e = entorno();
    const codex = fabrica('codex', lenta(ms));
    const agy = fabrica('antigravity', escribeYAcaba);
    return { agy, informe: await ejecutarEncargo(opciones(e, { ia: 'auto', conectores: { codex: codex.crear, antigravity: agy.crear }, ...extra })) };
  };
  const [fijado, sinTiempo, conTiempo] = await Promise.all([probar(0, { modelo: 'gpt-6.2-sol' }), probar(2_600, { tiempoMs: 3_000 }), probar(61_000 / 60, { tiempoMs: 120_000 })]);
  assert.equal(fijado.informe.estado, 'fallido');
  assert.equal(fijado.agy.registro.encargos.length, 0);
  assert.ok(fijado.informe.avisos.some((a) => /relevo.*gpt-6\.2-sol está fijado/u.test(a)), fijado.informe.avisos.join('|'));
  assert.equal(sinTiempo.agy.registro.encargos.length, 0);
  assert.ok(sinTiempo.informe.avisos.some((a) => /relevo.*muy poco tiempo/u.test(a)), sinTiempo.informe.avisos.join('|'));
  assert.equal(conTiempo.informe.estado, 'ok', conTiempo.informe.motivo);
});

test('la ruta del repo se cambia por la de la copia aunque se abra por un enlace o desde una subcarpeta', async () => {
  const e = entorno();
  mkdirSync(path.join(e.raiz, 'sub'));
  const enlace = `${e.raiz}-enlace`;
  temporales.push(enlace);
  symlinkSync(e.raiz, enlace, 'junction');
  for (const desde of [enlace, path.join(enlace, 'sub')]) {
    const agy = fabrica('antigravity', escribeYAcaba);
    await ejecutarEncargo({ ...opciones(e, { ia: 'antigravity', conectores: { antigravity: agy.crear }, texto: `Cambia ${enlace}${path.sep}a.txt` }), raiz: desde });
    const [{ instrucciones, raiz }] = agy.registro.encargos;
    assert.ok(instrucciones.includes(path.join(raiz, 'a.txt')), instrucciones);
    assert.equal(instrucciones.includes(enlace), false);
  }
});

test('Antigravity recibe la regla de no pararse ante un permiso negado', async () => {
  const e = entorno();
  const agy = fabrica('antigravity', escribeYAcaba);
  await ejecutarEncargo(opciones(e, { ia: 'antigravity', conectores: { antigravity: agy.crear }, texto: `Cambia ${e.raiz}${path.sep}a.txt` }));
  const [{ instrucciones, raiz }] = agy.registro.encargos;
  assert.match(instrucciones, /no te pares/u);
  assert.match(instrucciones, /pide ejecutar algo.*sáltate ese paso.*pendiente en el resumen/u);
  assert.ok(instrucciones.includes(path.join(raiz, 'a.txt')), instrucciones);
  assert.equal(instrucciones.includes(`${e.raiz}${path.sep}`), false);
});

test('lo que se corrigió en un encargo y los fallos repetidos del repo llegan al siguiente parecido', async () => {
  const e = entorno();
  const vistos = [];
  const encargar = async (extra = {}) => {
    const codex = fabrica('codex', async (encargo) => {
      vistos.push(encargo.instrucciones);
      writeFileSync(path.join(encargo.raiz, 'nuevo.txt'), `${vistos.length}\n`);
      return okDe();
    });
    return ejecutarEncargo(opciones(e, { tipo: 'implementar', conectores: { codex: codex.crear }, ...extra }));
  };
  const primero = await encargar();
  assert.equal(primero.estado, 'ok', primero.motivo);
  assert.equal(primero.proyecto, realpathSync.native(e.raiz));
  assert.doesNotMatch(vistos[0], /Qué hubo que corregir|Fallos que se repiten/u);

  await assert.rejects(valorarEncargo(e.home, primero.id, 'aplicado', 'x'), /no va con «aplicado»/u);
  await assert.rejects(valorarEncargo(e.home, primero.id, 'corregido', 'x'.repeat(301)), /demasiado larga/u);
  assert.equal((await valorarEncargo(e.home, primero.id, 'corregido', 'Faltaba el caso\nvacío')).aviso, undefined);
  await aprenderFallos(e.home, e.raiz, ['1', '2', '3'].map((n) => ({ id: `fab-${n}`, base: n.repeat(40), familias: { errores: [] } })));
  await encargar();
  assert.match(vistos[1], /Fallos que se repiten en este repo[^\n]*\n- "Fallo que se repite en este proyecto \(errores mal tratados\)/u);
  assert.match(vistos[1], /Qué hubo que corregir en encargos parecidos[^\n]*\n- "Faltaba el caso vacío"/u);

  // Un informe de una versión anterior no dice de qué repo es: se valora, y se avisa de que la nota no se guarda.
  const antiguo = escribirInformeDePrueba(e.home, 1);
  await assert.rejects(valorarEncargo(e.home, antiguo, 'corregido', ' \n'), /La nota está vacía/u);
  const valorado = await valorarEncargo(e.home, antiguo, 'corregido', 'x');
  assert.equal(valorado.registrada, true);
  assert.match(valorado.aviso, /versión anterior/u);

  // Si al final entró tal cual, la nota sobra.
  await valorarEncargo(e.home, primero.id, 'aplicado');
  await encargar();
  assert.doesNotMatch(vistos[2], /Qué hubo que corregir/u);
});
