import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import { ErrorCandadoOcupado, tomarCandadoArchivo } from './encargo/candado.js';
import { grupoDelTipo, TIPOS_ENCARGO, type TipoEncargo } from './encargo/reparto.js';
import { ErrorFabrica } from './errores.js';
import { cortarEnPalabra, esAutomatica, type Leccion, limpiarTexto, listar, MAX_REGLA, PREFIJO_FALLO, proyectoDe, registrar, retirar } from './lecciones.js';
import { carpetaPropia, escribirReemplazando, lstatSiExiste, nombreRepo } from './rastro.js';

/**
 * Lo que nexakit aprende solo de cada proyecto (`~/.nexakit/aprendizaje/<proyecto>.json`): qué familias de fallos
 * reales salieron en cada trabajo revisado y qué hubo que corregir en los encargos. Es de un proyecto, no de una
 * carpeta: las copias de trabajo cuentan como su repo. Con los fallos se activan y se retiran lecciones.
 */

/** Trabajos distintos en los que debe salir la misma familia de fallo para activar una lección. */
export const MIN_TRABAJOS_FALLO = 3;
/** Lecciones automáticas activas a la vez en un proyecto: muchas reglas cuestan más de lo que ayudan. */
export const MAX_AUTOMATICAS = 3;
/** Trabajos revisados después de activar una lección antes de decidir si se queda. */
export const MIN_TRABAJOS_MEDIR = 5;
export const MAX_NOTA = 300;
export const MAX_CORRECCIONES_ENCARGO = 3;
const MAX_RECORRIDOS = 200;
const MAX_CORRECCIONES = 50;
const MAX_ARCHIVOS = 20;
const MAX_RUTA = 120;
const MAX_BYTES = 1024 * 1024;
const DIAS = 90;
const DIA_MS = 24 * 60 * 60 * 1000;

/**
 * Cada revisor inventa el nombre de la categoría («manejo_de_errores», «Manejo de errores», «errores de red»...), así
 * que se agrupan en familias. La primera que encaja gana: «casos límite sin cobertura» habla de pruebas. Lo que no
 * encaja («error lógico») no dice qué hacer distinto y no da ninguna lección. La regla la escribe nexakit: del revisor
 * no llega ni una palabra.
 */
const FAMILIAS = {
  pruebas: {
    patron: /cobertura|prueba|probad[ao]|sin (?:probar|verificar)|cubiert|asercion|\btests?\b|testing|coverage/u,
    nombre: 'pruebas que faltan',
    regla: 'al cambiar un comportamiento, añade en el mismo cambio la prueba que lo cubre, con sus casos límite y de error.',
  },
  documentacion: {
    patron: /documenta|desactualiza|obsolet|\bdocs?\b/u,
    nombre: 'documentación desfasada',
    regla: 'si cambias algo que la documentación explica (órdenes, opciones, cifras), actualízala en el mismo cambio.',
  },
  seguridad: {
    patron: /inyecci|injection|csrf|xss|permiso|autoriza|credencial|secreto|segurida|security/u,
    nombre: 'seguridad',
    regla: 'comprueba quién puede llegar a ese código, con qué permisos y qué pasa si los datos vienen manipulados.',
  },
  errores: {
    patron: /manejo.*error|error.*handling|recuperacion|excepcion|^errores\b/u,
    nombre: 'errores mal tratados',
    regla: 'comprueba qué pasa cuando falla lo que llamas (red, disco, otro proceso): ni errores callados ni estados a medias.',
  },
  concurrencia: {
    patron: /carrera|concurren|atomicidad|\brace\b/u,
    nombre: 'carreras',
    regla: 'comprueba qué pasa si dos operaciones coinciden o si algo cambia entre que lo lees y lo escribes.',
  },
  entradas: {
    patron: /\bvalidacion|\bvalidar|entradas? externa|validation/u,
    nombre: 'datos sin validar',
    regla: 'valida los datos que llegan de fuera antes de usarlos, también los vacíos y los de otro tipo.',
  },
  bordes: {
    patron: /casos? (?:no manejad|borde|limite|extremo|degenerad)|edge case|\blimites?\b/u,
    nombre: 'casos límite sin tratar',
    regla: 'repasa los casos límite: vacío, uno solo, valores extremos y estados que no deberían darse.',
  },
  duplicacion: {
    patron: /duplica/u,
    nombre: 'código duplicado',
    regla: 'antes de escribir una función, busca si el proyecto ya tiene una parecida y reutilízala.',
  },
} as const;
export type Familia = keyof typeof FAMILIAS;
const NOMBRES = Object.keys(FAMILIAS) as Familia[];

/** Familia de la categoría que escribió un revisor, o `null` si no encaja en ninguna. */
export function familiaDe(categoria: string): Familia | null {
  const texto = categoria.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return NOMBRES.find((f) => FAMILIAS[f].patron.test(texto)) ?? null;
}

