import { randomBytes } from 'node:crypto';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { comprobar } from '../director/comprobar.js';
import { archivosEntre, borrarCarpeta, clonar } from '../director/copia.js';
import { CARPETAS_DEPENDENCIAS, enlazarNodeModules, entornoSaneado, git } from '../encargo/worktree.js';
import { averiasDe, elegirAverias, lineasConAverias, type Averia } from './averias.js';
import { esCodigo, esPrueba, ordenesPara, type Tanda } from './ordenes.js';

export const TIEMPO_MEDIDA_MS = 3 * 60_000;
export const MAX_AVERIAS = 20;
/** Los que se enseñan: una lista larga acaba en decenas de pruebas de relleno. */
const MAX_HUECOS_VISIBLES = 3;
/** Pruebas ya existentes que se consultan antes de dar por bueno un hueco. */
const MAX_RELACIONADAS = 6;
/** Un archivo de pruebas que gasta más de una sexta parte del tiempo se aparta: con él, casi no se podría probar nada. */
const PARTE_POR_PRUEBA = 6;
/** Lo mínimo que se espera a unas pruebas con el código estropeado antes de darlas por colgadas. */
const MINIMO_MS = 10_000;

const EsquemaHueco = z.object({ archivo: z.string(), linea: z.number(), antes: z.string(), ahora: z.string() });
export const EsquemaMedida = z.object({
  base: z.string(),
  commit: z.string(),
  /** Qué hacen las pruebas del cambio cuando se quita el cambio. `pasa`: no lo comprueban. */
  sinCambio: z.enum(['falla', 'pasa', 'sin-pruebas', 'no-medido']),
  /** Líneas cambiadas que admiten una avería, cuántas se estropearon y cuáles no detectó nadie. */
  posibles: z.number(),
  probadas: z.number(),
  huecos: z.array(EsquemaHueco),
  /** Las que no detectó nadie, pero quizá sí una prueba que no se pudo pasar. */
  dudosas: z.number(),
  /** Por qué falta algo de la medida. */
  nota: z.string().nullable(),
  segundos: z.number(),
});
export type Medida = z.infer<typeof EsquemaMedida>;

export interface OpcionesMedida {
  /** De dónde se clona. */
  repo: string;
  /** De dónde se enlazan las dependencias, si no es el mismo. */
  dependencias?: string;
  base: string;
  commit: string;
  /** Dónde se monta la copia desechable. */
  carpeta: string;
  /** Orden que se usa siempre, en vez de elegir las pruebas del cambio. */
  orden?: string;
  /** Órdenes para cuando no se sabe cómo pasar las pruebas del cambio. */
  respaldo?: readonly string[];
  tiempoMs?: number;
  minimoMs?: number;
}

/** Con esto en el código, estropear una condición podría mandar una orden de verdad. */
const BOLSA = '(order_send|create_order|place_order|placeOrder|submit_order|submitOrder|createOrder|OrderSend)[[:space:]]*[(]|(import|from)[[:space:]]+(MetaTrader5|ccxt)';

/** Un proyecto verde por no haber ejecutado nada no demuestra nada. */
const CERO_PRUEBAS = /\bRan 0 tests\b|^(?:#|ℹ) tests 0$|\bno tests? (?:found|ran)\b|\bno test files? found\b|\bcollected 0 items\b/imu;

/** La consola no encuentra el programa de pruebas: no es que fallen. */
const SIN_HERRAMIENTA = /No module named '?pytest\b|command not found|: not found$|is not recognized as an internal|no se reconoce como un comando/imu;

const lineasDe = async (dir: string, base: string, commit: string, archivo: string): Promise<Set<number>> => {
  const lineas = new Set<number>();
  const diff = await git(dir, ['--literal-pathspecs', 'diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', base, commit, '--', archivo]);
  for (const m of diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gmu)) for (let i = 0; i < Number(m[2] ?? 1); i += 1) lineas.add(Number(m[1]) + i);
  return lineas;
};

