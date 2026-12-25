import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import { ErrorCandadoOcupado, tomarCandadoArchivo } from './encargo/candado.js';
import { grupoDelTipo, TIPOS_ENCARGO, type TipoEncargo } from './encargo/reparto.js';
import { ErrorFabrica } from './errores.js';
import { cortarEnPalabra, esAutomatica, type Leccion, limpiarTexto, listar, MAX_REGLA, PREFIJO_FALLO, type Proporcion, proyectoDe, registrar, retirar } from './lecciones.js';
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
    patron: /documenta|desactualiza|(?:informacion|texto|guia) obsolet|\bdocs?\b/u,
    nombre: 'documentación desfasada',
    regla: 'si cambias algo que la documentación explica (órdenes, opciones, cifras), actualízala en el mismo cambio.',
  },
  seguridad: {
    patron: /inyecci|injection|csrf|xss|permiso|autoriza|autentica|credencial|secreto|segurida|security/u,
    nombre: 'seguridad',
    regla: 'comprueba quién puede llegar a ese código, con qué permisos y qué pasa si los datos vienen manipulados.',
  },
  errores: {
    patron: /(?:manejo|gestion|tratamiento).*error|error.*handling|recuperacion|excepcion|^errores\b/u,
    nombre: 'errores mal tratados',
    regla: 'comprueba qué pasa cuando falla lo que llamas (red, disco, otro proceso): ni errores callados ni estados a medias.',
  },
  concurrencia: {
    patron: /carrera|concurren|atomicidad|\brace\b/u,
    nombre: 'carreras',
    regla: 'comprueba qué pasa si dos operaciones coinciden o si algo cambia entre que lo lees y lo escribes.',
  },
  entradas: {
    patron: /\bvalidacion|\bvalidar|\bno validad|entradas? externa|validation/u,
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

const rutaLimpia = (archivo: string): boolean => archivo !== '' && archivo.length <= MAX_RUTA && limpiarTexto(archivo) === archivo;
/** Una ruta que puede ir en una regla que nadie aprueba: sin espacios ni signos con los que escribir una frase. */
const rutaCitable = (archivo: string): boolean => rutaLimpia(archivo) && /^[\p{L}\p{N}._/@+-]+$/u.test(archivo);

// Lo que se lee pasa por la misma limpieza que lo que se escribe: acaba en la terminal y en instrucciones de otras IA.
const Rutas = z.array(z.string().refine(rutaLimpia)).max(MAX_ARCHIVOS);
const Recorrido = z.object({
  id: z.string().min(1).max(64),
  base: z.string().min(1).max(64),
  /** Cuándo se revisó (ms), no cuándo entró aquí: el historial de otra copia puede llegar mucho después. */
  fecha: z.number(),
  familias: z.partialRecord(z.enum(NOMBRES as [Familia, ...Familia[]]), Rutas),
});
const Correccion = z.object({
  id: z.string().regex(/^[0-9a-f]{8}$/u),
  encargo: z.string().regex(/^[\w.-]{1,100}$/u),
  fecha: z.number(),
  tipo: z.enum(TIPOS_ENCARGO),
  resultado: z.enum(['corregido', 'descartado']),
  nota: z.string().min(1).max(MAX_NOTA).refine((v) => limpiarTexto(v) === v),
  archivos: Rutas,
});
export type Correccion = z.infer<typeof Correccion>;
const Aprendizaje = z.object({
  version: z.literal(1),
  proyecto: z.string().min(1).refine((v) => limpiarTexto(v) === v),
  recorridos: z.array(Recorrido),
  correcciones: z.array(Correccion),
});
type Aprendizaje = z.infer<typeof Aprendizaje>;

/** Lo que aporta un recorrido revisado: las familias de sus hallazgos reales, con los archivos donde salieron. */
export type ResumenRecorrido = Pick<z.infer<typeof Recorrido>, 'id' | 'base'> & {
  /** `null`: ya no le queda ningún veredicto, así que deja de contar. */
  familias: z.infer<typeof Recorrido>['familias'] | null;
};

/** Fecha de un recorrido según su id (`fab-AAAAMMDD-HHMM-…`, hora local); `null` si no la lleva. */
function fechaDeId(id: string): number | null {
  const m = /^fab-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)-/u.exec(id);
  if (m === null) return null;
  const [, a, mes, d, h, min] = m.map(Number) as [number, number, number, number, number, number];
  const fecha = new Date(a, mes - 1, d, h, min).getTime();
  return Number.isFinite(fecha) ? fecha : null;
}

