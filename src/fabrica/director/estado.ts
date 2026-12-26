import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { ErrorFabrica } from '../errores.js';
import { ErrorCandadoOcupado, procesoVivo, tomarCandadoArchivo, type CandadoEncargos } from '../encargo/candado.js';
import { DIFICULTADES, TIPOS_ENCARGO } from '../encargo/reparto.js';
import { EsquemaMedida } from '../pruebas/medir.js';
import { carpetaPropia, escribirReemplazando } from '../rastro.js';
import { leerSinEnlaces } from '../sesion.js';

export const MAX_PIEZAS = 30;
const MAX_TEXTO = 200_000;

const enUnaLinea = z.string().trim().min(1).max(500).regex(/^[^\r\n]*$/u, 'debe ir en una sola línea');
const IdPieza = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/u, 'usa minúsculas, números y guiones (máximo 40)');

/**
 * Órdenes que instalan dependencias: la copia enlaza el `node_modules` (o `.venv`) real, así que instalar en ella
 * escribiría a través del enlace en el proyecto de la persona.
 */
const INSTALA = /\b(?:npm|pnpm|yarn|bun)\s+(?:ci|i|install|add|update|upgrade|uninstall|remove|rm|prune|dedupe)\b|\b(?:pip3?|uv|poetry)\s+(?:install|uninstall|sync|add|remove)\b|(?:^|[;&|]\s*)yarn\s*(?:$|[;&|])/iu;

const EsquemaPieza = z.strictObject({
  id: IdPieza,
  /** Encabezado del commit, sin el tipo. */
  titulo: z.string().trim().min(1).max(60).regex(/^[^\r\n]*$/u, 'debe ir en una sola línea'),
  tipo: z.enum(TIPOS_ENCARGO),
  /** Lo que cuesta dentro de su tipo: decide cuánto esfuerzo lleva. Sube sola si la pieza se devuelve por estar mal. */
  dificultad: z.enum(DIFICULTADES).default('normal'),
  /** Quién la hace: `equipo` la encarga a Codex o Antigravity; `sesion` la reserva para la IA que dirige. */
  quien: z.enum(['equipo', 'sesion']).default('equipo'),
  texto: z.string().trim().min(1).max(MAX_TEXTO),
  depende: z.array(IdPieza).max(MAX_PIEZAS).default([]),
  ia: z.enum(['auto', 'codex', 'antigravity']).default('auto'),
  tiempoMin: z.number().int().min(1).max(120).default(20),
});

export const EsquemaPlan = z
  .strictObject({
    tarea: enUnaLinea,
    /** Órdenes que deben pasar tras integrar cada pieza. Sin ellas, `npm test` y `npm run typecheck` si el repo los declara. */
    comprobaciones: z
      .array(enUnaLinea.refine((o) => !INSTALA.test(o), 'no puede instalar dependencias: la copia enlaza las del proyecto real'))
      .max(10)
      .optional(),
    piezas: z.array(EsquemaPieza).min(1).max(MAX_PIEZAS),
  })
  .superRefine((plan, ctx) => {
    const ids = new Set<string>();
    for (const [i, p] of plan.piezas.entries()) {
      if (ids.has(p.id)) ctx.addIssue({ code: 'custom', path: ['piezas', i, 'id'], message: `la pieza ${p.id} está repetida` });
      // Solo se puede depender de una pieza anterior: así el orden del plan es ejecutable y no hay ciclos.
      for (const d of p.depende) {
        if (!ids.has(d)) ctx.addIssue({ code: 'custom', path: ['piezas', i, 'depende'], message: `${p.id} depende de ${d}, que no es una pieza anterior del plan` });
      }
      ids.add(p.id);
    }
  });
export type PlanDirector = z.infer<typeof EsquemaPlan>;

export const EstadoPieza = z.enum(['esperando', 'en-curso', 'por-revisar', 'con-fallos', 'para-ti', 'integrada', 'descartada']);
export type EstadoPieza = z.infer<typeof EstadoPieza>;

const EsquemaIntento = z.object({
  encargo: z.string().nullable(),
  ia: z.string().nullable(),
  modelo: z.string().nullable(),
  /** En Antigravity va en el modelo. */
  esfuerzo: z.string().nullable().default(null),
  estado: z.string(),
  motivo: z.string().optional(),
  tokens: z.number().nullable(),
  segundos: z.number(),
  valoracion: z.enum(['aplicado', 'corregido', 'descartado']).optional(),
  /** Otra IA que lo intentó antes dentro del mismo encargo y no entregó. */
  relevos: z.array(z.object({ ia: z.string(), motivo: z.string(), tokens: z.number().nullable() })).default([]),
});
export type IntentoPieza = z.infer<typeof EsquemaIntento>;