export const nombreDeFamilia = (f: Familia): string => FAMILIAS[f].nombre;

// ---------------------------------------------------------------------------------------------
// Almacén

const Recorrido = z.object({
  id: z.string().min(1).max(64),
  base: z.string().min(1).max(64),
  /** Cuándo entró aquí (ms). */
  visto: z.number(),
  familias: z.partialRecord(z.enum(NOMBRES as [Familia, ...Familia[]]), z.array(z.string())),
});
const Correccion = z.object({
  id: z.string().regex(/^[0-9a-f]{8}$/u),
  encargo: z.string().min(1).max(100),
  fecha: z.number(),
  tipo: z.enum(TIPOS_ENCARGO),
  resultado: z.enum(['corregido', 'descartado']),
  nota: z.string().min(1).max(MAX_NOTA),
  archivos: z.array(z.string()),
});
export type Correccion = z.infer<typeof Correccion>;
const Aprendizaje = z.object({
  version: z.literal(1),
  proyecto: z.string().min(1),
  recorridos: z.array(Recorrido),
  correcciones: z.array(Correccion),
});
type Aprendizaje = z.infer<typeof Aprendizaje>;

/** Lo que aporta un recorrido revisado: las familias de sus hallazgos reales, con los archivos donde salieron. */
export type ResumenRecorrido = Pick<z.infer<typeof Recorrido>, 'id' | 'base' | 'familias'>;

const carpeta = (home: string): string => path.join(home, '.nexakit', 'aprendizaje');

async function leerArchivo(ruta: string): Promise<Aprendizaje | null> {
  const info = await lstatSiExiste(ruta);
  if (info === null) return null;
  if (!info.isFile() || info.size > MAX_BYTES) throw new ErrorFabrica('Lo aprendido del proyecto debe ser un archivo normal de menos de 1 MiB');
  const manija = await open(ruta, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const r = Aprendizaje.safeParse(JSON.parse(await manija.readFile('utf8')));
    if (r.success) return r.data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  } finally {
    await manija.close();
  }
  throw new ErrorFabrica('El formato de lo aprendido del proyecto no es válido');
}

const rutaDe = async (home: string, proyecto: string): Promise<string> => path.join(carpeta(home), `${await nombreRepo(proyecto)}.json`);

async function leer(home: string, proyecto: string): Promise<Aprendizaje> {
  return (await leerArchivo(await rutaDe(home, proyecto))) ?? { version: 1, proyecto, recorridos: [], correcciones: [] };
}

/** Lee, cambia y guarda con un candado: la orden, el servidor MCP y el director pueden coincidir. */
async function actualizar<T>(home: string, proyecto: string, cambiar: (a: Aprendizaje) => Promise<T> | T): Promise<T> {
  await carpetaPropia(path.join(home, '.nexakit'), 'Lo aprendido');
  await carpetaPropia(carpeta(home), 'Lo aprendido');
  const ruta = await rutaDe(home, proyecto);
  const limite = Date.now() + 5_000;
  for (;;) {
    const candado = await tomarCandadoArchivo(`${ruta}.candado`, { caducidadMs: 5 * 60_000 }).catch((error: unknown) => {
      if (!(error instanceof ErrorCandadoOcupado)) throw error;
      if (Date.now() >= limite) throw new ErrorFabrica('Lo aprendido del proyecto está ocupado; vuelve a intentarlo');
      return null;
    });
    if (candado === null) {
      await setTimeout(25);
      continue;
    }
    try {
      const a = await leer(home, proyecto);
      const valor = await cambiar(a);
      a.recorridos = a.recorridos.slice(-MAX_RECORRIDOS);
      a.correcciones = a.correcciones.slice(-MAX_CORRECCIONES);
      await escribirReemplazando(ruta, `${JSON.stringify(a)}\n`);
      return valor;
    } finally {
      await candado.liberar();
    }
  }
}

const rutaLimpia = (archivo: string): boolean => archivo !== '' && archivo.length <= MAX_RUTA && limpiarTexto(archivo) === archivo;

// ---------------------------------------------------------------------------------------------
// Fallos que se repiten

interface Trabajo {
  visto: number;
  familias: Map<Familia, Set<string>>;
}

/** Trabajos revisados, del más antiguo al más reciente. Las rondas de un mismo PR parten del mismo commit y son uno. */
function trabajosDe({ recorridos }: Aprendizaje): Trabajo[] {
  const porBase = new Map<string, Trabajo>();
  for (const r of recorridos) {
    const t = porBase.get(r.base) ?? { visto: r.visto, familias: new Map<Familia, Set<string>>() };
    t.visto = Math.min(t.visto, r.visto);
    for (const f of NOMBRES) {
      const archivos = r.familias[f];
      if (archivos === undefined) continue;
      const juntos = t.familias.get(f) ?? new Set<string>();
      for (const a of archivos) juntos.add(a);
      t.familias.set(f, juntos);
    }
    porBase.set(r.base, t);
  }
  return [...porBase.values()].sort((a, b) => a.visto - b.visto);
}

