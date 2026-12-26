import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_NOTA } from '../aprendizaje.js';
import { hallazgosDe, hallazgosGuardados } from '../consolidar.js';
import * as ejecutor from '../ejecutor.js';
import { candadoIAOcupado, ErrorCandadoOcupado } from '../encargo/candado.js';
import { ejecutarEncargo, valorarEncargo, type FabricasConectores, type InformeEncargo, type OpcionesEncargo } from '../encargo/ejecutar.js';
import type { ResultadoValoracion } from '../encargo/evidencia.js';
import { masDificil, type TipoEncargo } from '../encargo/reparto.js';
import { raizDelRepoGit } from '../encargo/worktree.js';
import { ErrorFabrica } from '../errores.js';
import { lineasDeMedida, medirPruebas, type Medida } from '../pruebas/medir.js';
import { cortarEnPalabra, limpiarTexto } from '../lecciones.js';
import { escribirReemplazando, nombreRepo } from '../rastro.js';
import { mensajeDe } from '../sesion.js';
import { comprobar, TIEMPO_COMPROBACION_MS } from './comprobar.js';
import * as copia from './copia.js';
import { carpetaDe, conCopia, guardar, leer, mutar, piezaDe, reservar, rutaLatido, sinProceso, type Comprobacion, type EstadoDirector, type IntentoPieza, type PiezaViva, type PlanDirector } from './estado.js';

/** Encargos de una misma pieza antes de dejarla para la sesión. */
export const MAX_INTENTOS = 3;

const PREFIJO: Readonly<Record<TipoEncargo, string>> = {
  implementar: 'feat',
  pruebas: 'test',
  depurar: 'fix',
  refactor: 'refactor',
  interfaz: 'feat',
  documentar: 'docs',
};

export interface OpcionesDirector {
  /** Otra forma de medir las pruebas, para probar el director. */
  medir?: typeof medirPruebas;
  home: string;
  entorno?: NodeJS.ProcessEnv;
  tiempoComprobacionMs?: number;
  /** Recibe lo que conviene contar a la sesión sin que sea un fallo. */
  avisar?: (texto: string) => void;
  /** Lanza el proceso de una pieza y devuelve su pid. Solo se cambia en pruebas. */
  lanzar?: (id: string, pieza: string) => number | null;
  /** Solo para pruebas: conectores falsos y ajustes del encargo. */
  encargo?: { conectores?: FabricasConectores; recomendar?: OpcionesEncargo['recomendar']; graciaMs?: number; intervaloActivoMs?: number };
  /** Cada cuánto se reintenta un encargo con las dos IA ocupadas y cada cuánto se mira si se canceló. */
  reintentoMs?: number;
  vigilanciaMs?: number;
}

// ---------------------------------------------------------------------------------------------
// Lanzar piezas

const BIN = fileURLToPath(new URL('../../../bin/nexakit.js', import.meta.url));

/** Un proceso propio por pieza: sigue aunque se cierre la sesión que lo lanzó. */
function lanzarProceso(home: string, id: string, pieza: string, entorno: NodeJS.ProcessEnv | undefined): number | null {
  const carpeta = path.join(carpetaDe(home, id), 'piezas', pieza);
  mkdirSync(carpeta, { recursive: true, mode: 0o700 });
  const registro = openSync(path.join(carpeta, 'proceso.log'), 'a', 0o600);
  try {
    const hijo = spawn(process.execPath, [BIN, 'director', 'correr', '--id', id, '--pieza', pieza], {
      cwd: carpeta,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', registro, registro],
      env: entorno ?? process.env,
    });
    // Sin oyente, un fallo al lanzar tumbaría esta orden; la pieza sale como interrumpida y se puede continuar.
    hijo.on('error', () => {});
    hijo.unref();
    return hijo.pid ?? null;
  } finally {
    closeSync(registro);
  }
}

const cerrada = (p: PiezaViva): boolean => p.estado === 'integrada' || p.estado === 'descartada';

/** Pone en marcha las piezas cuyas dependencias ya están integradas. */
async function avanzar(o: OpcionesDirector, id: string): Promise<void> {
  const porLanzar = await mutar(o.home, id, (e) => {
    if (e.fase !== 'en-curso') return [];
    const listas = e.piezas.filter((p) => p.estado === 'esperando' && p.depende.every((d) => cerrada(piezaDe(e, d))));
    for (const p of listas) {
      p.avisada = false;
      if (p.quien === 'sesion') p.estado = 'para-ti';
      else Object.assign(p, { estado: 'en-curso', pid: null, desde: new Date().toISOString() });
    }
    return listas.filter((p) => p.estado === 'en-curso').map((p) => p.id);
  });
  const lanzar = o.lanzar ?? ((quien: string, pieza: string) => lanzarProceso(o.home, quien, pieza, o.entorno));
  for (const pieza of porLanzar) {
    let pid: number | null;
    try {
      pid = lanzar(id, pieza);
    } catch (error) {
      // Que una no arranque no deja a las demás sin lanzar.
      await mutar(o.home, id, (e) => {
        Object.assign(piezaDe(e, pieza), { estado: 'para-ti', pid: null, avisada: false, motivo: `no se pudo lanzar: ${mensajeDe(error)}` });
      });
      continue;
    }
    // El propio proceso también anota su pid: aquí solo se rellena si aún no llegó a hacerlo.
    if (pid !== null) {
      await mutar(o.home, id, (e) => {
        const p = piezaDe(e, pieza);
        if (p.estado === 'en-curso') p.pid ??= pid;
      });
    }
  }
}

