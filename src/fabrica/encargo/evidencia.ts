import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import { calidadTexto, compararPorCalidad, compararPorCosteExacto, mismoCandidato, UMBRALES } from '../decision.js';
import { ErrorFabrica } from '../errores.js';
import { cuantil05, MAX_BYTES, MAX_PARAMETRO, sumarBeta } from '../evidencia.js';
import { leerCriterio } from '../preferencias.js';
import { carpetaPropia, escribirReemplazando, lstatSiExiste } from '../rastro.js';
import { ErrorCandadoOcupado, tomarCandadoArchivo } from './candado.js';
import type { EstadoEncargo, IAEncargo, InformeEncargo } from './ejecutar.js';
import { conEsfuerzo, DIFICULTADES, esfuerzoDe, familiaDe, grupoDelTipo, mismoModelo, moverEsfuerzo, TIPOS_ENCARGO, type Dificultad, type TipoEncargo } from './reparto.js';

const ARCHIVO = 'evidencia-encargos.json';
const MIN_OBSERVACIONES = 3;
const MAX_OBSERVACIONES = 200;
const MAX_FILAS = 50;
const CADUCIDAD_CANDADO_MS = 5 * 60_000;
const PERIODO_EXPLORACION = 4;
const IAS = ['codex', 'antigravity'] as const;

export const ResultadoValoracion = z.enum(['aplicado', 'corregido', 'descartado']);
export type ResultadoValoracion = z.infer<typeof ResultadoValoracion>;

const Observacion = z.object({
  id: z.string().min(1),
  fecha: z.iso.datetime().optional(),
  valor: z.union([z.literal(0), z.literal(0.5), z.literal(1)]).nullable(),
  tokens: z.number().positive(),
  segundos: z.number().nonnegative(),
  /** Tipo de tarea; las observaciones anteriores no lo llevan y solo cuentan en el total del modelo. */
  tipo: z.enum(TIPOS_ENCARGO).optional().catch(undefined),
  /** Dificultad con la que se encargó; sin ella cuenta como normal. */
  dificultad: z.enum(DIFICULTADES).optional().catch(undefined),
  /** Terminó sin entregar nada que juzgar (tiempo, fallo, encargo inválido o sin cambios). */
  sinEntrega: z.literal(true).optional().catch(undefined),
});

const Clave = z.object({
  ia: z.enum(IAS),
  modelo: z.string().min(1),
  esfuerzo: z.string().min(1).nullable(),
});
type Clave = z.infer<typeof Clave>;

const Fila = Clave.extend({
  alfa: z.number().min(1).max(MAX_PARAMETRO),
  beta: z.number().min(1).max(MAX_PARAMETRO),
  observaciones: z.number().int().nonnegative(),
  pendientes: z.number().int().nonnegative().default(0),
  tokensMedios: z.number().nonnegative(),
  segundosMedios: z.number().nonnegative(),
  corte: z.iso.datetime().optional(),
  encargos: z.array(Observacion).min(1),
});

const Evidencia = z.object({
  version: z.literal(1),
  turnoExploracion: z.number().int().min(0).max(PERIODO_EXPLORACION - 1),
  fracasosSinMedida: z.object({
    codex: z.number().int().nonnegative(),
    antigravity: z.number().int().nonnegative(),
  }).default(() => ({ codex: 0, antigravity: 0 })),
  filas: z.array(Fila),
}).refine(({ filas }) => {
  const claves = new Set<string>();
  const ids = new Set<string>();
  for (const { ia, modelo, esfuerzo, encargos, observaciones, pendientes } of filas) {
    const clave = JSON.stringify([ia, modelo, esfuerzo]);
    if (claves.has(clave)) return false;
    claves.add(clave);
    const sinValorar = encargos.filter(({ valor }) => valor === null).length;
    if (sinValorar > pendientes || encargos.length - sinValorar > observaciones) return false;
    for (const { id } of encargos) {
      if (ids.has(id)) return false;
      ids.add(id);
    }
  }
  return true;
});
type Evidencia = z.infer<typeof Evidencia>;
type Fila = z.infer<typeof Fila>;

function recortarHistorial(fila: Fila): void {
  const expulsados = fila.encargos.splice(0, Math.max(0, fila.encargos.length - MAX_OBSERVACIONES));
  for (const { fecha } of expulsados) {
    if (fecha !== undefined && (fila.corte === undefined || fecha > fila.corte)) fila.corte = fecha;
  }
  // También corrige los pendientes expulsados por versiones anteriores.
  fila.pendientes = fila.encargos.filter(({ valor }) => valor === null).length;
}

