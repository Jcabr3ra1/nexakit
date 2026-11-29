import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import { calidadTexto, compararPorCalidad, compararPorCosteExacto, mismoCandidato, UMBRALES } from '../decision.js';
import { ErrorFabrica } from '../errores.js';
import { cuantil05, MAX_PARAMETRO, sumarBeta } from '../evidencia.js';
import { leerCriterio } from '../preferencias.js';
import { carpetaPropia, escribirReemplazando, lstatSiExiste } from '../rastro.js';
import { ErrorCandadoOcupado, tomarCandadoArchivo } from './candado.js';
import type { EstadoEncargo, IAEncargo, InformeEncargo } from './ejecutar.js';

const ARCHIVO = 'evidencia-encargos.json';
const MIN_OBSERVACIONES = 3;
const PERIODO_EXPLORACION = 4;
const IAS = ['codex', 'antigravity'] as const;

export const ResultadoValoracion = z.enum(['aplicado', 'corregido', 'descartado']);
export type ResultadoValoracion = z.infer<typeof ResultadoValoracion>;

const Observacion = z.object({
  id: z.string().min(1),
  valor: z.union([z.literal(0), z.literal(0.5), z.literal(1)]),
  tokens: z.number().positive(),
  segundos: z.number().nonnegative(),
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
  observaciones: z.number().int().positive(),
  tokensMedios: z.number().positive(),
  segundosMedios: z.number().nonnegative(),
  encargos: z.array(Observacion).min(1),
});

const Evidencia = z.object({
  version: z.literal(1),
  turnoExploracion: z.number().int().min(0).max(PERIODO_EXPLORACION - 1),
  filas: z.array(Fila),
});
type Evidencia = z.infer<typeof Evidencia>;

async function leerEvidencia(home: string): Promise<Evidencia> {
  const vacia: Evidencia = { version: 1, turnoExploracion: 0, filas: [] };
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
    const contenido = await archivo.readFile('utf8');
    let datos: unknown;
    try {
      datos = JSON.parse(contenido);
    } catch {
      throw new ErrorFabrica('El formato de la evidencia de encargos no es válido');
    }
    const evidencia = Evidencia.safeParse(datos);
    if (!evidencia.success) throw new ErrorFabrica('El formato de la evidencia de encargos no es válido');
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
    const candado = await tomarCandadoArchivo(rutaCandado).catch((error: unknown) => {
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
      if (guardar) await escribirReemplazando(path.join(fabrica, ARCHIVO), `${JSON.stringify(evidencia, null, 2)}\n`);
      return valor;
    } finally {
      await candado.liberar();
    }
  }
}

const VALORES = { aplicado: 1, corregido: 0.5, descartado: 0 } as const;
const FRACASOS = new Set<EstadoEncargo>(['invalido', 'fallido', 'tiempo-agotado']);

export async function registrarValoracion(home: string, informe: InformeEncargo, resultado: ResultadoValoracion): Promise<boolean> {
  if (FRACASOS.has(informe.estado) && resultado !== 'descartado') {
    throw new ErrorFabrica('Un encargo inválido, fallido o con el tiempo agotado solo admite la valoración «descartado»');
  }
  if (informe.estado === 'cancelado') return false;
  if (informe.estado !== 'ok' && informe.estado !== 'sin-cambios' && !FRACASOS.has(informe.estado)) {
    throw new ErrorFabrica('El estado del informe del encargo no es válido');
  }
  const clave = Clave.safeParse(informe);
  const observacion = Observacion.safeParse({
    id: informe.id,
    valor: VALORES[resultado],
    tokens: informe.tokens?.total,
    segundos: informe.segundos,
  });
  if (!clave.success || !observacion.success) return false;
  const { id, valor } = observacion.data;
  return actualizarEvidencia(home, (evidencia) => {
    const anterior = evidencia.filas.find((fila) => fila.encargos.some((encargo) => encargo.id === id));
    const fila = evidencia.filas.find((fila) => mismoCandidato(fila, clave.data));
    if (anterior !== undefined && anterior !== fila) throw new ErrorFabrica('El informe no coincide con la IA, modelo o esfuerzo ya registrados');
    const medidaPrevia = anterior?.encargos.find((encargo) => encargo.id === id);
    if (medidaPrevia?.valor === valor) return { valor: true, guardar: false };
    const medida = medidaPrevia === undefined ? observacion.data : { ...medidaPrevia, valor };
    const encargos = [...(fila?.encargos.filter((encargo) => encargo.id !== id) ?? []), medida];
    const totales = encargos.reduce(
      (total, encargo) => ({
        aciertos: total.aciertos + encargo.valor,
        tokens: total.tokens + encargo.tokens,
        segundos: total.segundos + encargo.segundos,
      }),
      { aciertos: 0, tokens: 0, segundos: 0 },
    );
    const observaciones = encargos.length;
    const actualizada = {
      ...clave.data,
      ...sumarBeta(undefined, totales.aciertos, observaciones - totales.aciertos),
      observaciones,
      tokensMedios: totales.tokens / observaciones,
      segundosMedios: totales.segundos / observaciones,
      encargos,
    };
    if (fila === undefined) evidencia.filas.push(actualizada);
    else evidencia.filas[evidencia.filas.indexOf(fila)] = actualizada;
    return { valor: true, guardar: true };
  });
}