const carpeta = (home: string): string => path.join(home, '.nexakit', 'aprendizaje');

/** `true` si las carpetas del almacén existen y son reales: no se lee a través de un enlace. */
async function hayAlmacen(home: string): Promise<boolean> {
  for (const dir of [path.join(home, '.nexakit'), carpeta(home)]) {
    const info = await lstatSiExiste(dir);
    if (info === null) return false;
    if (!info.isDirectory()) throw new ErrorFabrica(`Lo aprendido requiere una carpeta real en ${dir}`);
  }
  return true;
}

async function leerArchivo(ruta: string): Promise<Aprendizaje | null> {
  const normal = (info: Stats): boolean => info.isFile() && info.nlink <= 1 && info.size <= MAX_BYTES;
  const noNormal = () => new ErrorFabrica('Lo aprendido del proyecto debe ser un archivo normal, sin enlaces y de menos de 1 MiB');
  const info = await lstatSiExiste(ruta);
  if (info === null) return null;
  if (!normal(info)) throw noNormal();
  const manija = await open(ruta, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!normal(await manija.stat())) throw noNormal();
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
  const guardado = (await hayAlmacen(home)) ? await leerArchivo(await rutaDe(home, proyecto)) : null;
  return guardado ?? { version: 1, proyecto, recorridos: [], correcciones: [] };
}

/** Lee, cambia y guarda con un candado: la orden, el servidor MCP y el director pueden coincidir. */
async function actualizar<T>(home: string, proyecto: string, cambiar: (a: Aprendizaje) => Promise<T> | T): Promise<T> {
  if (limpiarTexto(proyecto) !== proyecto) throw new ErrorFabrica('La ruta del proyecto tiene caracteres que no se pueden guardar');
  return actualizarArchivo(home, await rutaDe(home, proyecto), proyecto, cambiar);
}