function serializarRecortando(evidencia: Evidencia): string {
  const filas = evidencia.filas.map((fila) => ({
    fila,
    fecha: fila.encargos.reduce((ultima, { fecha }) => fecha !== undefined && fecha > ultima ? fecha : ultima, ''),
  }));
  filas.sort((a, b) => a.fila.observaciones - b.fila.observaciones || a.fecha.localeCompare(b.fecha));
  const expulsar = () => {
    const siguiente = filas.shift();
    if (siguiente !== undefined) evidencia.filas.splice(evidencia.filas.indexOf(siguiente.fila), 1);
  };
  while (evidencia.filas.length > MAX_FILAS) expulsar();
  let texto = `${JSON.stringify(evidencia)}\n`;
  while (Buffer.byteLength(texto) > MAX_BYTES) {
    expulsar();
    texto = `${JSON.stringify(evidencia)}\n`;
  }
  return texto;
}

async function leerEvidencia(home: string): Promise<Evidencia> {
  const vacia: Evidencia = { version: 1, turnoExploracion: 0, fracasosSinMedida: { codex: 0, antigravity: 0 }, filas: [] };
  const nexakit = path.join(home, '.nexakit');
  const fabrica = path.join(nexakit, 'fabrica');
  for (const carpeta of [nexakit, fabrica]) {
    const info = await lstatSiExiste(carpeta);
    if (info === null) return vacia;
    if (!info.isDirectory()) throw new ErrorFabrica(`La evidencia de encargos requiere una carpeta real en ${carpeta}`);
  }
  const ruta = path.join(fabrica, ARCHIVO);
  const info = await lstatSiExiste(ruta);
  if (info === null) return vacia;
  if (!info.isFile() || info.nlink > 1) throw new ErrorFabrica('La evidencia de encargos debe ser un archivo normal sin enlaces');
  const archivo = await open(ruta, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const abierto = await archivo.stat();
    if (!abierto.isFile() || abierto.nlink > 1) throw new ErrorFabrica('La evidencia de encargos debe ser un archivo normal sin enlaces');
    if (abierto.size > MAX_BYTES) throw new ErrorFabrica('La evidencia de encargos supera 1 MiB');
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    let longitud = 0;
    while (longitud < bytes.length) {
      const { bytesRead } = await archivo.read(bytes, longitud, bytes.length - longitud, null);
      if (bytesRead === 0) break;
      longitud += bytesRead;
    }
    if (longitud > MAX_BYTES) throw new ErrorFabrica('La evidencia de encargos supera 1 MiB');
    const contenido = bytes.toString('utf8', 0, longitud);
    let datos: unknown;
    try {
      datos = JSON.parse(contenido);
    } catch {
      throw new ErrorFabrica('El formato de la evidencia de encargos no es válido');
    }
    const evidencia = Evidencia.safeParse(datos);
    if (!evidencia.success) throw new ErrorFabrica('El formato de la evidencia de encargos no es válido');
    for (const fila of evidencia.data.filas) recortarHistorial(fila);
    return evidencia.data;
  } finally {
    await archivo.close();
  }
}

/** Serializa las actualizaciones de CLI, MCP y encargos, incluso entre procesos. */
async function actualizarEvidencia<T>(home: string, cambiar: (evidencia: Evidencia) => { valor: T; guardar: boolean }): Promise<T> {
  const nexakit = path.join(home, '.nexakit');
  const fabrica = path.join(nexakit, 'fabrica');
  await carpetaPropia(nexakit, 'La evidencia de encargos');
  await carpetaPropia(fabrica, 'La evidencia de encargos');
  const rutaCandado = path.join(fabrica, '.candado-evidencia-encargos');
  const limite = Date.now() + 5_000;
  for (;;) {
    const candado = await tomarCandadoArchivo(rutaCandado, { caducidadMs: CADUCIDAD_CANDADO_MS }).catch((error: unknown) => {
      if (!(error instanceof ErrorCandadoOcupado)) throw error;
      if (Date.now() >= limite) throw new ErrorFabrica('La evidencia de encargos está ocupada; vuelve a intentarlo');
      return null;
    });
    if (candado === null) {
      await setTimeout(25);
      continue;
    }
    try {
      const evidencia = await leerEvidencia(home);
      const { valor, guardar } = cambiar(evidencia);
      if (guardar) {
        const texto = serializarRecortando(evidencia);
        await escribirReemplazando(path.join(fabrica, ARCHIVO), texto, async () => {
          await candado.renovar();
          if (!candado.vigente()) throw new ErrorFabrica('Caducó el candado de evidencia de encargos; vuelve a intentarlo');
        });
      }
      return valor;
    } finally {
      await candado.liberar();
    }
  }
}