async function ordenesPorDefecto(dir: string): Promise<string[]> {
  try {
    const { scripts } = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> };
    return [
      ...(typeof scripts?.['test'] === 'string' ? ['npm test'] : []),
      ...(typeof scripts?.['typecheck'] === 'string' ? ['npm run typecheck'] : []),
    ];
  } catch {
    return [];
  }
}

/** Prepara la copia del repo, guarda el plan y lanza las primeras piezas. */
export async function empezar(o: OpcionesDirector, cwd: string, plan: PlanDirector): Promise<{ estado: EstadoDirector; avisos: string[] }> {
  const repo = await raizDelRepoGit(cwd);
  const base = await copia.cabeza(repo).catch(() => {
    throw new ErrorFabrica('El repo aún no tiene ningún commit: haz el primero y vuelve a empezar');
  });
  const avisos: string[] = [];
  if (!(await copia.limpio(repo))) avisos.push('Hay cambios sin commit en tu repo: el director parte del último commit y no los incluye.');
  const { id, dir } = await reservar(o.home);
  const clon = path.join(dir, 'repo');
  const rama = `director/${plan.piezas[0]?.id ?? 'tarea'}-${id.slice(-4)}`;
  try {
    await copia.clonar(repo, clon, base, rama);
    await copia.enlazarDependencias(repo, clon);
    const comprobaciones = plan.comprobaciones ?? (await ordenesPorDefecto(clon));
    if (comprobaciones.length === 0) avisos.push('No hay comprobaciones: nada probará las piezas de forma automática.');
    await guardar(o.home, {
      id,
      tarea: plan.tarea,
      fase: 'en-curso',
      inicio: new Date().toISOString(),
      fin: null,
      repo,
      ramaPartida: await copia.ramaActual(repo),
      base,
      copia: clon,
      rama,
      comprobaciones,
      antes: {},
      integrando: null,
      previa: null,
      hecho: null,
      pruebas: null,
      piezas: plan.piezas.map((p) => ({
        ...p, estado: 'esperando', avisada: false, pid: null, desde: null, notas: [], intentos: [], rutaDiff: null, archivos: [], alertas: [], resumen: '', conflictos: [], comprobaciones: [], commit: null, autor: null,
      })),
    });
  } catch (error) {
    await copia.borrarCarpeta(dir).catch(() => {});
    throw error;
  }
  await avanzar(o, id);
  return { estado: leer(o.home, id), avisos };
}

// ---------------------------------------------------------------------------------------------
// Proceso de una pieza

const dormir = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function textoDe(p: PiezaViva, tarea: string): string {
  const partes = [`Esta pieza forma parte de una tarea mayor: ${tarea}`, 'Haz solo esta pieza.', '', p.texto];
  if (p.notas.length > 0) partes.push('', 'Un intento anterior se rechazó. Tenlo en cuenta:', ...p.notas.map((n) => `- ${n}`));
  return partes.join('\n');
}

/** `previos`: los que fallaron antes mientras esta IA estaba ocupada; cuentan como relevos, no como otro intento. */
function intentoDe(i: InformeEncargo, previos: readonly InformeEncargo[] = []): IntentoPieza {
  return {
    encargo: i.id,
    ia: i.ia,
    modelo: i.modelo,
    esfuerzo: i.esfuerzo,
    estado: i.estado,
    ...(i.motivo === undefined ? {} : { motivo: i.motivo }),
    tokens: i.tokens?.total ?? null,
    segundos: i.segundos,
    relevos: [
      ...previos.flatMap((p) => [...intentoDe(p).relevos, { ia: p.ia as NonNullable<typeof p.ia>, motivo: p.motivo ?? p.estado, tokens: p.tokens?.total ?? null }]),
      ...(i.intentos ?? []).map((r) => ({ ia: r.ia, motivo: r.motivo, tokens: r.tokens?.total ?? null })),
    ],
  };
}