async function actualizarArchivo<T>(home: string, ruta: string, proyecto: string, cambiar: (a: Aprendizaje) => Promise<T> | T): Promise<T> {
  await carpetaPropia(path.join(home, '.nexakit'), 'Lo aprendido');
  await carpetaPropia(carpeta(home), 'Lo aprendido');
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
      const a = (await leerArchivo(ruta)) ?? { version: 1 as const, proyecto, recorridos: [], correcciones: [] };
      const valor = await cambiar(a);
      // Por fecha: un recorrido viejo que se vuelve a enviar no desplaza a los recientes.
      a.recorridos = a.recorridos.sort((x, y) => x.fecha - y.fecha || x.id.localeCompare(y.id)).slice(-MAX_RECORRIDOS);
      a.correcciones = a.correcciones.slice(-MAX_CORRECCIONES);
      await escribirReemplazando(ruta, `${JSON.stringify(a)}\n`, async () => {
        await candado.renovar();
        if (!candado.vigente()) throw new ErrorFabrica('Caducó el candado de lo aprendido; vuelve a intentarlo');
      });
      return valor;
    } finally {
      await candado.liberar();
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Fallos que se repiten

interface Trabajo {
  fecha: number;
  familias: Map<Familia, Set<string>>;
}

/**
 * Trabajos revisados, del más antiguo al más reciente. Las rondas de un mismo PR parten del mismo commit y son uno. Es
 * una aproximación: dos PR desde el mismo commit también cuentan como uno, y uno que se pone al día con `main` entre
 * rondas, como dos.
 */
function trabajosDe({ recorridos }: Aprendizaje): Trabajo[] {
  const porBase = new Map<string, Trabajo>();
  for (const r of recorridos) {
    const t = porBase.get(r.base) ?? { fecha: r.fecha, familias: new Map<Familia, Set<string>>() };
    t.fecha = Math.min(t.fecha, r.fecha);
    for (const f of NOMBRES) {
      const archivos = r.familias[f];
      if (archivos === undefined) continue;
      const juntos = t.familias.get(f) ?? new Set<string>();
      for (const a of archivos) juntos.add(a);
      t.familias.set(f, juntos);
    }
    porBase.set(r.base, t);
  }
  return [...porBase.values()].sort((a, b) => a.fecha - b.fecha);
}

export interface Medida {
  antes: Proporcion;
  despues: Proporcion;
}

const familiaDeLeccion = (l: Leccion): Familia | undefined => NOMBRES.find((f) => l.claveError === `${PREFIJO_FALLO}${f}`);

const contar = (trabajos: readonly Trabajo[], familia: Familia): Proporcion =>
  ({ con: trabajos.filter((t) => t.familias.has(familia)).length, de: trabajos.length });

/** El «antes» se guardó al activarla: el historial se recorta y no puede cambiar la vara de medir. */
function medir(trabajos: readonly Trabajo[], leccion: Leccion): Medida | null {
  const familia = familiaDeLeccion(leccion);
  if (familia === undefined || leccion.antes === undefined) return null;
  return { antes: leccion.antes, despues: contar(trabajos.filter((t) => t.fecha > leccion.fecha), familia) };
}

/** `true` si ya hay trabajos bastantes y el fallo sale tanto o más que antes de la lección. */
const noAyuda = ({ antes, despues }: Medida): boolean =>
  antes.de > 0 && despues.de >= MIN_TRABAJOS_MEDIR && despues.con * antes.de >= antes.con * despues.de;

function reglaDe(familia: Familia, trabajos: readonly Trabajo[]): string {
  const veces = new Map<string, number>();
  for (const t of trabajos) for (const a of t.familias.get(familia) ?? []) veces.set(a, (veces.get(a) ?? 0) + 1);
  const archivos = [...veces].filter(([a, n]) => n >= 2 && rutaCitable(a)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 2).map(([a]) => JSON.stringify(a));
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
      const previo = a.recorridos.find((r) => r.id === id);
      if (familias === null) {
        a.recorridos = a.recorridos.filter((r) => r !== previo);
        continue;
      }
      const limpias = Object.fromEntries(
        Object.entries(familias).map(([f, archivos]) => [f, [...new Set(archivos)].filter(rutaLimpia).slice(0, MAX_ARCHIVOS)]),
      );
      if (previo === undefined) a.recorridos.push({ id, base, fecha: Math.min(fechaDeId(id) ?? ahora, ahora), familias: limpias });
      else Object.assign(previo, { base, familias: limpias });
    }
    const trabajos = trabajosDe(a);
    // También las que la persona hizo suyas: su familia ya tiene lección.
    const delProyecto = (await listar(home)).filter((l) => l.ambito !== 'global' && l.ambito.proyecto === proyecto);
    const propias = delProyecto.filter(esAutomatica);
    const retiradas: Leccion[] = [];
    for (const l of propias.filter(({ estado }) => estado === 'vigente')) {
      const medida = medir(trabajos, l);
      if (medida === null || !noAyuda(medida)) continue;
      const final = await retirar(home, l.id, ahora, true);
      // Si la persona la tocó entre tanto, decide ella.
      if (final.retiradaPorMedida === true) retiradas.push(final);
    }
    const recientes = trabajos.filter((t) => t.fecha >= ahora - DIAS * DIA_MS);
    const conLeccion = new Set(delProyecto.map(familiaDeLeccion));
    const candidatas = NOMBRES
      .filter((f) => !conLeccion.has(f))
      .map((familia) => ({ familia, antes: contar(recientes, familia) }))
      .filter(({ antes }) => antes.con >= MIN_TRABAJOS_FALLO)
      .sort((x, y) => y.antes.con - x.antes.con);
    const huecos = MAX_AUTOMATICAS - (propias.filter(({ estado }) => estado === 'vigente').length - retiradas.length);
    const nuevas: Leccion[] = [];
    for (const { familia, antes } of candidatas.slice(0, Math.max(0, huecos))) {
      const { leccion, nueva } = await registrar(home, {
        regla: reglaDe(familia, recientes),
        porque: `Salió, comprobado como real, en ${antes.con} de ${antes.de} trabajos revisados de este proyecto.`,
        ambito: { proyecto },
        origen: 'fabrica',
        claveError: `${PREFIJO_FALLO}${familia}`,
        activa: { antes },
      }, ahora);
      if (nueva) nuevas.push(leccion);
    }
    return { nuevas, retiradas };
  });
}