/** El entorno de las pruebas: con las herramientas del proyecto a mano y sin que Python reutilice código de otra avería. */
function entornoPara(dir: string, carpeta: string): NodeJS.ProcessEnv {
  const entorno = entornoSaneado();
  const clave = Object.keys(entorno).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const sitios = [...new Set([path.join(dir, carpeta), dir])].flatMap((d) => [
    path.join(d, 'node_modules', '.bin'),
    ...['.venv', 'venv'].map((v) => path.join(d, v, process.platform === 'win32' ? 'Scripts' : 'bin')),
  ]);
  entorno[clave] = [...sitios, entorno[clave] ?? ''].join(path.delimiter);
  entorno['PYTHONDONTWRITEBYTECODE'] = '1';
  // Una prueba que lanza `node --test` desde dentro de otra creería ser parte de ella y no diría si falla.
  delete entorno['NODE_TEST_CONTEXT'];
  return entorno;
}

interface TandaMedida extends Tanda {
  /** Lo que tarda con el código intacto. */
  ms: number;
}

/**
 * Comprueba si las pruebas de un cambio lo vigilan de verdad, en una copia desechable de `commit`. Primero quita el cambio: sus
 * pruebas deberían fallar. Después estropea algunas de sus líneas, de una en una: alguna prueba debería enterarse.
 */