/** Encarga una pieza y deja el resultado en el estado. Es lo que ejecuta el proceso propio de cada pieza. */
export async function correr(o: OpcionesDirector, id: string, idPieza: string): Promise<void> {
  const estado = await mutar(o.home, id, (e) => {
    const p = piezaDe(e, idPieza);
    if (e.fase !== 'en-curso' || p.estado !== 'en-curso') return null;
    p.pid = process.pid;
    return e;
  });
  if (estado === null) return;
  const pieza = piezaDe(estado, idPieza);
  const clon = path.join(carpetaDe(o.home, id), 'piezas', idPieza, 'repo');
  const control = new AbortController();
  /** Otra orden canceló el director o le quitó la pieza a este proceso. */
  const sobra = (): boolean => {
    try {
      const e = leer(o.home, id);
      const p = piezaDe(e, idPieza);
      return e.fase !== 'en-curso' || p.estado !== 'en-curso' || p.pid !== process.pid;
    } catch {
      return false;
    }
  };
  const latido = rutaLatido(o.home, id, idPieza);
  mkdirSync(path.dirname(latido), { recursive: true, mode: 0o700 });
  const latir = (): Promise<void> => writeFile(latido, '', { mode: 0o600 }).catch(() => {});
  await latir();
  const vigilante = setInterval(() => {
    void latir();
    if (sobra()) control.abort();
  }, o.vigilanciaMs ?? 2_000);

  let informe: InformeEncargo | null = null;
  /** El intento de una IA que falló a medias mientras la otra estaba ocupada. */
  const previos: InformeEncargo[] = [];
  let ia = pieza.ia;
  let fallo: string | null = null;
  try {
    mkdirSync(path.dirname(clon), { recursive: true, mode: 0o700 });
    await copia.borrarCarpeta(clon);
    // Su propio clon: integrar otra pieza mientras tanto no cambia el repo del que parte este encargo.
    await copia.clonar(estado.copia, clon, await copia.cabeza(estado.copia));
    for (;;) {
      if (control.signal.aborted) break;
      try {
        informe = await ejecutarEncargo({
          raiz: clon,
          origen: estado.repo,
          ia,
          tipo: pieza.tipo,
          dificultad: pieza.dificultad,
          texto: textoDe(pieza, estado.tarea),
          tiempoMs: pieza.tiempoMin * 60_000,
          home: o.home,
          entorno: o.entorno,
          señal: control.signal,
          ...o.encargo,
        });
        const ocupadas = informe.ocupadas ?? [];
        if (ocupadas.length === 0) break;
        // La otra IA no está disponible, o ya falló, y esta trabaja en otra pieza: se espera a que acabe, sin crear una
        // copia por vuelta. La que falló no repite.
        if (informe.ia !== null) {
          previos.push(informe);
          ia = ocupadas[0] as typeof ia;
        }
        informe = null;
        do await dormir(o.reintentoMs ?? 10_000);
        while (!control.signal.aborted && ocupadas.every((quien) => candadoIAOcupado(o.home, quien) !== null));
      } catch (error) {
        // Las IA están ocupadas con otra pieza o con una revisión: se espera el turno.
        if (!(error instanceof ErrorCandadoOcupado)) throw error;
        await dormir(o.reintentoMs ?? 10_000);
      }
    }
  } catch (error) {
    fallo = mensajeDe(error);
  } finally {
    clearInterval(vigilante);
    await copia.borrarCarpeta(clon).catch(() => {});
  }

  await mutar(o.home, id, (e) => {
    const p = piezaDe(e, idPieza);
    if (e.fase !== 'en-curso' || p.estado !== 'en-curso' || p.pid !== process.pid) return;
    p.pid = null;
    p.avisada = false;
    const ultimo = informe ?? previos.pop();
    if (ultimo !== undefined) p.intentos.push(intentoDe(ultimo, previos));
    if (informe?.estado === 'ok' && informe.rutaDiff !== null) {
      Object.assign(p, { estado: 'por-revisar', rutaDiff: informe.rutaDiff, archivos: informe.archivos, alertas: informe.alertas, resumen: informe.resumen });
      delete p.motivo;
      return;
    }
    Object.assign(p, { estado: 'para-ti', rutaDiff: null, resumen: informe?.resumen ?? '' });
    p.motivo = fallo ?? informe?.motivo ?? (informe?.estado === 'sin-cambios' ? 'la IA dice que no hay nada que cambiar' : `el encargo terminó «${informe?.estado ?? 'cancelado'}»`);
  });
}

/** Vuelve a lanzar las piezas que se quedaron sin proceso. Devuelve sus ids. */
export async function continuar(o: OpcionesDirector, id: string): Promise<string[]> {
  const cortadas = await mutar(o.home, id, (e) => {
    if (e.fase !== 'en-curso') throw new ErrorFabrica(`El director ${id} ya está ${e.fase}`);
    const lista = e.piezas.filter((p) => sinProceso(o.home, id, p));
    for (const p of lista) Object.assign(p, { estado: 'esperando', pid: null, desde: null });
    return lista.map((p) => p.id);
  });
  await avanzar(o, id);
  return cortadas;
}

// ---------------------------------------------------------------------------------------------
// Integrar

async function valorar(o: OpcionesDirector, p: PiezaViva, resultado: ResultadoValoracion, nota?: string): Promise<void> {
  const ultimo = p.intentos.at(-1);
  if (ultimo?.encargo == null || ultimo.valoracion !== undefined) return;
  // La valoración afina el reparto futuro; si no se puede guardar, la pieza sigue su curso.
  // Una nota larga vale entera para repetir la pieza; para los encargos parecidos basta el principio.
  const corta = nota === undefined ? '' : cortarEnPalabra(limpiarTexto(nota), MAX_NOTA);
  const conNota = corta !== '';
  try {
    const r = await valorarEncargo(o.home, ultimo.encargo, resultado, conNota ? corta : undefined);
    const falta = r.registrada ? r.aviso : `La nota no se guardó: ${r.motivo}`;
    if (conNota && falta !== undefined) o.avisar?.(`${p.id}: ${falta}`);
  } catch (error) {
    o.avisar?.(`${p.id}: no se pudo guardar la valoración${conNota ? ' ni la nota' : ''}: ${mensajeDe(error)}`);
  }
  ultimo.valoracion = resultado;
}

/** Ejecuta algo en una copia desechable de `commit`: ni ensucia la copia del director ni pisa lo que se escriba en ella. */
async function enPrueba<T>(o: OpcionesDirector, e: EstadoDirector, commit: string, hacer: (dir: string) => Promise<T>): Promise<T> {
  // Un nombre nuevo cada vez: en Windows, un proceso que una comprobación dejó suelto impide borrar la suya.
  const dir = path.join(carpetaDe(o.home, e.id), `prueba-${randomBytes(4).toString('hex')}`);
  try {
    await copia.clonar(e.copia, dir, commit);
    await copia.enlazarDependencias(e.repo, dir);
    return await hacer(dir);
  } finally {
    await copia.borrarCarpeta(dir).catch(() => {});
  }
}