export interface Medida {
  antes: { con: number; de: number };
  despues: { con: number; de: number };
}

const familiaDeLeccion = (l: Leccion): Familia | undefined => NOMBRES.find((f) => l.claveError === `${PREFIJO_FALLO}${f}`);

function medir(trabajos: readonly Trabajo[], leccion: Leccion): Medida | null {
  const familia = familiaDeLeccion(leccion);
  if (familia === undefined) return null;
  const contar = (lista: readonly Trabajo[]) => ({ con: lista.filter((t) => t.familias.has(familia)).length, de: lista.length });
  return { antes: contar(trabajos.filter((t) => t.visto <= leccion.fecha)), despues: contar(trabajos.filter((t) => t.visto > leccion.fecha)) };
}

/** `true` si ya hay trabajos bastantes y el fallo sale tanto o más que antes de la lección. */
const noAyuda = ({ antes, despues }: Medida): boolean =>
  despues.de >= MIN_TRABAJOS_MEDIR && despues.con * antes.de >= antes.con * despues.de && despues.con > 0;

function reglaDe(familia: Familia, trabajos: readonly Trabajo[]): string {
  const veces = new Map<string, number>();
  for (const t of trabajos) for (const a of t.familias.get(familia) ?? []) veces.set(a, (veces.get(a) ?? 0) + 1);
  const archivos = [...veces].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 2).map(([a]) => JSON.stringify(a));
  const { nombre, regla } = FAMILIAS[familia];
  const base = `Fallo que se repite en este proyecto (${nombre}): ${regla}`;
  const conArchivos = `${base} Sobre todo en ${archivos.join(' y ')}.`;
  return archivos.length > 0 && conArchivos.length <= MAX_REGLA ? conArchivos : base;
}

export interface CambioLecciones {
  nuevas: Leccion[];
  retiradas: Leccion[];
}

/**
 * Suma recorridos revisados al proyecto de `raiz` y pone al día sus lecciones automáticas: retira las que no ayudan y
 * activa las de los fallos más repetidos hasta `MAX_AUTOMATICAS`. Una familia que ya tuvo lección no vuelve a tenerla,
 * la retirara la persona o la medida.
 */
export async function aprenderFallos(home: string, raiz: string, resumenes: readonly ResumenRecorrido[], ahora: number = Date.now()): Promise<CambioLecciones> {
  const proyecto = await proyectoDe(home, raiz);
  return actualizar(home, proyecto, async (a) => {
    for (const { id, base, familias } of resumenes) {
      const limpias = Object.fromEntries(
        Object.entries(familias).map(([f, archivos]) => [f, [...new Set(archivos)].filter(rutaLimpia).slice(0, MAX_ARCHIVOS)]),
      );
      const previo = a.recorridos.find((r) => r.id === id);
      if (previo === undefined) a.recorridos.push({ id, base, visto: ahora, familias: limpias });
      else Object.assign(previo, { base, familias: limpias });
    }
    const trabajos = trabajosDe(a);
    // También las que la persona hizo suyas: su familia ya tiene lección.
    const delProyecto = (await listar(home)).filter((l) => l.ambito !== 'global' && l.ambito.proyecto === proyecto);
    const propias = delProyecto.filter(esAutomatica);
    const retiradas: Leccion[] = [];
    for (const l of propias.filter(({ estado }) => estado === 'vigente')) {
      const medida = medir(trabajos, l);
      if (medida !== null && noAyuda(medida)) retiradas.push(await retirar(home, l.id, ahora, true));
    }
    const recientes = trabajos.filter((t) => t.visto >= ahora - DIAS * DIA_MS);
    const conLeccion = new Set(delProyecto.map(familiaDeLeccion));
    const candidatas = NOMBRES
      .filter((f) => !conLeccion.has(f))
      .map((familia) => ({ familia, veces: recientes.filter((t) => t.familias.has(familia)).length }))
      .filter(({ veces }) => veces >= MIN_TRABAJOS_FALLO)
      .sort((x, y) => y.veces - x.veces);
    const huecos = MAX_AUTOMATICAS - (propias.filter(({ estado }) => estado === 'vigente').length - retiradas.length);
    const nuevas: Leccion[] = [];
    for (const { familia, veces } of candidatas.slice(0, Math.max(0, huecos))) {
      const { leccion } = await registrar(home, {
        regla: reglaDe(familia, recientes),
        porque: `Salió, comprobado como real, en ${veces} de ${recientes.length} trabajos revisados de este proyecto.`,
        ambito: { proyecto },
        origen: 'fabrica',
        claveError: `${PREFIJO_FALLO}${familia}`,
        activa: true,
      }, ahora);
      nuevas.push(leccion);
    }
    return { nuevas, retiradas };
  });
}