const VALORES = { aplicado: 1, corregido: 0.5, descartado: 0 } as const;
const FRACASOS = new Set<EstadoEncargo>(['invalido', 'fallido', 'tiempo-agotado']);

/** Actualiza los acumulados con la diferencia respecto de la valoración anterior. */
function anotar(evidencia: Evidencia, clave: Clave, medida: z.infer<typeof Observacion>, automatica: boolean): boolean {
  const anterior = evidencia.filas.find((fila) => fila.encargos.some(({ id }) => id === medida.id));
  const fila = evidencia.filas.find((f) => mismoCandidato(f, clave));
  if (anterior !== undefined && anterior !== fila) throw new ErrorFabrica('El informe no coincide con la IA, modelo o esfuerzo ya registrados');
  const indice = fila?.encargos.findIndex(({ id }) => id === medida.id) ?? -1;
  const previa = fila?.encargos[indice];
  if (previa !== undefined && (automatica || previa.valor === medida.valor)) return false;
  if (!automatica && previa === undefined && fila?.corte !== undefined &&
      medida.fecha !== undefined && medida.fecha <= fila.corte) {
    throw new ErrorFabrica('El encargo ya no está en el historial de valoraciones de este modelo');
  }

  const nuevasValoradas = Number(medida.valor !== null && (previa === undefined || previa.valor === null));
  const aciertos = (medida.valor ?? 0) - (previa?.valor ?? 0);
  const observaciones = (fila?.observaciones ?? 0) + nuevasValoradas;
  const media = (anterior: number, valor: number): number =>
    nuevasValoradas === 0 ? anterior : anterior + (valor - anterior) / observaciones;
  const encargos = [...(fila?.encargos ?? [])];
  if (previa === undefined) encargos.push(medida);
  else encargos[indice] = { ...previa, fecha: previa.fecha ?? medida.fecha, tipo: previa.tipo ?? medida.tipo, dificultad: previa.dificultad ?? medida.dificultad, valor: medida.valor };
  const actualizada: Fila = {
    ...clave,
    ...sumarBeta(fila, aciertos, nuevasValoradas - aciertos),
    observaciones,
    pendientes: 0,
    tokensMedios: media(fila?.tokensMedios ?? 0, previa?.tokens ?? medida.tokens),
    segundosMedios: media(fila?.segundosMedios ?? 0, previa?.segundos ?? medida.segundos),
    corte: fila?.corte,
    encargos,
  };
  recortarHistorial(actualizada);
  if (fila === undefined) evidencia.filas.push(actualizada);
  else evidencia.filas[evidencia.filas.indexOf(fila)] = actualizada;
  return true;
}

function datosDeObservacion(informe: InformeEncargo, valor: z.infer<typeof Observacion>['valor']) {
  const clave = Clave.safeParse(informe);
  const fecha = Observacion.shape.fecha.safeParse(informe.fecha);
  const medida = Observacion.safeParse({ id: informe.id, fecha: fecha.data, valor, tokens: informe.tokens?.total, segundos: informe.segundos, tipo: informe.tipo, dificultad: informe.dificultad, ...(informe.estado === 'ok' ? {} : { sinEntrega: true }) });
  return clave.success && medida.success ? { clave: clave.data, medida: medida.data } : null;
}

export async function registrarValoracion(home: string, informe: InformeEncargo, resultado: ResultadoValoracion): Promise<boolean> {
  const soloDescartado = FRACASOS.has(informe.estado) || informe.estado === 'sin-cambios';
  if (soloDescartado && resultado !== 'descartado') {
    throw new ErrorFabrica('Un encargo inválido, fallido, con tiempo agotado o sin cambios solo admite la valoración «descartado»');
  }
  if (informe.estado === 'cancelado') return false;
  if (informe.estado !== 'ok' && !soloDescartado) throw new ErrorFabrica('El estado del informe del encargo no es válido');
  const datos = datosDeObservacion(informe, VALORES[resultado]);
  if (datos === null) return false;
  return actualizarEvidencia(home, (evidencia) => ({
    valor: true,
    guardar: anotar(evidencia, datos.clave, datos.medida, false),
  }));
}