/** Las que quedaron sin borrar porque un proceso las retenía. */
async function borrarPruebas(o: OpcionesDirector, id: string): Promise<void> {
  const dir = carpetaDe(o.home, id);
  for (const nombre of await readdir(dir).catch(() => [])) {
    if (/^prueba-[0-9a-f]{8}$/u.test(nombre)) await copia.borrarCarpeta(path.join(dir, nombre)).catch(() => {});
  }
}

/** Lo que dicen las herramientas cuando fallan por no haber ninguna prueba (el script de `npm init`, jest, vitest, pytest). */
const SIN_PRUEBAS = /\bno tests? (?:specified|found|ran)\b|\bno test files? found\b|\bcollected 0 items\b/iu;

/** Cómo fue la comprobación en `commit`. Se recuerda: puede tardar minutos. */
async function resultadoEn(o: OpcionesDirector, e: EstadoDirector, orden: string, commit: string): Promise<'pasa' | 'falla' | 'sin-pruebas'> {
  const clave = `${commit} ${orden}`;
  const sabido = leer(o.home, e.id).antes[clave];
  if (sabido !== undefined) return sabido;
  const r = await enPrueba(o, e, commit, (dir) => comprobar(orden, dir, o.tiempoComprobacionMs ?? TIEMPO_COMPROBACION_MS));
  await writeFile(path.join(carpetaDe(o.home, e.id), `${commit === e.base ? 'base' : 'antes'}-${e.comprobaciones.indexOf(orden) + 1}.log`), r.salida, { mode: 0o600 });
  const resultado = r.pasa ? 'pasa' : SIN_PRUEBAS.test(r.salida) ? 'sin-pruebas' : 'falla';
  await mutar(o.home, e.id, (x) => {
    x.antes[clave] = resultado;
  });
  return resultado;
}

/**
 * Si una comprobación que falla en `commit` llegó a pasar antes: al empezar, tras alguna pieza ya integrada o en `previo`. No
 * basta con mirar el commit de partida: una pieza puede romper lo que otra acababa de arreglar o de crear. Tampoco vale como
 * «ya fallaba» que antes no existieran la prueba, el script o ninguna prueba.
 */
async function pasabaAntes(o: OpcionesDirector, e: EstadoDirector, orden: string, previo: string, commit: string, salida: string): Promise<boolean> {
  const vistas = e.piezas.filter((p) => p.estado === 'integrada').flatMap((p) => p.comprobaciones.filter((c) => c.orden === orden).map((c) => ({ commit: p.commit, pasa: c.resultado === 'pasa' })));
  if (vistas.some((v) => v.pasa)) return true;
  for (const antes of new Set([e.base, previo])) {
    if (vistas.some((v) => v.commit === antes)) continue;
    if (await copia.usaAlgoNuevo(e.copia, orden, antes, commit)) return true;
    const resultado = await resultadoEn(o, e, orden, antes);
    if (resultado === 'pasa' || (resultado === 'sin-pruebas' && !SIN_PRUEBAS.test(salida))) return true;
  }
  return false;
}

/** Comprueba `commit`. `previo`: el commit de la copia antes de lo que se comprueba. */
async function comprobarTodo(o: OpcionesDirector, e: EstadoDirector, previo: string, commit: string): Promise<Comprobacion[]> {
  if (e.comprobaciones.length === 0) return [];
  return enPrueba(o, e, commit, async (dir) => {
    const hechas: Comprobacion[] = [];
    for (const orden of e.comprobaciones) {
      const r = await comprobar(orden, dir, o.tiempoComprobacionMs ?? TIEMPO_COMPROBACION_MS);
      const resultado = r.pasa ? 'pasa' : (await pasabaAntes(o, e, orden, previo, commit, r.salida)) ? 'falla' : 'ya-fallaba';
      hechas.push({ orden, resultado, segundos: r.segundos, salida: r.salida });
      if (resultado === 'falla') break;
    }
    return hechas;
  });
}

const SIN_MEDIDA = 'No se pudo comprobar si las pruebas vigilan el cambio: ';

/** Si las pruebas vigilan lo que ha cambiado la tarea hasta `commit`. Que no se pueda medir nunca frena la tarea. */
async function medir(o: OpcionesDirector, e: EstadoDirector, commit: string): Promise<Medida | null> {
  if (commit === e.base) return null;
  const ultimas = e.piezas.filter((p) => p.estado === 'integrada').flatMap((p) => p.comprobaciones);
  const respaldo = e.comprobaciones.filter((orden) => ultimas.findLast((c) => c.orden === orden)?.resultado === 'pasa');
  try {
    return await (o.medir ?? medirPruebas)({ repo: e.copia, dependencias: e.repo, base: e.base, commit, carpeta: carpetaDe(o.home, e.id), respaldo });
  } catch (error) {
    o.avisar?.(SIN_MEDIDA + mensajeDe(error));
    return null;
  }
}

/**
 * Al cerrar la última pieza, mide las pruebas de toda la tarea: aún se está a tiempo de añadir las que falten. La pieza ya está
 * integrada: pase lo que pase aquí, solo se avisa. Con el candado puesto, para que nadie termine y borre la copia que se mide.
 */