export async function registrarFracaso(home: string, informe: InformeEncargo): Promise<void> {
  if (FRACASOS.has(informe.estado)) await registrarValoracion(home, informe, 'descartado');
}

export async function hayEvidenciaDeEncargos(home: string, disponibles: readonly IAEncargo[]): Promise<boolean> {
  const { filas } = await leerEvidencia(home);
  return disponibles.some((ia) => totalDeIA(filas, ia) >= MIN_OBSERVACIONES);
}

function totalDeIA(filas: Evidencia['filas'], ia: IAEncargo): number {
  return filas.reduce((total, fila) => total + (fila.ia === ia ? fila.observaciones : 0), 0);
}

export async function elegirConEvidencia<T extends Clave>(
  home: string,
  candidatos: readonly T[],
  normales: readonly T[],
): Promise<{ eleccion: T; explicacion: string } | null> {
  const criterio = await leerCriterio(home);
  return actualizarEvidencia(home, (evidencia) => {
    const { filas } = evidencia;
    const medidas = normales.map((normal) => ({ normal, total: totalDeIA(filas, normal.ia) }));
    const exploracion = medidas.find(({ total }) => total < MIN_OBSERVACIONES);
    let guardar = false;
    if (exploracion !== undefined && medidas.some(({ total }) => total >= MIN_OBSERVACIONES)) {
      evidencia.turnoExploracion = (evidencia.turnoExploracion + 1) % PERIODO_EXPLORACION;
      guardar = true;
      if (evidencia.turnoExploracion === 0) {
        return {
          valor: { eleccion: exploracion.normal, explicacion: `exploración: ${exploracion.normal.ia} tiene pocas medidas` },
          guardar,
        };
      }
    }
    const medidos = candidatos.flatMap((candidato) => {
      const fila = filas.find((f) => mismoCandidato(f, candidato) && f.observaciones >= MIN_OBSERVACIONES);
      return fila === undefined ? [] : [{ candidato, fila, calidad: cuantil05(fila.alfa, fila.beta), costeConocido: true }];
    });
    const baratos = criterio === 'barato' ? medidos.filter(({ calidad }) => calidad >= UMBRALES.bajo) : [];
    const mejor = baratos.length > 0 ? baratos.sort(compararPorCosteExacto)[0] : medidos.sort(compararPorCalidad)[0];
    if (mejor === undefined) return { valor: null, guardar };
    const { candidato, calidad, fila } = mejor;
    const nombre = [candidato.ia, candidato.modelo, candidato.esfuerzo].filter(Boolean).join(' ');
    return {
      valor: {
        eleccion: candidato,
        explicacion: `elegido por evidencia: ${nombre}, calidad ≥ ${calidadTexto(calidad)} (${fila.observaciones} obs.), criterio ${criterio}`,
      },
      guardar,
    };
  });
}