/** Quita un recorrido que se contó como limpio y no lo estaba. */
export async function olvidarRecorrido(home: string, raiz: string, id: string): Promise<void> {
  const proyecto = await proyectoDe(home, raiz);
  if (!(await leer(home, proyecto)).recorridos.some((r) => r.id === id)) return;
  await actualizar(home, proyecto, (a) => {
    a.recorridos = a.recorridos.filter((r) => r.id !== id);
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
  await actualizar(home, proyecto, (a) => olvidar(a, encargo));
}

function olvidar(a: Aprendizaje, encargo: string): void {
  a.correcciones = a.correcciones.filter((c) => c.encargo !== encargo);
}

/** `true` si el texto nombra ese archivo de `raices`, no uno cuyo nombre lo contiene («app.js» en «myapp.js»). */
function nombra(texto: string, archivo: string, raices: readonly string[]): boolean {
  for (let i = texto.indexOf(archivo); i !== -1; i = texto.indexOf(archivo, i + 1)) {
    const antes = texto.slice(0, i);
    const despues = texto.slice(i + archivo.length);
    // Con carpeta puede venir como ruta completa; sin ella, «otra/app.js» es otro archivo, salvo que sea la raíz.
    const enRaiz = /(?:^|[^\p{L}\p{N}_./-])\.\/$/u.test(antes) || raices.some((r) => antes.toLowerCase().endsWith(`${r.toLowerCase()}/`));
    const suelto = !(archivo.includes('/') ? /[\p{L}\p{N}_.-]$/u : /[\p{L}\p{N}_./-]$/u).test(antes);
    if ((suelto || enRaiz) && !/^(?:[\p{L}\p{N}_/-]|\.[\p{L}\p{N}])/u.test(despues)) return true;
  }
  return false;
}

const vigente = (c: Correccion, ahora: number): boolean => c.fecha >= ahora - DIAS * DIA_MS;

/**
 * Correcciones de encargos parecidos del mismo proyecto: los que tocaron un archivo que nombra este encargo y, después,
 * los del mismo grupo de tareas. Primero lo más reciente; caducan a los 90 días.
 */
export async function correccionesPara(home: string, raiz: string, tipo: TipoEncargo, texto: string, ahora: number = Date.now()): Promise<Correccion[]> {
  const proyecto = await proyectoDe(home, raiz);
  const { correcciones } = await leer(home, proyecto);
  const conBarras = (t: string): string => t.replaceAll('\\', '/');
  const normal = conBarras(texto);
  const raices = [raiz, proyecto].map(conBarras);
  return correcciones
    .filter((c) => vigente(c, ahora))
    .map((c) => ({ c, parecido: (c.archivos.some((a) => nombra(normal, a, raices)) ? 2 : 0) + (grupoDelTipo(c.tipo) === grupoDelTipo(tipo) ? 1 : 0) }))
    .filter(({ parecido }) => parecido > 0)
    .sort((x, y) => y.parecido - x.parecido || y.c.fecha - x.c.fecha)
    .slice(0, MAX_CORRECCIONES_ENCARGO)
    .map(({ c }) => c);
}

type CorreccionDeProyecto = Correccion & { proyecto: string };

/** Los almacenes legibles, con su ruta. Uno ilegible no quita los demás. */
async function almacenes(home: string): Promise<Array<{ ruta: string; a: Aprendizaje }>> {
  if (!(await hayAlmacen(home))) return [];
  const todos: Array<{ ruta: string; a: Aprendizaje }> = [];
  for (const nombre of await readdir(carpeta(home))) {
    if (!nombre.endsWith('.json')) continue;
    const ruta = path.join(carpeta(home), nombre);
    const a = await leerArchivo(ruta).catch(() => null);
    if (a !== null) todos.push({ ruta, a });
  }
  return todos;
}

/** Correcciones guardadas de todos los proyectos, de la más reciente a la más antigua. */
export async function listarCorrecciones(home: string, ahora: number = Date.now()): Promise<CorreccionDeProyecto[]> {
  return (await almacenes(home))
    .flatMap(({ a }) => a.correcciones.filter((c) => vigente(c, ahora)).map((c) => ({ ...c, proyecto: a.proyecto })))
    .sort((x, y) => y.fecha - x.fecha);
}

/** Borra una corrección por su id, aunque su proyecto ya no esté en el disco. Devuelve la borrada, o `null` si no existe. */
export async function quitarCorreccion(home: string, id: string): Promise<Correccion | null> {
  for (const { ruta, a } of await almacenes(home)) {
    const c = a.correcciones.find((x) => x.id === id);
    if (c === undefined) continue;
    await actualizarArchivo(home, ruta, a.proyecto, (x) => olvidar(x, c.encargo));
    return c;
  }
  return null;
}