async function medirAlCerrar(o: OpcionesDirector, id: string): Promise<void> {
  try {
    const cerradas = (x: EstadoDirector): boolean => x.fase === 'en-curso' && x.piezas.every(cerrada);
    if (!cerradas(leer(o.home, id))) return;
    await conCopia(o.home, id, async () => {
      const e = leer(o.home, id);
      if (!cerradas(e)) return;
      const medida = await medir(o, e, await copia.cabeza(e.copia));
      await mutar(o.home, id, (x) => {
        if (x.fase === 'en-curso') x.pruebas = medida;
      });
    });
  } catch (error) {
    o.avisar?.(SIN_MEDIDA + mensajeDe(error));
  }
}

/** Vacía la copia de lo que haya sin integrar, dejando antes un respaldo en la carpeta del director. */
async function vaciarCopia(o: OpcionesDirector, e: EstadoDirector, idPieza: string, commit = 'HEAD'): Promise<string | null> {
  const respaldo = await copia.guardarDescartado(e.copia, commit, path.join(carpetaDe(o.home, e.id), `descartado-${idPieza}-${Date.now()}.diff`));
  await copia.descartarCambios(e.copia, commit);
  return respaldo;
}

async function trae(dir: string, desde: string, hasta: string, archivos: readonly string[]): Promise<boolean> {
  const cambiados = new Set(await copia.archivosEntre(dir, desde, hasta));
  return archivos.every((a) => cambiados.has(a));
}

/**
 * Integra una pieza ya revisada por la sesión: aplica su diff en la copia, ejecuta las comprobaciones y, si pasan, hace el
 * commit y pone en marcha las que dependían de ella. Si algo falla, los cambios quedan en la copia para corregirlos ahí y
 * volver a llamar. Una pieza `para-ti` se integra con lo que la sesión haya escrito en la copia.
 */
export async function aceptar(o: OpcionesDirector, id: string, idPieza: string, avisarRespaldo: (ruta: string) => void = () => {}, nota?: string): Promise<PiezaViva> {
  await conCopia(o.home, id, async () => {
    const e = leer(o.home, id);
    const p = piezaDe(e, idPieza);
    if (e.fase !== 'en-curso') throw new ErrorFabrica(`El director ${id} ya está ${e.fase}`);
    if (p.estado !== 'por-revisar' && p.estado !== 'con-fallos' && p.estado !== 'para-ti') {
      throw new ErrorFabrica(`La pieza ${idPieza} está «${p.estado}»: no hay nada que integrar`);
    }
    if (e.integrando !== null && e.integrando !== idPieza) {
      throw new ErrorFabrica(`La pieza ${e.integrando} está a medio integrar en la copia: corrígela y acéptala, o repítela, antes de seguir con ${idPieza}`);
    }
    const conDiff = p.estado === 'por-revisar';
    const cabeza = await copia.cabeza(e.copia);
    const previa = e.integrando === idPieza && e.previa !== null ? e.previa : cabeza;
    // La copia ya tiene el commit de esta pieza: hubo un corte justo después de hacerlo, o lo hizo la sesión al corregirla.
    // Con fallos y cambios encima, esos cambios son la corrección de la sesión: hay que integrarlos.
    // Sin revisar todavía, un commit de la sesión que no trae todos los archivos de la pieza es de otra cosa: falta aplicarla.
    const yaEnCommit = cabeza !== previa && (
      (cabeza === e.hecho && p.estado !== 'con-fallos')
      || ((await copia.limpio(e.copia)) && (!conDiff || (await trae(e.copia, previa, cabeza, p.archivos))))
    );
    if (yaEnCommit) {
      // Nada que preparar: se comprueba tal como está, si no quedaron marcas de conflicto en el commit.
      await copia.sinMarcas(e.copia, p.conflictos);
    } else if (conDiff) {
      if (p.rutaDiff === null) throw new ErrorFabrica(`La pieza ${idPieza} no tiene diff`);
      if (e.integrando === idPieza) {
        // Una aceptación anterior se cortó a medias (se cerró la sesión, se fue la luz): se empieza de cero.
        const respaldo = await vaciarCopia(o, e, idPieza);
        if (respaldo !== null) avisarRespaldo(respaldo);
      } else if (!(await copia.limpio(e.copia))) {
        throw new ErrorFabrica(`Hay cambios sin integrar en ${e.copia}: intégralos o descártalos antes de aceptar ${idPieza}`);
      }
    }
    await mutar(o.home, id, (x) => {
      x.integrando = idPieza;
      x.previa = previa;
    });

    const fallar = (motivo: string, conflictos: string[], comprobaciones: Comprobacion[]): Promise<void> =>
      mutar(o.home, id, (x) => {
        Object.assign(piezaDe(x, idPieza), { estado: 'con-fallos', motivo, conflictos, comprobaciones, avisada: false });
      });

    if (yaEnCommit) {
      // Sigue directo a las comprobaciones.
    } else if (conDiff) {
      let conflictos: string[];
      try {
        conflictos = await copia.aplicar(e.copia, p.rutaDiff as string);
      } catch (error) {
        await vaciarCopia(o, e, idPieza);
        await mutar(o.home, id, (x) => {
          x.integrando = x.previa = x.hecho = null;
        });
        throw new ErrorFabrica(`El diff de ${idPieza} no se puede aplicar: ${mensajeDe(error)}. Repite la pieza o hazla en ${e.copia}`, { cause: error });
      }
      if (conflictos.length > 0) return fallar(`choca con otra pieza ya integrada en: ${conflictos.join(', ')}`, conflictos, []);
    } else {
      try {
        await copia.prepararTodo(e.copia, p.conflictos);
      } catch (error) {
        if (p.estado === 'para-ti') {
          await mutar(o.home, id, (x) => {
            x.integrando = x.previa = x.hecho = null;
          });
        }
        throw error;
      }
    }

    const commit = await copia.preparar(e.copia, cabeza, `${PREFIJO[p.tipo]}: ${p.titulo}`);
    const comprobaciones = await comprobarTodo(o, e, previa, commit);
    const rota = comprobaciones.find((c) => c.resultado === 'falla');
    if (rota !== undefined) return fallar(`falla «${rota.orden}»`, [], comprobaciones);

    await mutar(o.home, id, (x) => {
      x.hecho = commit;
    });
    try {
      await copia.avanzarHasta(e.copia, cabeza, commit);
    } catch {
      return fallar('alguien hizo un commit en la copia mientras se comprobaba: vuelve a aceptarla', [], comprobaciones);
    }
    await mutar(o.home, id, async (x) => {
      const y = piezaDe(x, idPieza);
      const ia = y.intentos.at(-1)?.ia ?? null;
      if (conDiff) {
        y.autor = ia;
        // Con nota, la pieza entra pero la sesión arregla algo en la copia: no llegó bien del todo.
        await valorar(o, y, nota === undefined || limpiarTexto(nota) === '' ? 'aplicado' : 'corregido', nota);
      } else if (y.estado === 'con-fallos' && y.rutaDiff !== null) {
        y.autor = `${ia ?? 'equipo'} + sesión`;
        await valorar(o, y, 'corregido', nota);
      } else {
        y.autor = 'sesión';
        await valorar(o, y, 'descartado', nota);
      }
      Object.assign(y, { estado: 'integrada', commit, conflictos: [], comprobaciones });
      delete y.motivo;
      x.integrando = x.previa = x.hecho = null;
    });
  });
  await avanzar(o, id);
  await medirAlCerrar(o, id);
  return piezaDe(leer(o.home, id), idPieza);
}

