import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { comprobar } from '../director/comprobar.js';
import { archivosEntre, borrarCarpeta, clonar } from '../director/copia.js';
import { CARPETAS_DEPENDENCIAS, enlazarNodeModules, entornoSaneado, git } from '../encargo/worktree.js';
import { averiasDe, elegirAverias, lineasConAverias, sintaxisValida, type Averia } from './averias.js';
import { esCodigo, esPrueba, ordenesPara, PYTHON, type Tanda } from './ordenes.js';

export const TIEMPO_MEDIDA_MS = 3 * 60_000;
export const MAX_AVERIAS = 20;
/** Los que se enseñan: una lista larga acaba en decenas de pruebas de relleno. */
const MAX_HUECOS_VISIBLES = 3;
/** Archivos de pruebas ya existentes que se consultan antes de dar por bueno un hueco. */
const MAX_RELACIONADAS = 6;
/** Módulos que usan el archivo cambiado y cuyas pruebas también se buscan. */
const MAX_INTERMEDIOS = 5;
/** Un archivo de pruebas que gasta más de una sexta parte del tiempo se aparta: con él, casi no se podría probar nada. */
const PARTE_POR_PRUEBA = 6;
/** Antes, todas tienen un turno corto: así las lentas no dejan sin tiempo a las rápidas. */
const PARTE_PRIMER_TURNO = 30;
/** Lo mínimo que se espera a unas pruebas con el código estropeado antes de darlas por colgadas. */
const MINIMO_MS = 10_000;