export async function registrarEjecucion(home: string, informe: InformeEncargo, avanzarExploracion: boolean): Promise<void> {
  if (informe.estado === 'cancelado') return;
  const fracaso = FRACASOS.has(informe.estado);
  const datos = datosDeObservacion(informe, fracaso ? 0 : null);
  const fracasoSinMedida = fracaso && datos === null ? informe.ia : null;
  if (datos === null && !avanzarExploracion && fracasoSinMedida === null) return;
  await actualizarEvidencia(home, (evidencia) => {
    if (avanzarExploracion) evidencia.turnoExploracion = (evidencia.turnoExploracion + 1) % PERIODO_EXPLORACION;
    if (fracasoSinMedida !== null) evidencia.fracasosSinMedida[fracasoSinMedida] += 1;
    const anotado = datos !== null && anotar(evidencia, datos.clave, datos.medida, true);
    return { valor: undefined, guardar: avanzarExploracion || anotado || fracasoSinMedida !== null };
  });
}

export async function hayEvidenciaDeEncargos(home: string, disponibles: readonly IAEncargo[]): Promise<boolean> {
  const evidencia = await leerEvidencia(home);
  return disponibles.some((ia) => totalDeIA(evidencia, ia) >= MIN_OBSERVACIONES);
}

function totalDeIA({ filas, fracasosSinMedida }: Evidencia, ia: IAEncargo): number {
  return filas.reduce((total, fila) => total + (fila.ia === ia ? fila.observaciones + fila.pendientes : 0), fracasosSinMedida[ia]);
}

/** Lo que pesa, al juzgar un modelo, un encargo que dice menos de esta tarea: de otro grupo, de otra dificultad o ya fuera del historial. */
const PESO_AJENO = 0.5;

interface Resultados {
  alfa: number;
  beta: number;
  observaciones: number;
  /** Encargos del mismo grupo de tareas. */
  propios: number;
  /** Cuántos terminaron sin entregar nada y lo que suman en `beta`. */
  sinEntrega: number;
  betaSinEntrega: number;
  tokensMedios: number;
}

/**
 * Resultados de un modelo para una tarea. Los encargos de otros grupos cuentan la mitad y los de antes de anotar el tipo,
 * enteros; de los que ya no caben en el historial no se sabe el grupo: la mitad también. Un acierto en algo más fácil y un
 * fallo en algo más difícil también cuentan la mitad. Son pesos y no un corte: un acierto más nunca hace bajar a un modelo.
 */
function resultadosDe(fila: Fila, tipo: TipoEncargo | undefined, dificultad: Dificultad): Resultados {
  const { observaciones, tokensMedios } = fila;
  let { alfa, beta } = fila;
  let propios = 0;
  let sinEntrega = 0;
  let betaSinEntrega = 0;
  if (tipo !== undefined) {
    const valores = fila.encargos.flatMap(({ valor }) => valor ?? []);
    const aciertos = valores.reduce<number>((suma, valor) => suma + valor, 0);
    alfa -= (1 - PESO_AJENO) * Math.max(0, fila.alfa - 1 - aciertos);
    beta -= (1 - PESO_AJENO) * Math.max(0, fila.beta - 1 - (valores.length - aciertos));
    for (const o of fila.encargos) {
      if (o.valor === null) continue;
      const deOtroGrupo = o.tipo !== undefined && grupoDelTipo(o.tipo) !== grupoDelTipo(tipo);
      if (o.tipo !== undefined && !deOtroGrupo) propios += 1;
      const peso = deOtroGrupo ? PESO_AJENO : 1;
      const distancia = DIFICULTADES.indexOf(o.dificultad ?? 'normal') - DIFICULTADES.indexOf(dificultad);
      alfa -= (1 - peso * (distancia < 0 ? PESO_AJENO : 1)) * o.valor;
      const pesoFallo = peso * (distancia > 0 ? PESO_AJENO : 1);
      beta -= (1 - pesoFallo) * (1 - o.valor);
      if (o.sinEntrega === true) {
        sinEntrega += 1;
        betaSinEntrega += pesoFallo * (1 - o.valor);
      }
    }
  }
  return { alfa: Math.max(1, alfa), beta: Math.max(1, beta), observaciones, propios, sinEntrega, betaSinEntrega, tokensMedios };
}