export interface Soltada {
  /** Dónde queda el respaldo de lo que se quitó de la copia. */
  respaldo: string | null;
  /** Archivos de la pieza que siguen en la copia porque entraron en un commit de la sesión. */
  quedan: string[];
  /** Lo demás que entró en esos commits: puede ser de la pieza o de otra cosa. */
  otros: string[];
  /** La copia tiene cambios sin integrar que no se sabe de qué pieza son: se dejan como están. */
  sueltos: boolean;
}

/** Deshace en la copia lo que haya de una pieza sin integrar. `validar` lanza si no se puede, antes de tocar nada. */
async function soltar(o: OpcionesDirector, id: string, idPieza: string, cambiar: (p: PiezaViva) => Promise<void>, validar: (p: PiezaViva) => void = () => {}): Promise<Soltada> {
  let respaldo: string | null = null;
  let quedan: string[] = [];
  let otros: string[] = [];
  let sueltos = false;
  await conCopia(o.home, id, async () => {
    const e = leer(o.home, id);
    if (e.fase !== 'en-curso') throw new ErrorFabrica(`El director ${id} ya está ${e.fase}`);
    const actual = piezaDe(e, idPieza);
    const { estado } = actual;
    if (estado === 'integrada' || estado === 'descartada' || estado === 'en-curso') {
      throw new ErrorFabrica(`La pieza ${idPieza} está «${estado}»: no se puede cambiar`);
    }
    validar(actual);
    if (e.integrando === idPieza) {
      // Solo se deshace el commit que hizo el director; los de la sesión pueden ser de otra cosa.
      const suyo = e.hecho !== null && e.hecho !== e.previa && (await copia.cabeza(e.copia)) === e.hecho;
      respaldo = await vaciarCopia(o, e, idPieza, suyo && e.previa !== null ? e.previa : 'HEAD');
      // Un `git commit` de la sesión arrastra lo que estaba preparado, también lo de esta pieza.
      const entraron = e.previa === null ? [] : await copia.archivosEntre(e.copia, e.previa, 'HEAD');
      quedan = entraron.filter((a) => actual.archivos.includes(a));
      otros = entraron.filter((a) => !actual.archivos.includes(a));
    } else if (e.integrando === null && estado === 'para-ti') {
      sueltos = !(await copia.limpio(e.copia));
    }
    await mutar(o.home, id, async (x) => {
      const p = piezaDe(x, idPieza);
      await cambiar(p);
      Object.assign(p, { rutaDiff: null, archivos: [], alertas: [], conflictos: [], comprobaciones: [], avisada: false });
      if (x.integrando === idPieza) x.integrando = x.previa = x.hecho = null;
    });
  });
  await avanzar(o, id);
  await medirAlCerrar(o, id);
  return { respaldo, quedan, otros, sueltos };
}