/** Cuántos trabajos tuvieron el fallo de una lección automática antes y después de activarla; `null` si no es una. */
export async function medidaDe(home: string, leccion: Leccion): Promise<Medida | null> {
  if (!esAutomatica(leccion) || leccion.ambito === 'global') return null;
  // El proyecto pudo borrarse o moverse: su lección se sigue enseñando, sin medida.
  return leer(home, leccion.ambito.proyecto).then((a) => medir(trabajosDe(a), leccion)).catch(() => null);
}

// ---------------------------------------------------------------------------------------------
// Qué hubo que corregir en los encargos

/** Guarda qué se corrigió en un encargo (una nota por encargo: la última vale). Devuelve la nota guardada. */
export async function apuntarCorreccion(
  home: string,
  proyecto: string,
  datos: { encargo: string; tipo: TipoEncargo; resultado: Correccion['resultado']; nota: string; archivos: readonly string[] },
  ahora: number = Date.now(),
): Promise<Correccion | null> {
  const nota = cortarEnPalabra(limpiarTexto(datos.nota), MAX_NOTA);
  if (nota === '') return null;
  const correccion: Correccion = {
    id: createHash('sha256').update(datos.encargo, 'utf8').digest('hex').slice(0, 8),
    encargo: datos.encargo,
    fecha: ahora,
    tipo: datos.tipo,
    resultado: datos.resultado,
    nota,
    archivos: datos.archivos.filter(rutaLimpia).slice(0, MAX_ARCHIVOS),
  };
  await actualizar(home, proyecto, (a) => {
    a.correcciones = [...a.correcciones.filter((c) => c.encargo !== datos.encargo), correccion];
  });
  return correccion;
}

/** Quita la nota de un encargo que al final se valoró como «aplicado». */
export async function olvidarEncargo(home: string, proyecto: string, encargo: string): Promise<void> {
  if (!(await leer(home, proyecto)).correcciones.some((c) => c.encargo === encargo)) return;
  await actualizar(home, proyecto, (a) => {
    a.correcciones = a.correcciones.filter((c) => c.encargo !== encargo);
  });
}

const vigente = (c: Correccion, ahora: number): boolean => c.fecha >= ahora - DIAS * DIA_MS;

/**
 * Correcciones de encargos parecidos del mismo proyecto: los que tocaron un archivo que nombra este encargo y, después,
 * los del mismo grupo de tareas. Primero lo más reciente; caducan a los 90 días.
 */
export async function correccionesPara(home: string, raiz: string, tipo: TipoEncargo, texto: string, ahora: number = Date.now()): Promise<Correccion[]> {
  const { correcciones } = await leer(home, await proyectoDe(home, raiz));
  const normal = texto.replaceAll('\\', '/');
  return correcciones
    .filter((c) => vigente(c, ahora))
    .map((c) => ({ c, parecido: (c.archivos.some((a) => normal.includes(a)) ? 2 : 0) + (grupoDelTipo(c.tipo) === grupoDelTipo(tipo) ? 1 : 0) }))
    .filter(({ parecido }) => parecido > 0)
    .sort((x, y) => y.parecido - x.parecido || y.c.fecha - x.c.fecha)
    .slice(0, MAX_CORRECCIONES_ENCARGO)
    .map(({ c }) => c);
}

/** Correcciones guardadas de todos los proyectos, de la más reciente a la más antigua. Lo ilegible se salta. */
export async function listarCorrecciones(home: string, ahora: number = Date.now()): Promise<Array<Correccion & { proyecto: string }>> {
  const info = await lstatSiExiste(carpeta(home));
  if (info === null || !info.isDirectory()) return [];
  const todas: Array<Correccion & { proyecto: string }> = [];
  for (const nombre of await readdir(carpeta(home))) {
    if (!nombre.endsWith('.json')) continue;
    const a = await leerArchivo(path.join(carpeta(home), nombre)).catch(() => null);
    if (a !== null) todas.push(...a.correcciones.filter((c) => vigente(c, ahora)).map((c) => ({ ...c, proyecto: a.proyecto })));
  }
  return todas.sort((x, y) => y.fecha - x.fecha);
}

/** Borra una corrección por su id. Devuelve la borrada, o `null` si no existe. */
export async function quitarCorreccion(home: string, id: string, ahora: number = Date.now()): Promise<Correccion | null> {
  const c = (await listarCorrecciones(home, ahora)).find((x) => x.id === id);
  if (c === undefined) return null;
  await olvidarEncargo(home, c.proyecto, c.encargo);
  return c;
}