function sumar(lista: readonly Resultados[]): Resultados {
  const total: Resultados = { alfa: 1, beta: 1, observaciones: 0, propios: 0, sinEntrega: 0, betaSinEntrega: 0, tokensMedios: 0 };
  let tokens = 0;
  for (const r of lista) {
    total.alfa += r.alfa - 1;
    total.beta += r.beta - 1;
    total.observaciones += r.observaciones;
    total.propios += r.propios;
    total.sinEntrega += r.sinEntrega;
    total.betaSinEntrega += r.betaSinEntrega;
    tokens += r.tokensMedios * r.observaciones;
  }
  if (total.observaciones > 0) total.tokensMedios = tokens / total.observaciones;
  return total;
}

const fiable = (r: Resultados): boolean => r.observaciones >= MIN_OBSERVACIONES;

/** Lo que decide la evidencia. `explicar` recibe el candidato tal como quedó en el catálogo vivo: versión y esfuerzo reales. */
export interface Decision<T> {
  eleccion: T;
  explicar: (usado: T) => string;
}

interface DecisionConTurno<T> {
  eleccion: T | null;
  explicar?: Decision<T>['explicar'];
  avanzarExploracion: boolean;
  exploracion?: true;
  /** Al probar una familia nueva: lo que se elegiría sin la prueba, por si el catálogo vivo no la trae. `null` si no hay nada medido. */
  respaldo?: Decision<T> | null;
}

/**
 * Elige con la evidencia de encargos valorados entre `candidatos`, que ya traen el esfuerzo que pide la tarea.
 *
 * - El modelo se juzga por todos los encargos de su familia, sea cual sea la versión y el esfuerzo, menos los de las
 *   versiones y esfuerzos con más encargos sin valorar que valorados. `riesgo` fija la calidad
 *   que debe alcanzar con el criterio `barato` (bajo 0,6, medio 0,75, alto 0,85); si ninguno llega, gana el mejor.
 * - El esfuerzo es el del candidato: que solo se haya medido otro no obliga a usar ese otro. Sube un nivel si lo entregado
 *   con el suyo falló más de lo que acertó (agotar el tiempo no cuenta: pensar más tardaría más), y con `barato` baja a uno menor que ya alcance esa calidad, salvo en lo difícil.
 * - Uno de cada cuatro turnos prueba lo que la tabla pone primero en una IA y aún tiene pocos encargos, para que un modelo
 *   nuevo pueda ganarse el sitio. En lo difícil no se hacen pruebas.
 */