/** Devuelve una pieza al equipo explicando qué estuvo mal. Si lo entregado no valía, el siguiente intento la trata como más difícil. */
export function repetir(o: OpcionesDirector, id: string, idPieza: string, nota: string, ia?: PiezaViva['ia']): Promise<Soltada> {
  const conTope = (p: PiezaViva): void => {
    if (p.intentos.length >= MAX_INTENTOS) {
      throw new ErrorFabrica(`${idPieza} ya se encargó ${p.intentos.length} veces: hazla tú en la copia y acéptala`);
    }
  };
  return soltar(o, id, idPieza, async (p) => {
    // Sin nada que revisar (cuota, tiempo, un corte), la nota habla del intento y no del código: no sirve a otros encargos.
    await valorar(o, p, 'descartado', p.rutaDiff === null ? undefined : nota);
    // Chocar con otra pieza ya integrada no dice que esta sea difícil.
    if (p.rutaDiff !== null && p.conflictos.length === 0) p.dificultad = masDificil(p.dificultad);
    p.notas.push(nota);
    p.quien = 'equipo';
    p.estado = 'esperando';
    if (ia !== undefined) p.ia = ia;
    delete p.motivo;
  }, conTope);
}

/** Quita del plan una pieza que ya no hace falta; las que dependían de ella siguen. */
export function descartar(o: OpcionesDirector, id: string, idPieza: string, motivo: string): Promise<Soltada> {
  return soltar(o, id, idPieza, async (p) => {
    await valorar(o, p, 'descartado');
    p.estado = 'descartada';
    p.motivo = motivo;
  });
}

// ---------------------------------------------------------------------------------------------
// Terminar

export interface Revision {
  id: string;
  hallazgos: number;
  estaciones: number;
}

async function leerRevision(home: string, id: string, dir: string): Promise<Revision> {
  const r = ejecutor.estado(id, home);
  if (path.basename(path.dirname(r.dir)) !== (await nombreRepo(dir))) throw new ErrorFabrica(`La revisión ${id} es de otra carpeta: pásala desde ${dir}`);
  if (r.fase !== 'terminado') throw new ErrorFabrica(`La revisión ${id} está «${r.fase}»: espera a que termine`);
  return { id, hallazgos: hallazgosDe(r, hallazgosGuardados(r.dir)).length, estaciones: r.estaciones.filter((x) => x.estado === 'ok').length };
}

const ETIQUETA_IA: Readonly<Record<string, string>> = { codex: 'Codex', antigravity: 'Antigravity' };
const nombrar = (autor: string | null): string => (autor ?? '-').replace(/codex|antigravity/gu, (ia) => ETIQUETA_IA[ia] ?? ia);
const duracion = (s: number): string => (s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);
const celda = (t: string): string => t.replace(/[\r\n|]+/gu, ' ').trim();

/** El resumen que ve la persona: quién hizo qué, qué falló y cuánto costó. */
export function resumir(e: EstadoDirector, datos: { rama: string | null; avance: number; revision: Revision | null; archivos: number }): string {
  const intentos = e.piezas.flatMap((p) => p.intentos);
  const tokens = intentos.reduce((n, i) => n + (i.tokens ?? 0) + i.relevos.reduce((m, r) => m + (r.tokens ?? 0), 0), 0);
  const l = [`# ${e.tarea}`, ''];
  if (datos.rama !== null) l.push(`Rama lista en tu repo: \`${datos.rama}\` (${datos.archivos} archivos). No se ha subido ni fusionado nada.`, '');
  l.push('| Pieza | La hizo | Encargos | Resultado |', '| --- | --- | --- | --- |');
  for (const p of e.piezas) {
    l.push(`| ${celda(p.titulo)} | ${nombrar(p.autor)} | ${p.intentos.length} | ${p.estado === 'integrada' ? 'integrada' : `descartada: ${celda(p.motivo ?? '')}`} |`);
  }
  const tropiezos = e.piezas.flatMap((p) => [
    ...p.intentos.flatMap((i) => [
      ...i.relevos.map((r) => `${p.titulo}: ${nombrar(r.ia)} no entregó (${r.motivo})`),
      ...(i.estado === 'ok' ? [] : [`${p.titulo}: ${i.ia === null ? 'ninguna IA pudo empezar' : `${nombrar(i.ia)} terminó «${i.estado}»`}${i.motivo === undefined ? '' : ` (${i.motivo})`}`]),
    ]),
    ...p.notas.map((n) => `${p.titulo}: se devolvió porque ${n}`),
  ]);
  if (tropiezos.length > 0) l.push('', 'Qué falló por el camino:', ...tropiezos.map((t) => `- ${celda(t).slice(0, 400)}`));

  l.push('', 'Comprobaciones:');
  const ultimas = e.piezas.filter((p) => p.estado === 'integrada').at(-1)?.comprobaciones ?? [];
  if (e.comprobaciones.length === 0) l.push('- Ninguna: no se definieron y nada se probó de forma automática.');
  for (const orden of e.comprobaciones) {
    const c = ultimas.find((x) => x.orden === orden);
    l.push(`- \`${orden}\`: ${c === undefined ? 'no se ejecutó' : c.resultado === 'pasa' ? 'pasa' : 'falla, y ya fallaba antes de empezar: no demuestra que esté bien'}`);
  }
  l.push(
    datos.revision === null
      ? '- Revisión entre IA: no se pasó.'
      : `- Revisión entre IA: ${datos.revision.estaciones} estaciones, ${datos.revision.hallazgos} hallazgos (${datos.revision.id}).`,
  );
  const medida = e.pruebas === null ? [] : lineasDeMedida(e.pruebas);
  if (medida.length > 0) l.push('', 'Si las pruebas vigilan el cambio:', ...medida.map((t) => (t.startsWith('- ') ? `  ${t}` : `- ${t}`)));
  l.push('', `Coste: ${intentos.length} encargos, ${tokens.toLocaleString('es')} tokens de Codex y Antigravity (sin contar los de esta sesión), ${duracion((Date.parse(e.fin ?? new Date().toISOString()) - Date.parse(e.inicio)) / 1000)} en total.`);
  if (datos.avance > 0) l.push('', `Aviso: \`${e.ramaPartida ?? 'HEAD'}\` avanzó ${datos.avance} commits mientras tanto; puede haber que actualizar la rama.`);
  return `${l.join('\n')}\n`;
}