const EsquemaComprobacion = z.object({
  orden: z.string(),
  /** `ya-fallaba`: tampoco pasaba antes de la pieza, así que no dice nada de ella. */
  resultado: z.enum(['pasa', 'falla', 'ya-fallaba']),
  segundos: z.number(),
  salida: z.string(),
});
export type Comprobacion = z.infer<typeof EsquemaComprobacion>;

const EsquemaPiezaViva = EsquemaPieza.extend({
  estado: EstadoPieza,
  /** Ya se avisó a la sesión de que esta pieza la necesita. */
  avisada: z.boolean().default(false),
  pid: z.number().int().nullable().default(null),
  desde: z.string().nullable().default(null),
  motivo: z.string().optional(),
  notas: z.array(z.string()).default([]),
  intentos: z.array(EsquemaIntento).default([]),
  rutaDiff: z.string().nullable().default(null),
  archivos: z.array(z.string()).default([]),
  alertas: z.array(z.string()).default([]),
  resumen: z.string().default(''),
  conflictos: z.array(z.string()).default([]),
  comprobaciones: z.array(EsquemaComprobacion).default([]),
  commit: z.string().nullable().default(null),
  /** Quién dejó el código que se integró. */
  autor: z.string().nullable().default(null),
});
export type PiezaViva = z.infer<typeof EsquemaPiezaViva>;

const EsquemaEstado = z.object({
  id: z.string(),
  tarea: z.string(),
  fase: z.enum(['en-curso', 'terminado', 'cancelado']),
  inicio: z.string(),
  fin: z.string().nullable().default(null),
  /** Repo de la persona: solo se escribe en él al terminar, para crear la rama. */
  repo: z.string(),
  ramaPartida: z.string().nullable(),
  base: z.string(),
  /** Clon propio donde se integran las piezas. */
  copia: z.string(),
  rama: z.string(),
  comprobaciones: z.array(z.string()),
  /** Resultado de una comprobación en un commit anterior, por `<commit> <orden>` (solo de las que fallaron alguna vez). */
  antes: z.record(z.string(), z.enum(['pasa', 'falla', 'sin-pruebas'])).default({}),
  /** Pieza a medio integrar en la copia (con fallos o conflictos). */
  integrando: z.string().nullable().default(null),
  /** Último commit de la copia al empezar a integrar esa pieza. */
  previa: z.string().nullable().default(null),
  /** Commit con el que se integra: si la copia ya está en él, un corte impidió anotarlo. */
  hecho: z.string().nullable().default(null),
  /** Si las pruebas vigilan lo que cambia toda la tarea. Se mide al cerrar la última pieza. */
  pruebas: EsquemaMedida.nullable().default(null),
  piezas: z.array(EsquemaPiezaViva),
});
export type EstadoDirector = z.infer<typeof EsquemaEstado>;

const RE_ID = /^dir-\d{8}-\d{4}-[0-9a-f]{4}$/u;

export const carpetaBase = (home: string): string => path.join(home, '.nexakit', 'director');

export function carpetaDe(home: string, id: string): string {
  if (!RE_ID.test(id)) throw new ErrorFabrica('El id del director no es válido');
  return path.join(carpetaBase(home), id);
}

const dos = (n: number): string => String(n).padStart(2, '0');