const EsquemaHueco = z.object({ archivo: z.string(), linea: z.number(), antes: z.string(), ahora: z.string() });
export const EsquemaMedida = z.object({
  base: z.string(),
  commit: z.string(),
  /**
   * Qué hacen las pruebas del cambio cuando se quita el cambio. `pasa`: no lo comprueban. `nuevo`: ni llegan a cargar, porque lo
   * que usan no existía; le pasaría también a una prueba que no comprobara nada.
   */
  sinCambio: z.enum(['falla', 'pasa', 'nuevo', 'sin-pruebas', 'no-medido']),
  /** Líneas cambiadas que admiten una avería, cuántas se estropearon y cuáles no detectó ninguna prueba consultada. */
  posibles: z.number(),
  probadas: z.number(),
  huecos: z.array(EsquemaHueco),
  /** De las que no se sabe: falta por pasar una prueba que quizá las detecte, o el resultado no es de fiar. */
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

/** Con esto en el código, o entre las dependencias, estropear una condición podría mandar una orden de verdad. */
const BOLSA = [
  '(order_(market|limit)[a-z_]*|order_send|OrderSend|place_order|placeOrder|submit_order|submitOrder|create[A-Za-z]*Order|create_([a-z]+_)*order)[[:space:]]*[(]',
  '(^|[^[:alnum:]_])(import|from)[[:space:]]+(MetaTrader5|ccxt|binance|ib_insync|ibapi|alpaca|oandapyV20)([^[:alnum:]_]|$)',
  `['"](ccxt|@alpacahq/[a-z-]+|node-binance-api|binance-api-node|binance|python-binance|MetaTrader5)['"]`,
  '^(ccxt|MetaTrader5|python-binance|binance-connector|binance-sdk-[a-z-]+|ib_insync|ibapi|alpaca-py|oandapyV20)([^[:alnum:]_-]|$)',
].join('|');
const DECLARA_DEPENDENCIAS = /(?:^|\/)(?:package\.json|requirements[^/]*\.txt|pyproject\.toml|Pipfile|setup\.cfg)$/iu;

/** Lo que dicen las pruebas cuando les falta lo que importan, y cuando de verdad han comprobado algo. */
const NO_EXISTE = /ERR_MODULE_NOT_FOUND|Cannot find module|Failed to (?:resolve import|load url)|does not provide an export|ModuleNotFoundError|ImportError|is not a (?:function|constructor)|has no attribute/u;
const COMPROBO = /AssertionError|ERR_ASSERTION|\bexpect\(|^\s*Expected\b|^E\s+assert\b/mu;

/** Un proyecto verde por no haber ejecutado nada no demuestra nada. */
const CERO_PRUEBAS = /\bRan 0 tests\b|^(?:#|ℹ) tests 0$|\bno tests? (?:found|ran)\b|\bno test files? found\b|\bcollected 0 items\b/imu;

/** Una comprobación del director que ejecuta pruebas; compilar o repasar el estilo no dice si algo las vigila. */
const PARECE_DE_PRUEBAS = /test|jest|mocha|\bava\b|\btap\b|spec|prueba/iu;

/** Señales de que se ejecutó alguna prueba, en lo que escriben los programas habituales. */
const EJECUTO = /^(?:#|ℹ) tests [1-9]|^\s*(?:Tests|Test Files):?\s+.*[1-9]|\b[1-9]\d* (?:passing|failing|passed|failed)\b|\bRan [1-9]\d* tests?\b|^(?:not )?ok \d/imu;
/** El compilador, dentro de una orden que además pasa las pruebas. */
const NO_COMPILA = /\berror TS\d+\b/u;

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
  /** Lo que tardan las pruebas con el código intacto, sin contar la preparación. */
  ms: number;
}

/** Todas y, al acabar, las que se hayan ido apuntando en `despues`. */
function* cadaUnaYLasLentas<T>(todas: readonly T[], despues: ReadonlySet<T>): Generator<T> {
  yield* todas;
  yield* despues;
}

const claveDe = (t: Tanda): string => `${t.carpeta}\0${t.ordenes.join('\0')}`;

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
    /** Paquetes del propio proyecto que las pruebas cargarían del original: allí ni se quita el cambio ni se estropea nada. */
    const delOriginal = new Set<string>();
    const enlazar = async (carpeta: string): Promise<void> => {
      if (enlazadas.has(carpeta)) return;
      enlazadas.add(carpeta);
      for (const fuente of fuentes) {
        const conDependencias = await Promise.all(CARPETAS_DEPENDENCIAS.map((c) => lstat(path.join(fuente, carpeta, c)).then((i) => i.isDirectory(), () => false)));
        if (!conDependencias.includes(true)) continue;
        for (const p of await paquetesPropios(fuente, carpeta, codigo)) delOriginal.add(p);
        await enlazarNodeModules(path.join(fuente, carpeta), path.join(dir, carpeta));
        break;
      }
      if (codigo.some((a) => /\.py$/iu.test(a))) for (const p of await editables(path.join(dir, carpeta), entornoPara(dir, carpeta), fuentes)) delOriginal.add(p);
    };
    await enlazar('');

    /** Lo ya preparado (compilar, por ejemplo) con el código como está ahora: vale para todas las pruebas de esa carpeta. */
    const preparadas = new Set<string>();
    /** Lo que tarda cada preparación con el código intacto. */
    const preparar = new Map<string, number>();
    const previasDe = (t: Tanda): string[] => t.ordenes.slice(0, -1).map((orden) => `${t.carpeta}\0${orden}`);
    interface Pasada { pasa: boolean; ms: number; vacia: boolean; agotada: boolean; salida: string; falla?: string; preparando?: boolean }
    const correr = async (t: Tanda, tiempoMs: number): Promise<Pasada> => {
      const empieza = Date.now();
      const van = (): number => Date.now() - empieza;
      let ultima = { ms: 0, salida: '' };
      for (const [i, orden] of t.ordenes.entries()) {
        const clave = `${t.carpeta}\0${orden}`;
        const previa = i < t.ordenes.length - 1;
        if (previa && preparadas.has(clave)) continue;
        const antes = van();
        const r = await comprobar(orden, path.join(dir, t.carpeta), Math.max(1, tiempoMs - antes), entornoPara(dir, t.carpeta));
        ultima = { ms: van() - antes, salida: r.salida };
        if (!r.pasa) return { ...ultima, pasa: false, vacia: false, agotada: van() >= tiempoMs, falla: orden, preparando: previa };
        if (previa) {
          preparadas.add(clave);
          if (!preparar.has(clave)) preparar.set(clave, ultima.ms);
        }
      }
      return { ...ultima, pasa: true, vacia: CERO_PRUEBAS.test(ultima.salida), agotada: false };
    };
    const apartadas = new Map<string, string[]>();
    const fallidas = new Set<string>();
    /**
     * De esas pruebas, las que pasan con el código intacto y no tardan demasiado; las demás no pueden decir nada. Cada archivo
     * por separado: así uno que falla en este equipo, o muy lento, no estropea la medida de los otros.
     */
    const sanas = async (tandas: readonly Tanda[], quejarse: boolean): Promise<TandaMedida[]> => {
      const buenas: TandaMedida[] = [];
      // La mitad del tiempo, como mucho, para saber cuáles sirven.
      const hasta = Date.now() + queda() / 2;
      const segundoTurno = new Set<Tanda>();
      for (const t of cadaUnaYLasLentas(tandas, segundoTurno)) {
        await enlazar(t.carpeta);
        // Preparar cuenta aparte: lo gasta la primera, pero sirve a todas.
        const sinPreparar = previasDe(t).some((c) => !preparadas.has(c));
        const tope = tandas.length === 1 || sinPreparar ? hasta - Date.now() : Math.min(total / (segundoTurno.has(t) ? PARTE_POR_PRUEBA : PARTE_PRIMER_TURNO), hasta - Date.now());
        const r: Pasada = tope <= 0 ? { pasa: false, ms: 0, vacia: false, agotada: true, salida: '' } : await correr(t, tope);
        if (r.agotada && tope > 0 && tandas.length > 1 && !sinPreparar && !segundoTurno.has(t)) {
          segundoTurno.add(t);
          continue;
        }
        const lenta = r.pasa && tandas.length > 1 && r.ms > total / PARTE_POR_PRUEBA;
        // Una comprobación del director puede llamarse «test» y no pasar ninguna prueba: tiene que notarse.
        const callada = o.orden === undefined && t.pruebas.length === 0 && !EJECUTO.test(r.salida);
        if (r.pasa && !r.vacia && !lenta && !callada) buenas.push({ ...t, ms: r.ms });
        else {
          fallidas.add(claveDe(t));
          if (!quejarse) continue;
          const preparacion = r.preparando === true ? ` (falla «${r.falla}»)` : '';
          const motivo = tope <= 0 ? 'no dio tiempo a pasarlas' : r.agotada || lenta ? 'tardan demasiado' : r.vacia || (r.pasa && callada) ? 'no ejecutan ninguna prueba' : SIN_HERRAMIENTA.test(r.salida) ? `falta el programa que las ejecuta («${r.falla?.split(' ').slice(0, 3).join(' ')}»)` : `no pasan ni con el código intacto${preparacion}`;
          apartadas.set(motivo, [...(apartadas.get(motivo) ?? []), ...(t.pruebas.length > 0 ? t.pruebas : [`«${t.ordenes.join(' && ')}»`])]);
        }
      }
      return buenas.sort((a, b) => a.ms - b.ms);
    };
    /** Con qué orden se pasa cada prueba. Las que no están, no se sabe cómo pasarlas. */
    const ordenDe = new Map<string, string>();
    /** Una tanda por archivo de pruebas, o una para todos los de un proyecto que no se sabe acotar. */
    const unaAUna = async (pruebas: readonly string[]): Promise<Tanda[]> => {
      const tandas = new Map<string, Tanda>();
      for (const p of pruebas) {
        for (const t of await ordenesPara(dir, [p])) {
          const clave = claveDe(t);
          ordenDe.set(p, clave);
          tandas.set(clave, { ...t, pruebas: [...(tandas.get(clave)?.pruebas ?? []), p] });
        }
      }
      return [...tandas.values()];
    };
    /** Pruebas que la orden entera de su proyecto pasa de verdad. */
    const confirmadas = new Set<string>();
    /** Si esa prueba está entre las que se pasan. Una orden sin lista (la de `--orden`) se supone completa. */
    const seConsulta = (p: string, cuales: readonly Tanda[]): boolean => cuales.some((t) => t.pruebas.length === 0 || (claveDe(t) === ordenDe.get(p) && (t.entera !== true || confirmadas.has(p))));

    const fijas: Tanda[] = (o.orden === undefined ? (o.respaldo ?? []).filter((orden) => PARECE_DE_PRUEBAS.test(orden)) : [o.orden]).map((orden) => ({ carpeta: '', ordenes: [orden], pruebas: [] }));
    const deSuyas = await unaAUna(suyas);
    const nombran = new Map<string, string[]>();
    const indirectas = new Map<string, string[]>();
    /** En un cambio enorme, buscar quién usa cada archivo se comería el tiempo de las pruebas. */
    const sinBuscar = new Set<string>();
    for (const archivo of codigo) {
      if (Date.now() - inicio > total / PARTE_POR_PRUEBA) {
        sinBuscar.add(archivo);
        continue;
      }
      const quienes = await quienesNombran(dir, archivo);
      nombran.set(archivo, quienes.filter(esPrueba));
      const lejos: string[] = [];
      for (const otro of quienes.filter((q) => esCodigo(q) && q !== archivo).slice(0, MAX_INTERMEDIOS)) lejos.push(...(await quienesNombran(dir, otro)).filter(esPrueba));
      indirectas.set(archivo, lejos);
    }
    // Primero las que nombran el código cambiado; después, las que lo usan a través de otro módulo.
    const vecinas = (await unaAUna([...new Set([...[...nombran.values()].flat(), ...[...indirectas.values()].flat()])].filter((p) => !suyas.includes(p)))).slice(0, MAX_RELACIONADAS);
    // Sin pruebas propias o sin saber pasarlas, las que ya existían; si tampoco, las del proyecto.
    const elegidas = o.orden !== undefined ? fijas : [deSuyas, vecinas, fijas].find((t) => t.length > 0) ?? [];
    if (elegidas.length === 0) {
      m.sinCambio = suyas.length === 0 ? 'sin-pruebas' : 'no-medido';
      notas.push('No sé cómo ejecutar las pruebas de este proyecto: indícalo con --orden');
      return acabar();
    }
    const tandas = await sanas(elegidas, true);
    if (delOriginal.size > 0) {
      notas.push(`Las dependencias cargan paquetes de este mismo proyecto desde el original, no desde la copia (${[...delOriginal].join(', ')}): el resultado sería falso`);
      return acabar();
    }
    for (const [motivo, cuales] of apartadas) notas.push(`No cuentan, porque aquí ${motivo}: ${cuales.join(', ')}`);
    const sinOrden = o.orden === undefined && elegidas !== fijas ? suyas.filter((p) => !ordenDe.has(p)) : [];
    if (sinOrden.length > 0) notas.push(`No se pasan, porque no sé cómo o porque instalarían dependencias: ${sinOrden.join(', ')}`);
    if (suyas.length === 0) m.sinCambio = 'sin-pruebas';
    if (tandas.length === 0) {
      notas.push('Sin ninguna prueba que pase con el código intacto no se puede saber qué vigilan');
      return acabar();
    }
    const raiz = await realpath(dir);
    /** Lo que ejecuta el proyecto pudo cambiar un archivo, o su carpeta, por un enlace: escribir o borrar ahí tocaría lo de fuera. */
    const carpetaDentro = async (archivo: string): Promise<void> => {
      // Al quitar o poner un archivo puede faltar su carpeta: se mira la más cercana que exista.
      let carpeta = path.dirname(archivo);
      while (carpeta !== '.' && (await lstat(path.join(dir, carpeta)).catch(() => null)) === null) carpeta = path.dirname(carpeta);
      if ((await realpath(path.join(dir, carpeta))) !== path.join(raiz, carpeta)) throw new Error(`Las pruebas mueven o enlazan ${carpeta}: no se puede medir`);
    };
    const dentro = async (archivo: string): Promise<string> => {
      await carpetaDentro(archivo);
      const ruta = path.join(dir, archivo);
      if (await lstat(ruta).then((i) => i.isSymbolicLink(), () => false)) throw new Error(`Las pruebas enlazan ${archivo}: no se puede medir`);
      return ruta;
    };
    /** Quitar o reponer un archivo que es un enlace no toca aquello a lo que apunta: basta con que su carpeta sea la de la copia. */
    const poner = async (version: string): Promise<void> => {
      for (const a of codigo) await carpetaDentro(a);
      await ponerCodigo(dir, version, codigo);
    };
    const escribir = async (archivo: string, texto: string): Promise<void> => writeFile(await dentro(archivo), texto);
    /** De la orden entera de un proyecto no se sabe qué pasa: si un archivo de pruebas roto no la hace fallar, no lo pasa. */
    const confirmar = async (cuales: readonly TandaMedida[]): Promise<void> => {
      for (const t of cuales.filter((x) => x.entera === true)) {
        for (const p of t.pruebas) {
          if (queda() < t.ms * 3) return;
          const texto = await readFile(await dentro(p), 'utf8');
          await escribir(p, 'throw new Error("nexakit");\nexport {};\n');
          const r = await correr(t, Math.min(Math.max(o.minimoMs ?? MINIMO_MS, t.ms * 3), queda())).finally(() => escribir(p, texto));
          preparadas.clear();
          if (!r.pasa && !r.agotada) confirmadas.add(p);
        }
      }
    };
    await confirmar(tandas);
    const noPasadas = tandas.filter((t) => t.entera === true).flatMap((t) => t.pruebas.filter((p) => !confirmadas.has(p)));
    if (noPasadas.length > 0) notas.push(`No consta que la orden del proyecto pase: ${noPasadas.join(', ')}`);
    /** Pruebas del cambio que no se han podido mirar: quizá sean justo las que lo vigilan. */
    const sinPasar = suyas.filter((p) => !seConsulta(p, tandas));
    const msDe = (claves: Iterable<string>): number => [...claves].reduce((n, c) => n + (preparar.get(c) ?? 0), 0);
    const topeDe = (t: TandaMedida): number => Math.max(o.minimoMs ?? MINIMO_MS, (t.ms + msDe(previasDe(t))) * 3);
    const tardan = (cuales: readonly TandaMedida[]): number => cuales.reduce((n, t) => n + t.ms, 0) + msDe(new Set(cuales.flatMap(previasDe)));
    type Visto = 'falla' | 'pasa' | 'no-compila' | 'vacia' | 'sin-tiempo';
    /**
     * Qué dice esa prueba del código como está ahora. Una que se queda colgada también se ha enterado, salvo que la corte el final
     * del tiempo. Si lo que falla es la preparación (compilar), o no quedan pruebas que pasar, no llegó a mirarlo ninguna.
     */
    const mirar = async (t: TandaMedida, hasta = limite): Promise<{ visto: Visto; salida: string }> => {
      const resto = hasta - Date.now();
      if (resto <= 0) return { visto: 'sin-tiempo', salida: '' };
      const r = await correr(t, Math.min(topeDe(t), resto));
      const compilando = r.preparando === true || (NO_COMPILA.test(r.salida) && !EJECUTO.test(r.salida));
      const visto = r.pasa ? (r.vacia ? 'vacia' : 'pasa') : r.agotada && resto < topeDe(t) ? 'sin-tiempo' : compilando ? 'no-compila' : 'falla';
      return { visto, salida: r.salida };
    };
    /** Lo primero que no sea pasar; sin pruebas que pasar, quizá otra diga algo. */
    const mirarTodas = async (cuales: readonly TandaMedida[], hasta = limite): Promise<Visto> => {
      preparadas.clear();
      let vacias = false;
      for (const t of cuales) {
        const { visto } = await mirar(t, hasta);
        if (visto === 'vacia') vacias = true;
        else if (visto !== 'pasa') return visto;
      }
      return vacias ? 'vacia' : 'pasa';
    };

    if (suyas.length > 0) {
      await poner(o.base);
      preparadas.clear();
      const pasan: string[] = [];
      const vistos = new Set<Visto | 'nuevo'>();
      for (const t of tandas.filter((x) => suyas.some((p) => seConsulta(p, [x])))) {
        const { visto, salida } = await mirar(t);
        if (visto === 'pasa') pasan.push(...t.pruebas.filter((p) => suyas.includes(p)));
        vistos.add(visto === 'no-compila' || (visto === 'falla' && NO_EXISTE.test(salida) && !COMPROBO.test(salida)) ? 'nuevo' : visto);
        if (vistos.has('falla') || visto === 'sin-tiempo') break;
      }
      m.sinCambio = vistos.has('falla') ? 'falla' : vistos.has('sin-tiempo') || vistos.has('vacia') ? 'no-medido' : vistos.has('nuevo') ? 'nuevo' : sinPasar.length > 0 ? 'no-medido' : 'pasa';
      if (m.sinCambio === 'nuevo' && pasan.length > 0) notas.push(`Pasan igual sin el cambio: ${pasan.join(', ')}`);
      await poner(o.commit);
    }

    // `git grep` sale con 1 cuando no encuentra nada; con cualquier otro fallo no se sabe, y ante la duda no se estropea.
    const conBolsa = await git(dir, ['grep', '-I', '-l', '-z', '-E', '-e', BOLSA]).then((s) => s.split('\0'), (error: unknown) => (((error as Error).cause as { code?: unknown } | undefined)?.code === 1 ? [] : null));
    if (conBolsa === null || conBolsa.some((a) => esCodigo(a) || DECLARA_DEPENDENCIAS.test(a) || /\.mq[45h]$/iu.test(a))) {
      notas.push(conBolsa === null ? 'No se pudo comprobar si este proyecto envía órdenes de bolsa: su código no se estropea' : 'Este proyecto puede enviar órdenes de bolsa: su código no se estropea ni en una copia');
      return acabar();
    }
    const textos = new Map<string, string>();
    const porArchivo: Averia[][] = [];
    let protegidas = 0;
    for (const archivo of codigo.filter((a) => enCommit.has(a))) {
      const texto = await readFile(path.join(dir, archivo), 'utf8');
      textos.set(archivo, texto);
      const intocables = new Set<number>();
      porArchivo.push(averiasDe(archivo, texto, await lineasDe(dir, o.base, o.commit, archivo), intocables));
      protegidas += intocables.size;
    }
    if (protegidas > 0) notas.push(`Líneas que no se estropean, porque su función borra, escribe, ejecuta o envía algo: ${protegidas}`);
    m.posibles = lineasConAverias(porArchivo);
    const directas = (archivo: string): string[] => nombran.get(archivo) ?? [];
    // Si las pruebas de un archivo son justo las que no se pueden pasar, estropearlo no enseñaría nada.
    const ciegos = codigo.filter((a) => directas(a).some((p) => fallidas.has(ordenDe.get(p) ?? '')) && !directas(a).some((p) => seConsulta(p, [...tandas, ...vecinas])));
    if (ciegos.length > 0) notas.push(`Sin medir, porque sus pruebas no cuentan aquí: ${ciegos.join(', ')}`);
    const candidatas = elegirAverias(porArchivo.map((lista) => lista.filter((a) => !ciegos.includes(a.archivo))), Infinity);
    const conAveria = (a: Averia): string => {
      const texto = textos.get(a.archivo) as string;
      return texto.slice(0, a.desde) + a.nuevo + texto.slice(a.hasta);
    };
    const probar = async (a: Averia, cuales: readonly TandaMedida[]): Promise<Visto> => {
      await escribir(a.archivo, conAveria(a));
      try {
        return await mirarTodas(cuales);
      } finally {
        await escribir(a.archivo, textos.get(a.archivo) as string);
      }
    };
    const vivas: Array<{ a: Averia; vistas: Set<TandaMedida> }> = [];
    let sinTiempo = false;
    let sinCompilar = 0;
    for (const a of candidatas) {
      if (m.probadas === MAX_AVERIAS) break;
      if (!(await sintaxisValida(a.archivo, textos.get(a.archivo) as string, conAveria(a), PYTHON))) {
        sinCompilar += 1;
        continue;
      }
      // Primero, las pruebas que nombran ese archivo: suelen bastar, y así cada avería cuesta poco.
      const cerca = tandas.filter((t) => directas(a.archivo).some((p) => seConsulta(p, [t])));
      const cuales = cerca.length > 0 ? cerca : tandas;
      const visto = queda() < tardan(cuales) ? 'sin-tiempo' : await probar(a, cuales);
      sinTiempo = visto === 'sin-tiempo';
      if (sinTiempo) break;
      // Lo para el compilador, así que no dice nada de las pruebas: se prueba con otra.
      if (visto === 'no-compila' || visto === 'vacia') {
        sinCompilar += 1;
        continue;
      }
      m.probadas += 1;
      if (visto === 'pasa') vivas.push({ a, vistas: new Set(cuales) });
    }
    if (m.probadas === 0 && sinCompilar > 0) notas.push('Ninguna avería llegó a las pruebas: con todas deja de compilar o de haber pruebas');
    if (sinTiempo) notas.push(`Se acabó el tiempo: se probaron ${m.probadas} averías de ${Math.min(MAX_AVERIAS, candidatas.length)}`);

    // Otra prueba puede vigilar esa línea aunque no nombre el archivo o no sea del cambio: se le pregunta antes de llamarlo hueco.
    preparadas.clear();
    const otras = vivas.length === 0 || o.orden !== undefined ? [] : await sanas(vecinas.filter((t) => !tandas.includes(t as TandaMedida) && !seConsulta(t.pruebas[0] as string, tandas) && !fallidas.has(claveDe(t))), false);
    await confirmar(otras);
    for (const { a, vistas } of vivas) {
      const faltan = [...tandas.filter((t) => !vistas.has(t)), ...otras];
      const visto = faltan.length === 0 ? 'pasa' : queda() < tardan(faltan) ? 'sin-tiempo' : await probar(a, faltan);
      if (visto === 'falla') continue;
      if (visto !== 'pasa' || sinPasar.length > 0 || sinBuscar.has(a.archivo) || directas(a.archivo).some((p) => !seConsulta(p, [...tandas, ...otras])) || (indirectas.get(a.archivo) ?? []).some((p) => fallidas.has(ordenDe.get(p) ?? ''))) {
        m.dudosas += 1;
        continue;
      }
      const texto = textos.get(a.archivo) as string;
      const empieza = texto.lastIndexOf('\n', a.desde - 1) + 1;
      const recorte = (t: string): string => (t.split('\n')[0] as string).trim().slice(0, 160);
      m.huecos.push({ archivo: a.archivo, linea: a.linea, antes: recorte(texto.slice(empieza)), ahora: recorte(conAveria(a).slice(empieza)) });
    }
    if (m.probadas > m.huecos.length + m.dudosas) {
      // Unas pruebas que dejan restos fallarían después con cualquier cosa: lo «detectado» no valdría.
      const intacto = await mirarTodas([...tandas, ...otras], Math.max(limite, Date.now() + total / PARTE_POR_PRUEBA));
      if (intacto === 'sin-tiempo') notas.push('No dio tiempo a comprobar que las pruebas no dejen restos');
      else if (intacto !== 'pasa') {
        m.dudosas = m.probadas - m.huecos.length;
        notas.push('Las pruebas dejan restos y ya no pasan con el código intacto: no se sabe qué detectan de verdad');
      }
    }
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

const escapar = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const sinExtension = (ruta: string): string => ruta.replace(/\.[^./]+$/u, '');

/** Archivos que importan ese o lo nombran entre comillas. */
async function quienesNombran(dir: string, archivo: string): Promise<string[]> {
  const suelto = sinExtension(path.posix.basename(archivo));
  const carpeta = path.posix.dirname(archivo);
  const buscar = async (patron: string): Promise<string[]> =>
    (await git(dir, ['grep', '-I', '-l', '-z', '-E', '-e', patron, 'HEAD']).catch(() => '')).split('\0').filter(Boolean).map((l) => l.slice('HEAD:'.length));
  if (/\.py$/iu.test(archivo)) {
    const nombre = suelto === '__init__' ? path.posix.basename(carpeta) : suelto;
    return nombre === '.' ? [] : buscar(`(from|import)[[:space:]](.*[^[:alnum:]_])?${escapar(nombre)}([^[:alnum:]_]|$)`);
  }
  const comillas = '[\'"`]';
  if (!/^(?:index|main|mod)$/u.test(suelto)) return buscar(`[/'"\`]${escapar(suelto)}([.][a-z]+)?${comillas}`);
  // Hay muchos `index`, y además se importan por su carpeta: se mira a dónde lleva cada ruta.
  const porCarpeta = carpeta === '.' ? '' : `|[/'"\`]${escapar(path.posix.basename(carpeta))}/?${comillas}`;
  const posibles = await buscar(`/${suelto}([.][a-z]+)?${comillas}|${comillas}[.][.]?/?([.][.]/)*${comillas}${porCarpeta}`);
  const lleva = async (quien: string): Promise<boolean> => {
    const texto = await readFile(path.join(dir, quien), 'utf8').catch(() => '');
    return [...texto.matchAll(/['"`]([^'"`\n]+)['"`]/gu)].some((m) => {
      const ruta = m[1] as string;
      if (!ruta.startsWith('.')) return carpeta !== '.' && (ruta === path.posix.basename(carpeta) || sinExtension(ruta) === `${path.posix.basename(carpeta)}/${suelto}`);
      const destino = path.posix.join(path.posix.dirname(quien), ruta).replace(/\/$/u, '');
      return destino === carpeta || sinExtension(destino) === sinExtension(archivo);
    });
  };
  const resultado: string[] = [];
  for (const quien of posibles) if (quien !== archivo && (await lleva(quien))) resultado.push(quien);
  return resultado;
}

/** Paquetes del propio proyecto enlazados en `node_modules` que las pruebas cargarían de `fuente` y no de la copia, si el cambio los toca. */
async function paquetesPropios(fuente: string, carpeta: string, codigo: readonly string[]): Promise<string[]> {
  const raiz = await realpath(fuente);
  const propios: string[] = [];
  const modulos = path.join(fuente, carpeta, 'node_modules');
  const entradas = await readdir(modulos).catch(() => []);
  const conAmbito = await Promise.all(entradas.filter((n) => n.startsWith('@')).map(async (n) => (await readdir(path.join(modulos, n)).catch(() => [])).map((x) => `${n}/${x}`)));
  for (const nombre of [...entradas, ...conAmbito.flat()]) {
    const ruta = path.join(modulos, nombre);
    if (!(await lstat(ruta).then((i) => i.isSymbolicLink(), () => false))) continue;
    const real = await realpath(ruta).catch(() => null);
    // Un enlace roto no carga nada.
    if (real === null) continue;
    const destino = path.relative(raiz, real).replaceAll('\\', '/');
    if (path.isAbsolute(destino) || destino.startsWith('..') || /(?:^|\/)node_modules(?:\/|$)/u.test(destino)) continue;
    if (destino === '' || codigo.some((a) => a.startsWith(`${destino}/`))) propios.push(nombre);
  }
  return propios;
}

/** Instalaciones de Python en modo editable que apuntan a `raices`: con ellas se carga el código original, esté donde esté el entorno. */
async function editables(cwd: string, entorno: NodeJS.ProcessEnv, raices: readonly string[]): Promise<string[]> {
  const salida = await new Promise<string>((resolve) => {
    const orden = 'import site, sys; print("\\n".join([*site.getsitepackages(), site.getusersitepackages(), *[p for p in sys.path if p]]))';
    // El primero del PATH del proyecto, como en las pruebas.
    execFile(PYTHON, ['-c', orden], { cwd, env: { ...entorno, PYTHONIOENCODING: 'utf-8' }, windowsHide: true, timeout: 10_000 }, (_error, stdout) => resolve(stdout));
  });
  const normal = (t: string): string => t.replace(/[\\/]+/gu, '/').toLowerCase();
  const buscadas = (await Promise.all(raices.map(async (r) => [r, await realpath(r).catch(() => r)]))).flat().map(normal);
  const propios = new Set<string>();
  for (const sitio of new Set(salida.split(/\r?\n/u).filter(Boolean))) {
    for (const nombre of (await readdir(sitio).catch(() => [])).filter((n) => /\.(?:pth|egg-link)$|^__editable__.*\.py$/u.test(n))) {
      const texto = normal(await readFile(path.join(sitio, nombre), 'utf8').catch(() => ''));
      if (buscadas.some((b) => texto.includes(b))) propios.add(nombre);
    }
  }
  return [...propios];
}

const enUnaLinea = (t: string): string => t.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ');

/** El resultado en pocas líneas. Vacío si el cambio no tiene nada que medir. */
export function lineasDeMedida(m: Medida): string[] {
  if (m.sinCambio === 'no-medido' && m.posibles === 0 && m.nota?.startsWith('El cambio no toca código')) return [];
  const l: string[] = [];
  if (m.sinCambio === 'falla') l.push('Sin el cambio, sus pruebas fallan, como debe ser.');
  if (m.sinCambio === 'pasa') l.push('Las pruebas del cambio pasan también sin el cambio: no lo comprueban (es normal si solo reordena código).');
  if (m.sinCambio === 'nuevo') l.push('Sin el cambio, sus pruebas ni cargan, porque usan código nuevo: eso solo no demuestra que lo comprueben.');
  if (m.sinCambio === 'sin-pruebas') l.push('El cambio no trae pruebas nuevas ni modificadas.');
  if (m.probadas > 0) l.push(`Averías puestas a propósito en las líneas cambiadas: ${m.probadas - m.huecos.length - m.dudosas} de ${m.probadas} detectadas.`);
  if (m.dudosas > 0) l.push(`De ${m.dudosas} no se sabe: la prueba que lo diría no se pudo pasar aquí, o su resultado no es de fiar.`);
  if (m.huecos.length > 0) {
    l.push('Ninguna de las pruebas consultadas se entera de:');
    for (const h of m.huecos.slice(0, MAX_HUECOS_VISIBLES)) l.push(`- ${enUnaLinea(h.archivo)}:${h.linea}: «${enUnaLinea(h.antes)}» cambiado por «${enUnaLinea(h.ahora)}»`);
    if (m.huecos.length > MAX_HUECOS_VISIBLES) l.push(`- y ${m.huecos.length - MAX_HUECOS_VISIBLES} más (--json las enseña todas)`);
  }
  if (m.nota !== null) l.push(`${enUnaLinea(m.nota)}.`);
  return l;
}