export async function elegirConEvidencia<T extends Clave>(
  home: string,
  candidatos: readonly T[],
  normales: readonly T[],
  riesgo: keyof typeof UMBRALES = 'bajo',
  tipo?: TipoEncargo,
  dificultad: Dificultad = 'normal',
): Promise<DecisionConTurno<T>> {
  const criterio = await leerCriterio(home);
  const evidencia = await leerEvidencia(home);
  const { filas, turnoExploracion, fracasosSinMedida } = evidencia;
  const deFamilia = (c: Clave): Fila[] => filas.filter((f) => familiaDe(f) === familiaDe(c));
  const pocoProbada = (ia: IAEncargo): boolean => totalDeIA(evidencia, ia) < MIN_OBSERVACIONES;
  /** La IA entrega, pero esa familia apenas se ha usado. */
  const nueva = (c: T): boolean => {
    const fallos = filas.reduce((n, f) => n + (f.ia === c.ia ? f.encargos.filter((o) => o.sinEntrega === true).length : 0), fracasosSinMedida[c.ia]);
    return deFamilia(c).reduce((n, f) => n + f.observaciones + f.pendientes, 0) < MIN_OBSERVACIONES &&
      fallos < Math.max(MIN_OBSERVACIONES, totalDeIA(evidencia, c.ia) - fallos);
  };
  const explorable = dificultad === 'dificil' ? undefined : (normales.find(({ ia }) => pocoProbada(ia)) ?? normales.find(nueva));
  const avanzarExploracion = explorable !== undefined && candidatos.some(({ ia }) => !pocoProbada(ia));
  const familias = new Set<string>();
  const medidos = candidatos.flatMap((pedido) => {
    const familia = familiaDe(pedido);
    if (familias.has(familia)) return [];
    familias.add(familia);
    const suyas = deFamilia(pedido).filter((f) => f.pendientes <= f.observaciones);
    const total = sumar(suyas.map((f) => resultadosDe(f, tipo, dificultad)));
    if (!fiable(total)) return [];
    const con = (esfuerzo: string): Resultados => sumar(suyas.filter((f) => esfuerzoDe(f) === esfuerzo).map((f) => resultadosDe(f, tipo, dificultad)));
    const { esfuerzo, nota } = ajustarEsfuerzo(esfuerzoDe(pedido), con, criterio === 'barato' && dificultad !== 'dificil' ? UMBRALES[riesgo] : null);
    const propio = esfuerzo === null ? total : con(esfuerzo);
    return [{
      candidato: esfuerzo === esfuerzoDe(pedido) || esfuerzo === null ? pedido : conEsfuerzo(pedido, esfuerzo),
      // El coste es el de ese esfuerzo si se conoce; si no, el de la familia.
      fila: { tokensMedios: (fiable(propio) ? propio : total).tokensMedios },
      total,
      calidad: cuantil05(total.alfa, total.beta),
      costeConocido: true,
      suyas,
      nota,
    }];
  });
  const baratos = criterio === 'barato' ? medidos.filter(({ calidad }) => calidad >= UMBRALES[riesgo]) : [];
  const mejor = baratos.length > 0 ? baratos.sort(compararPorCosteExacto)[0] : medidos.sort(compararPorCalidad)[0];
  const decision = mejor === undefined ? null : {
    eleccion: mejor.candidato,
    explicar: (usado: T): string => {
      const { candidato, calidad, total, nota, suyas } = mejor;
      const [pedido, real] = [esfuerzoDe(candidato), esfuerzoDe(usado)];
      return `Elección: por tus encargos anteriores, ${[usado.ia, usado.modelo, usado.esfuerzo].filter(Boolean).join(' ')} (${[
        `${total.observaciones} encargos valorados${tipo !== undefined && total.propios > 0 ? `, ${total.propios} de ${grupoDelTipo(tipo)}` : ''}, calidad estimada ≥ ${calidadTexto(calidad)}`,
        `criterio global: ${criterio}`,
        ...nota,
        ...(pedido === real ? [] : [`${pedido} no está en su catálogo`]),
        ...(suyas.some((f) => !mismoModelo(f, usado)) ? ['cuenta también otras versiones del modelo'] : []),
      ].join('; ')})`;
    },
  };
  if (avanzarExploracion && turnoExploracion === PERIODO_EXPLORACION - 1) {
    const deIA = pocoProbada(explorable.ia);
    return {
      eleccion: explorable,
      explicar: (usado) => `Elección: se prueba ${deIA ? usado.ia : usado.modelo} a propósito porque aún tiene pocos encargos valorados`,
      avanzarExploracion,
      exploracion: true,
      ...(deIA ? {} : { respaldo: decision }),
    };
  }
  return { ...(decision ?? { eleccion: null }), avanzarExploracion };
}

/** `umbral`: calidad con la que vale un esfuerzo menor que el pedido, o `null` si no se busca. */
function ajustarEsfuerzo(pedido: string | null, con: (esfuerzo: string) => Resultados, umbral: number | null): { esfuerzo: string | null; nota: string[] } {
  if (pedido === null) return { esfuerzo: null, nota: [] };
  const flojo = (e: string): boolean => {
    const r = con(e);
    return r.observaciones - r.sinEntrega >= MIN_OBSERVACIONES && r.alfa < r.beta - r.betaSinEntrega;
  };
  let esfuerzo = pedido;
  while (flojo(esfuerzo) && moverEsfuerzo(esfuerzo, 1) !== esfuerzo) esfuerzo = moverEsfuerzo(esfuerzo, 1);
  if (esfuerzo !== pedido) return { esfuerzo, nota: [`con ${pedido} falló más de lo que acertó`] };
  if (umbral !== null) {
    for (let e = moverEsfuerzo(pedido, -1), antes = pedido; e !== antes; antes = e, e = moverEsfuerzo(e, -1)) {
      const r = con(e);
      if (fiable(r) && cuantil05(r.alfa, r.beta) >= umbral) esfuerzo = e;
    }
  }
  return { esfuerzo, nota: esfuerzo === pedido ? [] : [`${esfuerzo} ya demostró que basta`] };
}