/** Reserva `~/.nexakit/director/<id>/` y devuelve el id. */
export async function reservar(home: string, fecha: Date = new Date()): Promise<{ id: string; dir: string }> {
  const nexakit = path.join(home, '.nexakit');
  await mkdir(nexakit, { recursive: true, mode: 0o700 });
  await carpetaPropia(nexakit, 'El director');
  await carpetaPropia(carpetaBase(home), 'El director');
  const momento = `${fecha.getFullYear()}${dos(fecha.getMonth() + 1)}${dos(fecha.getDate())}-${dos(fecha.getHours())}${dos(fecha.getMinutes())}`;
  for (let i = 0; i < 16; i += 1) {
    const id = `dir-${momento}-${randomBytes(2).toString('hex')}`;
    const dir = path.join(carpetaBase(home), id);
    try {
      await mkdir(dir, { mode: 0o700 });
      return { id, dir };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new ErrorFabrica('No se pudo reservar un id libre para el director');
}

const rutaEstado = (home: string, id: string): string => path.join(carpetaDe(home, id), 'estado.json');

export function leer(home: string, id: string): EstadoDirector {
  const texto = leerSinEnlaces(rutaEstado(home, id));
  if (texto === null) throw new ErrorFabrica(`No existe el director ${id}`);
  try {
    return EsquemaEstado.parse(JSON.parse(texto));
  } catch (error) {
    throw new ErrorFabrica(`El estado del director ${id} no se puede leer`, { cause: error });
  }
}

export async function guardar(home: string, estado: EstadoDirector): Promise<void> {
  await escribirReemplazando(rutaEstado(home, estado.id), `${JSON.stringify(estado, null, 2)}\n`);
}

const dormir = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function tomar(archivo: string, esperaMs: number, mensaje: string): Promise<CandadoEncargos> {
  const limite = Date.now() + esperaMs;
  for (;;) {
    try {
      return await tomarCandadoArchivo(archivo);
    } catch (error) {
      if (!(error instanceof ErrorCandadoOcupado)) throw error;
      if (Date.now() >= limite) throw new ErrorFabrica(mensaje, { cause: error });
      await dormir(50);
    }
  }
}

/**
 * Lee, cambia y guarda el estado con el candado tomado: lo escriben a la vez las órdenes de la sesión y el proceso de cada
 * pieza. `cambiar` debe ser breve; lo largo (comprobaciones, git) va fuera, con `integrando`.
 */
export async function mutar<T>(home: string, id: string, cambiar: (estado: EstadoDirector) => T | Promise<T>): Promise<T> {
  const candado = await tomar(path.join(carpetaDe(home, id), '.candado'), 30_000, `El estado del director ${id} está ocupado; vuelve a intentarlo`);
  try {
    const estado = leer(home, id);
    const resultado = await cambiar(estado);
    await guardar(home, estado);
    return resultado;
  } finally {
    await candado.liberar();
  }
}

/** Solo una orden a la vez toca la copia del director. */
export async function conCopia<T>(home: string, id: string, hacer: () => Promise<T>): Promise<T> {
  const candado = await tomar(path.join(carpetaDe(home, id), '.copia'), 0, `Otra orden está integrando una pieza del director ${id}; espera a que termine`);
  try {
    return await hacer();
  } finally {
    await candado.liberar();
  }
}

export function piezaDe(estado: EstadoDirector, id: string): PiezaViva {
  const pieza = estado.piezas.find((p) => p.id === id);
  if (pieza === undefined) throw new ErrorFabrica(`El plan no tiene la pieza ${id}; tiene: ${estado.piezas.map((p) => p.id).join(', ')}`);
  return pieza;
}

/** Margen para que un proceso recién lanzado anote su pid. */
const ARRANQUE_MS = 60_000;
/** Sin señales durante este tiempo, el proceso de una pieza está muerto aunque su pid exista: será ya de otro programa. */
const SIN_LATIDO_MS = 3 * 60_000;

/** Archivo cuya fecha renueva el proceso de la pieza mientras vive. */
export const rutaLatido = (home: string, id: string, pieza: string): string => path.join(carpetaDe(home, id), 'piezas', pieza, 'latido');

/**
 * Si una pieza en curso se quedó sin proceso: murió, o el equipo se reinició (tras un corte de luz su pid puede ser ya de
 * otro programa).
 */
export function interrumpida(pieza: PiezaViva, ahora: number = Date.now(), arranque: number = ahora - os.uptime() * 1000, latido: number = 0): boolean {
  if (pieza.estado !== 'en-curso') return false;
  const desde = Date.parse(pieza.desde ?? '');
  if (!Number.isFinite(desde) || desde < arranque - 5_000) return true;
  if (pieza.pid === null) return ahora - desde > ARRANQUE_MS;
  return !procesoVivo(pieza.pid) || ahora - Math.max(desde, latido) > SIN_LATIDO_MS;
}

/** `interrumpida` mirando en disco cuándo dio señales de vida por última vez. */
export function sinProceso(home: string, id: string, pieza: PiezaViva): boolean {
  if (pieza.estado !== 'en-curso') return false;
  return interrumpida(pieza, undefined, undefined, statSync(rutaLatido(home, id, pieza.id), { throwIfNoEntry: false })?.mtimeMs);
}

/** Los directores guardados, del más nuevo al más viejo; se saltan los ilegibles. */
export async function listar(home: string): Promise<EstadoDirector[]> {
  const nombres = await readdir(carpetaBase(home)).catch(() => []);
  const estados: EstadoDirector[] = [];
  for (const nombre of nombres.filter((n) => RE_ID.test(n)).sort().reverse()) {
    try {
      estados.push(leer(home, nombre));
    } catch {
      // Uno roto no impide ver los demás.
    }
  }
  return estados;
}