export async function medirPruebas(o: OpcionesMedida): Promise<Medida> {
  const inicio = Date.now();
  const total = o.tiempoMs ?? TIEMPO_MEDIDA_MS;
  const limite = inicio + total;
  const queda = (): number => limite - Date.now();
  const notas: string[] = [];
  const m: Medida = { base: o.base, commit: o.commit, sinCambio: 'no-medido', posibles: 0, probadas: 0, huecos: [], dudosas: 0, nota: null, segundos: 0 };
  const acabar = (): Medida => ({ ...m, nota: notas.length === 0 ? null : notas.join('. '), segundos: Math.round((Date.now() - inicio) / 1000) });

  const cambiados = await archivosEntre(o.repo, o.base, o.commit);
  const codigo = cambiados.filter(esCodigo);
  if (codigo.length === 0) {
    notas.push('El cambio no toca código que sepa medir');
    return acabar();
  }
  const dir = path.join(o.carpeta, `prueba-${randomBytes(4).toString('hex')}`);
  try {
    await clonar(o.repo, dir, o.commit);
    // Solo archivos normales: escribir en un enlace cambiaría el archivo al que apunta, fuera de la copia.
    const enCommit = new Set((await git(dir, ['ls-tree', '-r', '-z', 'HEAD'])).split('\0').filter((l) => l.startsWith('100')).map((l) => l.slice(l.indexOf('\t') + 1)));
    const suyas = cambiados.filter((a) => esPrueba(a) && enCommit.has(a));
    // Un worktree no suele tener dependencias propias: están en el repo principal, al lado de su `.git`.
    const comun = (await git(o.dependencias ?? o.repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']).catch(() => '')).trim();
    const fuentes = [o.dependencias ?? o.repo, ...(path.basename(comun) === '.git' ? [path.dirname(comun)] : [])];
    const enlazadas = new Set<string>();
    const enlazar = async (carpeta: string): Promise<void> => {
      if (enlazadas.has(carpeta)) return;
      enlazadas.add(carpeta);
      for (const fuente of fuentes) {
        const conDependencias = await Promise.all(CARPETAS_DEPENDENCIAS.map((c) => lstat(path.join(fuente, carpeta, c)).then((i) => i.isDirectory(), () => false)));
        if (conDependencias.includes(true)) return enlazarNodeModules(path.join(fuente, carpeta), path.join(dir, carpeta));
      }
    };
    await enlazar('');

    /** Lo ya preparado (compilar, por ejemplo) con el código como está ahora: vale para todas las pruebas de esa carpeta. */
    const preparadas = new Set<string>();
    const correr = async (t: Tanda, tiempoMs: number): Promise<{ pasa: boolean; ms: number; vacia: boolean; agotada: boolean; falla?: string; sinHerramienta?: boolean }> => {
      const empieza = Date.now();
      const van = (): number => Date.now() - empieza;
      let vacia = false;
      for (const [i, orden] of t.ordenes.entries()) {
        const clave = `${t.carpeta}\0${orden}`;
        const previa = i < t.ordenes.length - 1;
        if (previa && preparadas.has(clave)) continue;
        const r = await comprobar(orden, path.join(dir, t.carpeta), Math.max(1, tiempoMs - van()), entornoPara(dir, t.carpeta));
        if (!r.pasa) return { pasa: false, ms: van(), vacia: false, agotada: van() >= tiempoMs, falla: orden, sinHerramienta: SIN_HERRAMIENTA.test(r.salida) };
        if (previa) preparadas.add(clave);
        vacia = CERO_PRUEBAS.test(r.salida);
      }
      return { pasa: true, ms: van(), vacia, agotada: false };
    };
    const apartadas = new Map<string, string[]>();
    const sinVoz = new Set<string>();
    /**
     * De esas pruebas, las que pasan con el código intacto y no tardan demasiado; las demás no pueden decir nada. Cada archivo
     * por separado: así uno que falla en este equipo, o muy lento, no estropea la medida de los otros.
     */
    const sanas = async (tandas: readonly Tanda[], quejarse: boolean): Promise<TandaMedida[]> => {
      const buenas: TandaMedida[] = [];
      // La mitad del tiempo, como mucho, para saber cuáles sirven.
      const hasta = Date.now() + queda() / 2;
      for (const t of tandas) {
        await enlazar(t.carpeta);
        const tope = Math.min(total / PARTE_POR_PRUEBA, hasta - Date.now());
        const r = tope <= 0 ? { pasa: false, ms: 0, vacia: false, agotada: true } : await correr(t, tandas.length === 1 ? Math.max(tope, hasta - Date.now()) : tope);
        if (r.pasa && !r.vacia) buenas.push({ ...t, ms: r.ms });
        else {
          for (const p of t.pruebas) sinVoz.add(p);
          if (!quejarse) continue;
          const preparacion = t.ordenes.length > 1 && r.falla === t.ordenes[0] ? ` (falla «${r.falla}»)` : '';
          const motivo = r.agotada ? 'tardan demasiado' : r.vacia ? 'no ejecutan ninguna prueba' : r.sinHerramienta === true ? `falta el programa que las ejecuta («${r.falla?.split(' ').slice(0, 3).join(' ')}»)` : `no pasan ni con el código intacto${preparacion}`;
          apartadas.set(motivo, [...(apartadas.get(motivo) ?? []), ...(t.pruebas.length > 0 ? t.pruebas : [`«${t.ordenes.join(' && ')}»`])]);
        }
      }
      return buenas.sort((a, b) => a.ms - b.ms);
    };
    /** Una tanda por archivo de pruebas, sin repetir la orden entera de un proyecto que no se sabe acotar. */
    const unaAUna = async (pruebas: readonly string[]): Promise<Tanda[]> => {
      const todas = (await Promise.all(pruebas.map((p) => ordenesPara(dir, [p])))).flat();
      return [...new Map(todas.map((t) => [`${t.carpeta}\0${t.ordenes.join('\0')}`, t])).values()];
    };

    const fijas: Tanda[] = (o.orden === undefined ? [...(o.respaldo ?? [])] : [o.orden]).map((orden) => ({ carpeta: '', ordenes: [orden], pruebas: [] }));
    let elegidas = o.orden === undefined ? await unaAUna(suyas) : fijas;
    // Sin pruebas propias o sin saber pasarlas, las que ya nombran el código cambiado; si tampoco, las del proyecto.
    const nombran = new Map<string, Set<string>>();
    for (const archivo of codigo) nombran.set(archivo, new Set(await pruebasQueNombran(dir, archivo)));
    const vecinas = [...new Set([...nombran.values()].flatMap((s) => [...s]))].filter((p) => !suyas.includes(p));
    // Las que no caben tampoco se consultan: lo que solo ellas vigilen quedará en duda.
    for (const p of vecinas.splice(MAX_RELACIONADAS)) sinVoz.add(p);
    if (elegidas.length === 0) elegidas = await unaAUna(vecinas);
    if (elegidas.length === 0) elegidas = fijas;
    if (elegidas.length === 0) {
      m.sinCambio = suyas.length === 0 ? 'sin-pruebas' : 'no-medido';
      notas.push('No sé cómo ejecutar las pruebas de este proyecto: indícalo con --orden');
      return acabar();
    }
    const tandas = await sanas(elegidas, true);
    for (const [motivo, cuales] of apartadas) notas.push(`No cuentan, porque aquí ${motivo}: ${cuales.join(', ')}`);
    if (suyas.length === 0) m.sinCambio = 'sin-pruebas';
    if (tandas.length === 0) {
      notas.push('Sin ninguna prueba que pase con el código intacto no se puede saber qué vigilan');
      return acabar();
    }
    const topeDe = (t: TandaMedida): number => Math.max(o.minimoMs ?? MINIMO_MS, t.ms * 3);
    /** Si alguna de las pruebas falla con el código como esté ahora. Una que se queda colgada también se ha enterado. */
    const seEnteran = async (cuales: readonly TandaMedida[]): Promise<boolean> => {
      preparadas.clear();
      for (const t of cuales) if (!(await correr(t, topeDe(t))).pasa) return true;
      return false;
    };
    const tardan = (cuales: readonly TandaMedida[]): number => cuales.reduce((n, t) => n + t.ms, 0);

    if (suyas.length > 0) {
      await ponerCodigo(dir, o.base, codigo);
      // Si pasan, pero alguna prueba del cambio no se pudo mirar, quizá sea justo la que lo comprueba.
      m.sinCambio = (await seEnteran(tandas)) ? 'falla' : apartadas.size === 0 ? 'pasa' : 'no-medido';
      await ponerCodigo(dir, o.commit, codigo);
    }

    const conBolsa = (await git(dir, ['grep', '-I', '-l', '-z', '-E', BOLSA]).catch(() => '')).split('\0');
    if (conBolsa.some((a) => esCodigo(a) || /\.mq[45h]$/iu.test(a))) {
      notas.push('Este proyecto puede enviar órdenes de bolsa: su código no se estropea ni en una copia');
      return acabar();
    }
    const textos = new Map<string, string>();
    const porArchivo: Averia[][] = [];
    for (const archivo of codigo.filter((a) => enCommit.has(a))) {
      const texto = await readFile(path.join(dir, archivo), 'utf8');
      textos.set(archivo, texto);
      porArchivo.push(averiasDe(archivo, texto, await lineasDe(dir, o.base, o.commit, archivo)));
    }
    m.posibles = lineasConAverias(porArchivo);
    const nombradoPor = (archivo: string, pruebas: Iterable<string>): boolean => [...pruebas].some((p) => nombran.get(archivo)?.has(p) === true);
    // Si las pruebas de un archivo son justo las que no se pueden pasar, estropearlo no enseñaría nada.
    const ciegos = codigo.filter((a) => nombradoPor(a, sinVoz) && !nombradoPor(a, tandas.flatMap((t) => t.pruebas)));
    if (ciegos.length > 0) notas.push(`Sin medir, porque sus pruebas no cuentan aquí: ${ciegos.join(', ')}`);
    const medibles = porArchivo.map((lista) => lista.filter((a) => !ciegos.includes(a.archivo)));
    const muestra = elegirAverias(medibles, MAX_AVERIAS);
    const probar = async (a: Averia, cuales: readonly TandaMedida[]): Promise<boolean> => {
      const texto = textos.get(a.archivo) as string;
      const ruta = path.join(dir, a.archivo);
      await writeFile(ruta, texto.slice(0, a.desde) + a.nuevo + texto.slice(a.hasta));
      try {
        return await seEnteran(cuales);
      } finally {
        await writeFile(ruta, texto);
      }
    };
    const vivas: Array<{ a: Averia; vistas: Set<TandaMedida> }> = [];
    for (const a of muestra) {
      // Primero, las pruebas que nombran ese archivo: suelen bastar, y así cada avería cuesta poco.
      const suyos = nombran.get(a.archivo) as Set<string>;
      const cerca = tandas.filter((t) => t.pruebas.some((p) => suyos.has(p)));
      const cuales = cerca.length > 0 ? cerca : tandas;
      if (queda() < tardan(cuales)) break;
      m.probadas += 1;
      if (!(await probar(a, cuales))) vivas.push({ a, vistas: new Set(cuales) });
    }
    if (m.probadas < muestra.length) notas.push(`Se acabó el tiempo: se probaron ${m.probadas} averías de ${muestra.length}`);

    // Otra prueba puede vigilar esa línea aunque no nombre el archivo o no sea del cambio: se le pregunta antes de llamarlo hueco.
    const usadas = new Set(tandas.flatMap((t) => t.pruebas));
    preparadas.clear();
    const otras = vivas.length === 0 || o.orden !== undefined ? [] : await sanas(await unaAUna(vecinas.filter((p) => !usadas.has(p))), false);
    for (const { a, vistas } of vivas) {
      const faltan = [...tandas.filter((t) => !vistas.has(t)), ...otras];
      const daTiempo = queda() >= tardan(faltan);
      if (daTiempo && faltan.length > 0 && (await probar(a, faltan))) continue;
      if (!daTiempo || nombradoPor(a.archivo, sinVoz)) {
        m.dudosas += 1;
        continue;
      }
      const texto = textos.get(a.archivo) as string;
      const empieza = texto.lastIndexOf('\n', a.desde - 1) + 1;
      const recorte = (t: string): string => (t.split('\n')[0] as string).trim().slice(0, 160);
      m.huecos.push({ archivo: a.archivo, linea: a.linea, antes: recorte(texto.slice(empieza)), ahora: recorte(texto.slice(empieza, a.desde) + a.nuevo + texto.slice(a.hasta)) });
    }
    if (m.probadas > vivas.length && (await seEnteran(tandas))) notas.push('Las pruebas dejan restos y ya no pasan con el código intacto: puede haber menos averías detectadas de las que dice');
    return acabar();
  } finally {
    await borrarCarpeta(dir).catch(() => {});
  }
}

/** Deja los archivos de código como estaban en `version`; los que allí no existían se quitan. No toca las pruebas. */
async function ponerCodigo(dir: string, version: string, archivos: readonly string[]): Promise<void> {
  const habia = new Set((await git(dir, ['ls-tree', '-r', '--name-only', '-z', version])).split('\0'));
  for (const archivo of archivos) {
    if (habia.has(archivo)) await git(dir, ['--literal-pathspecs', 'checkout', '--quiet', version, '--', archivo]);
    else await borrarCarpeta(path.join(dir, archivo));
  }
}

/** Pruebas que importan ese archivo o lo nombran entre comillas. */
async function pruebasQueNombran(dir: string, archivo: string): Promise<string[]> {
  const suelto = path.posix.basename(archivo).replace(/\.[^.]+$/u, '');
  // `index` y parecidos se importan por el nombre de su carpeta.
  const nombre = /^(?:index|__init__|main|mod)$/u.test(suelto) ? path.posix.basename(path.posix.dirname(archivo)) : suelto;
  if (nombre === '' || nombre === '.') return [];
  const literal = nombre.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const patron = /\.py$/iu.test(archivo) ? `(from|import)[[:space:]].*${literal}` : `[/'"\`]${literal}([.][a-z]+)?['"\`]`;
  const salida = await git(dir, ['grep', '-I', '-l', '-z', '-E', '-e', patron, 'HEAD']).catch(() => '');
  return salida.split('\0').filter(Boolean).map((l) => l.slice('HEAD:'.length)).filter(esPrueba);
}

const enUnaLinea = (t: string): string => t.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ');

/** El resultado en pocas líneas. Vacío si el cambio no tiene nada que medir. */
export function lineasDeMedida(m: Medida): string[] {
  if (m.sinCambio === 'no-medido' && m.posibles === 0 && m.nota?.startsWith('El cambio no toca código')) return [];
  const l: string[] = [];
  if (m.sinCambio === 'falla') l.push('Sin el cambio, sus pruebas fallan: lo comprueban.');
  if (m.sinCambio === 'pasa') l.push('Las pruebas del cambio pasan también sin el cambio: no lo comprueban (es normal si solo reordena código).');
  if (m.sinCambio === 'sin-pruebas') l.push('El cambio no trae pruebas nuevas ni modificadas.');
  if (m.probadas > 0) l.push(`Averías puestas a propósito en las líneas cambiadas: ${m.probadas - m.huecos.length - m.dudosas} de ${m.probadas} detectadas.`);
  if (m.dudosas > 0) l.push(`De ${m.dudosas} no se sabe: quizá las detecte una prueba que no se pudo pasar aquí.`);
  if (m.huecos.length > 0) {
    l.push('Ninguna prueba se entera de:');
    for (const h of m.huecos.slice(0, MAX_HUECOS_VISIBLES)) l.push(`- ${enUnaLinea(h.archivo)}:${h.linea}: «${enUnaLinea(h.antes)}» cambiado por «${enUnaLinea(h.ahora)}»`);
    if (m.huecos.length > MAX_HUECOS_VISIBLES) l.push(`- y ${m.huecos.length - MAX_HUECOS_VISIBLES} más (--json las enseña todas)`);
  }
  if (m.nota !== null) l.push(`${enUnaLinea(m.nota)}.`);
  return l;
}