/**
 * Cierra el director: repite las comprobaciones si hay commits nuevos (por ejemplo, tras corregir la revisión), lleva la
 * rama al repo de la persona, sin tocar su rama ni sus archivos, y escribe `resumen.md`. No sube nada.
 */
export async function terminar(o: OpcionesDirector, id: string, idRevision?: string): Promise<{ rama: string | null; resumen: string; ruta: string; conservada: string | null }> {
  return conCopia(o.home, id, async () => {
    const e = leer(o.home, id);
    if (e.fase !== 'en-curso') throw new ErrorFabrica(`El director ${id} ya está ${e.fase}`);
    const abiertas = e.piezas.filter((p) => !cerrada(p));
    if (abiertas.length > 0) throw new ErrorFabrica(`Faltan piezas por cerrar: ${abiertas.map((p) => `${p.id} (${p.estado})`).join(', ')}`);
    if (!(await copia.limpio(e.copia))) throw new ErrorFabrica(`Hay cambios sin commit en ${e.copia}: haz commit ahí antes de terminar`);
    const revision = idRevision === undefined ? null : await leerRevision(o.home, idRevision, e.copia);
    const cabeza = await copia.cabeza(e.copia);
    const integradas = e.piezas.filter((p) => p.estado === 'integrada');
    const ultima = integradas.at(-1);
    if (cabeza !== e.base && ultima !== undefined && !integradas.some((p) => p.commit === cabeza)) {
      const comprobaciones = await comprobarTodo(o, e, e.base, cabeza);
      const rota = comprobaciones.find((c) => c.resultado === 'falla');
      if (rota !== undefined) throw new ErrorFabrica(`Con los últimos commits falla «${rota.orden}»:\n${rota.salida.slice(-3000)}`);
      ultima.comprobaciones = comprobaciones;
    } else if (ultima !== undefined) {
      // La última en integrarse puede no ser la última del plan: sus comprobaciones son las que cubren todo.
      ultima.comprobaciones = integradas.find((p) => p.commit === cabeza)?.comprobaciones ?? ultima.comprobaciones;
    }
    // Con commits nuevos desde que se midió, el resultado de antes ya no vale.
    if (e.pruebas?.commit !== cabeza) e.pruebas = await medir(o, e, cabeza);
    if ((await copia.cabeza(e.copia)) !== cabeza) throw new ErrorFabrica(`Alguien hizo un commit en ${e.copia} mientras se comprobaba: vuelve a terminar`);
    const rama = cabeza === e.base ? null : await copia.traerRama(e.repo, e.copia, e.rama);
    e.fin = new Date().toISOString();
    const resumen = resumir(e, {
      rama,
      avance: await copia.avanceDesde(e.repo, e.base, e.ramaPartida),
      revision,
      archivos: rama === null ? 0 : (await copia.archivosEntre(e.copia, e.base, cabeza)).length,
    });
    const ruta = path.join(carpetaDe(o.home, id), 'resumen.md');
    await escribirReemplazando(ruta, resumen);
    await mutar(o.home, id, (x) => {
      x.fase = 'terminado';
      x.fin = e.fin;
      x.pruebas = e.pruebas;
      if (rama !== null) x.rama = rama;
    });
    await borrarPruebas(o, id);
    // Lo que se haya escrito en la copia mientras tanto no está en la rama: no se tira.
    const entregada = await copia.sinRestos(e.copia, cabeza, false).catch(() => false);
    if (entregada) await copia.borrarCarpeta(e.copia).catch(() => {});
    return { rama, resumen, ruta, conservada: entregada ? null : e.copia };
  });
}

/** Para las piezas en curso y deja el estado para consultarlo. Conserva la copia si tiene algún trabajo, integrado o no. */
export async function cancelar(o: OpcionesDirector, id: string): Promise<string | null> {
  const e = await mutar(o.home, id, (x) => {
    if (x.fase !== 'en-curso') throw new ErrorFabrica(`El director ${id} ya está ${x.fase}`);
    x.fase = 'cancelado';
    x.fin = new Date().toISOString();
    return x;
  });
  if (e.integrando !== null || e.piezas.some((p) => p.estado === 'integrada')) return e.copia;
  if ((await lstat(e.copia).catch(() => null)) === null) return null;
  // Lo que la sesión haya escrito sin aceptarlo también es trabajo. Ante la duda (otra orden la usa, git falla), se queda.
  const vacia = await conCopia(o.home, id, async () => {
    const intacta = await copia.sinRestos(e.copia, e.base, true);
    if (intacta) await copia.borrarCarpeta(e.copia);
    await borrarPruebas(o, id);
    return intacta;
  }).catch(() => false);
  return vacia ? null : e.copia;
}
