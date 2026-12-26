import { lstatSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { z } from 'zod';
import { escaparMarkdown, escribirConsolidado, type HallazgoConsolidado, hallazgosDe, hallazgosGuardados } from './consolidar.js';
import { CLAVES_VENTANA, estadoCuota, fechaCuota, leerCuotas, nombreCuota, NOMBRES_VENTANA, sinCuota, UMBRAL_CUOTA_BAJA, ventanasCuota } from './cuotas.js';
import * as ejecutor from './ejecutor.js';
import type { CambioRecorrido, Recorrido } from './enrutador.js';
import { describirPlan, ejecutarBanco, planificarBanco, verificarPlanAprobado, type EjecucionMedida, type ResultadoBanco } from './banco/ejecutar.js';
import { ResultadoValoracion } from './encargo/evidencia.js';
import { encargoEnCurso, procesoVivo } from './encargo/candado.js';
import { type FabricasConectores, type InformeEncargo, type OpcionesEncargo, ejecutarEncargo, leerInformeEncargo, RE_ID_ENCARGO, valorarEncargo } from './encargo/ejecutar.js';
import { DIFICULTADES, esDificultad, esTipoEncargo, TIPOS_ENCARGO } from './encargo/reparto.js';
import { ErrorEntorno, ErrorFabrica } from './errores.js';
import { cargar } from './evidencia.js';
import { claveEstacion, IAExterna } from './esquemas.js';
import { esCriterio, guardarPreferencias, leerPreferencias } from './preferencias.js';
import { consumirPlanBanco, guardarPlanBanco, nombreRepo } from './rastro.js';
import {
  cerrarConectores,
  consultarCatalogos,
  crearConectoresDesdeEntorno,
  EsquemaCambios,
  limpiar,
  lanzarAprobado,
  leerSinEnlaces,
  mensajeDe,
  proponerEnRaiz,
  raizDelRepo,
} from './sesion.js';
import { aprenderDeVeredictos, EsquemaVeredictos, type Veredicto } from './veredictos.js';

export interface IoCli {
  out: (texto: string) => unknown;
  err: (texto: string) => unknown;
}

export interface OpcionesCli {
  /** Carpeta personal donde vive `~/.nexakit`; por defecto la de la persona. */
  homeDirectory?: string;
  /** Variables de entorno; por defecto las del proceso. */
  environment?: NodeJS.ProcessEnv;
  /** Carpeta desde la que se busca el repo; por defecto la actual. */
  cwd?: string;
  /** Termina el proceso con un código; por defecto `process.exit`. */
  salir?: (codigo: number) => void;
  /** Cada cuánto se mira el estado al lanzar o al esperar, en milisegundos. */
  sondeoMs?: number;
  /** Solo para pruebas: cuántos milisegundos dura un minuto de `--tiempo` en `esperar`. */
  minutoMs?: number;
  /** Solo para pruebas: conectores falsos y ajustes de `encargar` (nunca se lanza una CLI real). */
  encargo?: { conectores?: FabricasConectores; recomendar?: OpcionesEncargo['recomendar']; graciaMs?: number; intervaloActivoMs?: number };
}

const AYUDA = `Uso: nexakit fabrica proponer --base <rama> [--foco <texto>] [--completa] [--json]
     nexakit fabrica lanzar --huella <huella> [--cambios <archivo.json>] [--json]
     nexakit fabrica estado --id <id> [--json]
     nexakit fabrica resultado --id <id> [--veredictos <archivo.json>] [--json]
     nexakit fabrica cancelar --id <id>
     nexakit fabrica esperar --id <id> [--tiempo <min>] [--json]
     nexakit fabrica preferencias [--criterio calidad|barato] [--revision-cruzada sí|no] [--json]
     nexakit cuotas [--json]
     nexakit encargar --ia codex|antigravity|auto --encargo <archivo.md> [--modelo <modelo>] [--esfuerzo <esfuerzo>]
                      [--tipo <tipo>] [--dificultad facil|normal|dificil]
                      [--ordenes <archivo.json>] [--tiempo <min>] [--json]
     nexakit encargar esperar --id <id> [--tiempo <min>] [--json]
     nexakit encargar valorar --id <id> --resultado aplicado|corregido|descartado [--nota <qué corregiste>]
     nexakit fabrica banco planificar [--fase 1|2] [--estacion <estacion>] [--ia codex|antigravity] [--json]
     nexakit fabrica banco ejecutar --huella <huella> [--json]

proponer lee el diff contra la rama base, consulta los modelos disponibles y muestra el
recorrido de revisión: estaciones, IA, modelo, esfuerzo, órdenes permitidas y huella. Cada
modelo externo se elige con la evidencia medida, el umbral del riesgo y el criterio global;
sin datos manda la tabla manual y se avisa de que conviene medir. Un cambio pequeño y sin nada
delicado lleva una revisión corta; --completa lleva todas las estaciones.
preferencias muestra o guarda el criterio global y la revisión cruzada (por defecto, barato y sí).
cuotas consulta a Codex y a Antigravity sin iniciar turnos.
lanzar ejecuta ese recorrido en primer plano si la huella coincide con la propuesta y el
diff sigue siendo el mismo; muestra el progreso y, al terminar, la ruta de consolidado.md.
  --cambios es un JSON con una lista de { "estacion", "quitar"?, "ia"?, "modelo"?, "esfuerzo"? }.
  Usa codigo-codex o codigo-antigravity en "estacion" para ajustar una revisión adicional.
estado y resultado consultan un recorrido por su id; cancelar lo interrumpe (Ctrl+C también).
esperar espera a que termine un recorrido lanzado en otro proceso (por ejemplo, desde el servidor MCP) y muestra su estado
y la ruta de consolidado.md. Pensada para lanzarla en segundo plano y recibir el aviso al terminar.
  --tiempo son los minutos máximos de espera (entero de 1 a 240; por defecto 60 en la fábrica y 130 en encargar).
  --veredictos es un JSON con una lista de { "clave", "verificado": "real" | "falso" | "dudoso" }, con las claves de
  consolidado.md: los reales y los falsos actualizan la evidencia de cada modelo que reportó el hallazgo.
banco mide los modelos con casos con fallos sembrados y suma el resultado a la evidencia. planificar no ejecuta
nada: muestra las llamadas, el coste estimado y la huella, y guarda el plan en ~/.nexakit/fabrica/banco-plan.json.
Con --ia solo planifica los modelos de esa IA.
ejecutar solo lanza ese plan guardado si la huella coincide, en primer plano, y lo consume antes de empezar. La fase 1 mide
cada modelo con su esfuerzo más bajo; la fase 2 (necesita la fase 1) mide los finalistas por estación (el mejor par de cada IA y los mejores restantes hasta 3).
encargar delega una tarea de programación en Codex o Antigravity. La IA escribe solo en una copia aislada del repo (un git
worktree de HEAD en ~/.nexakit/encargos/<id>/repo, que se borra siempre) y la orden devuelve el diff en
~/.nexakit/encargos/<id>/cambios.diff, listo para «git apply», junto con informe.json y el resumen de la IA. Nunca escribe en tu repo:
tú revisas el diff y lo aplicas. Los cambios sin commit no se copian (parte de HEAD); una escritura fuera de la copia, un enlace
simbólico hacia fuera o un cambio en .git, .claude, .codex, .gemini, .agents, .nexakit, .vscode, .husky o .github/workflows dejan
el encargo «invalido» sin diff. Puede correr un encargo por IA a la vez. Los recorridos son exclusivos.
  --ia auto reparte por tipo de tarea (tabla de reparto y encargos valorados, siempre con la versión más nueva que ofrezca cada IA), salta la IA ocupada o sin cuota y aprende de las valoraciones con el criterio global (ver fabrica preferencias).
  --tipo acepta ${TIPOS_ENCARGO.join(', ')}. Decide la IA, el modelo y el esfuerzo. Si se omite, se deduce del texto.
  --dificultad mueve ese esfuerzo un nivel, entre low y xhigh, y la calidad que se exige; por defecto, normal.
  --encargo es el archivo con el texto (objetivo, archivos, criterio de hecho y pruebas); admite hasta 1 MiB.
  --ordenes es un JSON con una lista de órdenes exactas que se añaden a «npm test» y «npm run typecheck» del repo.
  Antigravity escribe solo en la copia y no ejecuta órdenes (su sandbox deja la copia en solo lectura): las pruebas las ejecutas tú. Codex ejecuta dentro de su sandbox.
  --tiempo son los minutos máximos (entero de 1 a 120; por defecto 20). Ctrl+C cancela y borra la copia.
encargar esperar espera a que termine un encargo lanzado en otro proceso (fabrica_encargar del servidor MCP) y muestra su
informe y la ruta de cambios.diff. Si el proceso que lo ejecutaba muere sin informe, sale con 1 en vez de esperar en vano.
encargar valorar registra cómo terminó la integración del encargo. Usa el id que imprime encargar. Con --nota, los
siguientes encargos parecidos del repo reciben lo que hubo que corregir.
Los encargos inválidos, fallidos, con tiempo agotado o sin cambios solo admiten descartado.
Códigos de salida: 0 bien, 1 fallo de estación o escritura detectada, 2 argumentos inválidos, 3 espera agotada (esperar).
Con encargar y encargar esperar, 0 solo si el estado es «ok» o «sin-cambios».
`;

/** Línea de uso de cada orden, para mostrarla tras un error en vez de toda la ayuda. */
const USOS: Record<string, string> = {
  proponer: 'Uso: nexakit fabrica proponer --base <rama> [--foco <texto>] [--completa] [--json]',
  lanzar: 'Uso: nexakit fabrica lanzar --huella <huella> [--cambios <archivo.json>] [--json]',
  estado: 'Uso: nexakit fabrica estado --id <id> [--json]',
  resultado: 'Uso: nexakit fabrica resultado --id <id> [--veredictos <archivo.json>] [--json]',
  cancelar: 'Uso: nexakit fabrica cancelar --id <id>',
  esperar: 'Uso: nexakit fabrica esperar --id <id> [--tiempo <min>] [--json]',
  'encargar esperar': 'Uso: nexakit encargar esperar --id <id> [--tiempo <min>] [--json]',
  preferencias: 'Uso: nexakit fabrica preferencias [--criterio calidad|barato] [--revision-cruzada sí|no] [--json]',
  cuotas: 'Uso: nexakit cuotas [--json]',
  encargar: 'Uso: nexakit encargar --ia codex|antigravity|auto --encargo <archivo.md> [--modelo <modelo>] [--esfuerzo <esfuerzo>] [--tipo <tipo>] [--dificultad facil|normal|dificil] [--ordenes <archivo.json>] [--tiempo <min>] [--json]',
  'encargar valorar': 'Uso: nexakit encargar valorar --id <id> --resultado aplicado|corregido|descartado [--nota <qué corregiste>]',
  'banco planificar': 'Uso: nexakit fabrica banco planificar [--fase 1|2] [--estacion <estacion>] [--ia codex|antigravity] [--json]',
  'banco ejecutar': 'Uso: nexakit fabrica banco ejecutar --huella <huella> [--json]',
};
const USO_GENERAL = 'Uso: nexakit fabrica proponer|lanzar|estado|resultado|cancelar|esperar|preferencias|banco, o nexakit encargar';
const PIE_AYUDA = 'Usa --help para ver la ayuda completa.';

/** Mensaje de un error de uso: el mensaje, el uso de la orden afectada (si se conoce) y cómo ver la ayuda. */
const errorDeUso = (mensaje: string, orden?: string): string =>
  `${mensaje}\n${orden !== undefined && Object.hasOwn(USOS, orden) ? (USOS[orden] as string) : USO_GENERAL}\n${PIE_AYUDA}\n`;

const NOTA_CLAUDE = 'la ejecuta la sesión de Claude';
const SONDEO_MS = 1000;
const MAX_BYTES_CAMBIOS = 1024 * 1024;

/** Argumentos inválidos: salida con código 2. */
class ErrorUso extends Error {}

/**
 * Texto de una sola línea: `limpiar` deja pasar `\n` y `\t`, y un nombre de modelo con ellos partiría una celda, una
 * explicación o un aviso y permitiría colar una línea «Aviso:» o una fila de la tabla falsas.
 */
const enUnaLinea = (texto: string): string => limpiar(texto).replace(/[\r\n\t\p{Zl}\p{Zp}]+/gu, ' ');

const celda = (texto: string): string => escaparMarkdown(enUnaLinea(texto));

const COLUMNAS_EXPLICACION = 160;

/** Recorta a `max` columnas (caracteres) con «…» al final si no cabe. */
function recortar(texto: string, max: number): string {
  const letras = [...texto];
  return letras.length <= max ? texto : `${letras.slice(0, max - 1).join('')}…`;
}

// ---------------------------------------------------------------------------------------------
// Formato

export function tablaRecorrido(r: Recorrido): string[] {
  const lineas = [
    `Recorrido propuesto, huella ${r.huella}`,
    `Base: ${limpiar(r.basePedida)} (${r.base.slice(0, 12)}) · HEAD: ${r.head.slice(0, 12)}`,
  ];
  if (r.foco !== undefined) lineas.push(`Foco: ${limpiar(r.foco)}`);
  lineas.push('', '| Estación | IA | Modelo | Esfuerzo | Estado | Motivo | Notas |', '| --- | --- | --- | --- | --- | --- | --- |');
  for (const e of r.estaciones) {
    const notas: string[] = [];
    if (e.ia === 'claude') notas.push(NOTA_CLAUDE);
    if (e.ordenesPermitidas.length > 0) notas.push(`órdenes permitidas: ${e.ordenesPermitidas.map((o) => `«${o}»`).join(', ')}`);
    if (e.descartes.length > 0) notas.push(`descartes: ${e.descartes.join(' / ')}`);
    const campos = [claveEstacion(e.estacion, e.revisionDe), e.ia ?? '-', e.modelo ?? '-', e.esfuerzo ?? '-', e.estado, e.motivo, notas.join('; ')];
    lineas.push(`| ${campos.map(celda).join(' | ')} |`);
  }
  const elecciones = r.estaciones.filter((e) => e.explicacion !== '');
  if (elecciones.length > 0) {
    lineas.push('', 'Por qué cada modelo:');
    for (const e of elecciones) {
      const nombre = claveEstacion(e.estacion, e.revisionDe);
      lineas.push(recortar(`  ${enUnaLinea(nombre)}: ${enUnaLinea(e.explicacion)}`, COLUMNAS_EXPLICACION));
    }
  }
  if (r.avisos.length > 0) lineas.push('', ...r.avisos.map((a) => `Aviso: ${enUnaLinea(a)}`));
  lineas.push('', `Coste estimado: ${r.coste.llamadasExternas} llamadas externas y ${r.coste.subagentesClaude} subagentes de Claude.`);
  return lineas;
}

function lineasEstado(e: ejecutor.EstadoRecorrido): string[] {
  const lineas = [`Recorrido ${limpiar(e.id)}: ${limpiar(e.fase)}`];
  for (const x of e.estaciones) {
    const nota = x.estado === 'claude' ? NOTA_CLAUDE : x.motivo;
    lineas.push(`  - ${limpiar(claveEstacion(x.estacion, x.revisionDe))}: ${limpiar(x.estado)}${nota === undefined ? '' : ` (${limpiar(nota)})`}`);
  }
  if (e.motivo !== undefined) lineas.push(`Motivo: ${limpiar(e.motivo)}`);
  for (const a of e.avisos ?? []) lineas.push(`Aviso: ${limpiar(a)}`);
  if (e.escriturasDetectadas.length > 0) {
    lineas.push('Escrituras detectadas en el repo:', ...e.escriturasDetectadas.map((a) => `  - ${limpiar(a)}`));
  }
  return lineas;
}

/** 0 si el recorrido terminó sin fallos; 1 si falló, se canceló, sigue en curso, una estación falló o hubo escrituras. */
function codigoSalida(e: ejecutor.EstadoRecorrido): number {
  if (e.fase !== 'terminado' || e.escriturasDetectadas.length > 0) return 1;
  return e.estaciones.some((x) => x.estado === 'fallida' || x.estado === 'cancelada') ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------
// Propuesta guardada y cambios

function detalleZod(error: z.ZodError): string {
  return error.issues
    .map((p) => `campo «${p.path.length > 0 ? p.path.map(String).join('.') : '(raíz)'}»: ${p.message}`)
    .join('; ');
}

/** Lee un archivo JSON de la persona (`cambios`, `veredictos`...) con tope de tamaño y lo valida con su esquema. */
async function leerJsonValidado<T>(archivo: string, nombre: string, esquema: z.ZodType<T>): Promise<T> {
  let texto: string;
  try {
    texto = await readFile(archivo, 'utf8');
  } catch (error) {
    throw new ErrorUso(`No se pudo leer el archivo de ${nombre} ${archivo}: ${mensajeDe(error)}`);
  }
  if (Buffer.byteLength(texto, 'utf8') > MAX_BYTES_CAMBIOS) throw new ErrorUso(`El archivo de ${nombre} supera 1 MiB`);
  let dato: unknown;
  try {
    dato = JSON.parse(texto.replace(/^﻿/u, ''));
  } catch (error) {
    throw new ErrorUso(`El archivo de ${nombre} no es un JSON válido: ${mensajeDe(error)}`);
  }
  const r = esquema.safeParse(dato);
  if (!r.success) throw new ErrorUso(`El archivo de ${nombre} no es válido: ${detalleZod(r.error)}`);
  return r.data;
}

const leerCambios = (archivo: string): Promise<CambioRecorrido[]> => leerJsonValidado(archivo, 'cambios', EsquemaCambios);
const leerVeredictos = (archivo: string): Promise<Veredicto[]> => leerJsonValidado(archivo, 'veredictos', EsquemaVeredictos);

// ---------------------------------------------------------------------------------------------
// Órdenes

interface Contexto {
  io: IoCli;
  home: string;
  entorno: NodeJS.ProcessEnv;
  cwd: string;
  sondeoMs: number;
  minutoMs: number;
  salir: (codigo: number) => void;
  encargo: NonNullable<OpcionesCli['encargo']>;
}

const salida = async (ctx: Contexto, texto: string): Promise<void> => {
  await ctx.io.out(`${texto}\n`);
};
const aviso = (ctx: Contexto) => async (texto: string): Promise<void> => {
  await ctx.io.err(`Aviso: ${texto}\n`);
};

async function ordenProponer(ctx: Contexto, base: string, foco: string | undefined, completa: boolean, json: boolean): Promise<number> {
  const raiz = await raizDelRepo(ctx.cwd);
  const recorrido = await proponerEnRaiz({ raiz, base, foco, completa, home: ctx.home, entorno: ctx.entorno, avisar: aviso(ctx) });
  if (json) await salida(ctx, JSON.stringify(recorrido, null, 2));
  else {
    await salida(ctx, tablaRecorrido(recorrido).join('\n'));
    await salida(ctx, `\nPara lanzarlo: nexakit fabrica lanzar --huella ${recorrido.huella} [--cambios <archivo.json>]`);
  }
  return 0;
}

async function ordenLanzar(ctx: Contexto, huella: string, archivoCambios: string | undefined, json: boolean): Promise<number> {
  const raiz = await raizDelRepo(ctx.cwd);
  const cambios = archivoCambios === undefined ? [] : await leerCambios(archivoCambios);
  const lanzamiento = await lanzarAprobado({
    raiz,
    huella,
    cambios,
    home: ctx.home,
    entorno: ctx.entorno,
    avisar: aviso(ctx),
    antesDeLanzar: async (recorrido) => {
      if (json) return;
      // Lo que se va a ejecutar, con sus órdenes permitidas, queda a la vista antes de empezar.
      await salida(ctx, tablaRecorrido(recorrido).join('\n'));
      await salida(ctx, '');
    },
  });
  const { id, recorrido } = lanzamiento;
  try {
    let cancelando: Promise<void> | undefined;
    const alInterrumpir = (): void => {
      // El segundo Ctrl+C termina el proceso aunque el cierre ordenado siga en curso.
      if (cancelando !== undefined) {
        ctx.salir(130);
        return;
      }
      if (!json) void ctx.io.out('\nCancelando el recorrido; espero a que las estaciones cierren...\n');
      cancelando = ejecutor.cancelar(id, ctx.home).catch(() => {});
    };
    process.on('SIGINT', alInterrumpir);
    let final: ejecutor.EstadoRecorrido;
    try {
      final = await esperarConProgreso(ctx, id, json);
      await cancelando;
    } finally {
      process.off('SIGINT', alInterrumpir);
    }
    const consolidado = await escribirConsolidado(final);
    if (json) await salida(ctx, JSON.stringify({ ...final, consolidado }, null, 2));
    else {
      await salida(ctx, lineasEstado(final).join('\n'));
      if (recorrido.estaciones.some((e) => e.estado === 'propuesta' && e.ia === 'claude')) {
        await salida(ctx, `Las estaciones de Claude no se lanzaron aquí: ${NOTA_CLAUDE}.`);
      }
      await salida(ctx, `Consolidado: ${consolidado}`);
    }
    return codigoSalida(final);
  } catch (error) {
    // Si algo falla con el recorrido en marcha, se interrumpe en vez de dejarlo sin quien lo atienda.
    await ejecutor.cancelar(id, ctx.home).catch(() => {});
    throw error;
  } finally {
    await lanzamiento.terminado;
  }
}

/** Espera al recorrido y, si no es `--json`, imprime cada cambio de estado por estación. */
async function esperarConProgreso(ctx: Contexto, id: string, json: boolean): Promise<ejecutor.EstadoRecorrido> {
  let terminado = false;
  const espera = ejecutor.esperar(id, ctx.home).finally(() => {
    terminado = true;
  });
  const vistos = new Map<string, string>();
  const mostrar = async (e: ejecutor.EstadoRecorrido): Promise<void> => {
    if (json) return;
    for (const x of e.estaciones) {
      const nota = x.estado === 'claude' ? NOTA_CLAUDE : x.motivo;
      const nombre = claveEstacion(x.estacion, x.revisionDe);
      const linea = `[${limpiar(nombre)}] ${limpiar(x.estado)}${nota === undefined ? '' : `: ${limpiar(nota)}`}`;
      // La clave incluye la IA de la revisión cruzada: varias filas comparten la estación `codigo`.
      if (vistos.get(nombre) === linea) continue;
      vistos.set(nombre, linea);
      await salida(ctx, linea);
    }
  };
  while (!terminado) {
    await mostrar(ejecutor.estado(id, ctx.home));
    let reloj: NodeJS.Timeout | undefined;
    const pausa = new Promise<void>((resolve) => {
      reloj = setTimeout(resolve, ctx.sondeoMs);
    });
    await Promise.race([espera.then(() => {}, () => {}), pausa]);
    clearTimeout(reloj);
  }
  const final = await espera;
  await mostrar(final);
  return final;
}

async function ordenEstado(ctx: Contexto, id: string, json: boolean): Promise<number> {
  const e = ejecutor.estado(id, ctx.home);
  await salida(ctx, json ? JSON.stringify(e, null, 2) : lineasEstado(e).join('\n'));
  return 0;
}

async function aprenderConVeredictos(
  ctx: Contexto,
  estado: ejecutor.EstadoRecorrido,
  hallazgos: HallazgoConsolidado[],
  veredictos: Veredicto[],
): ReturnType<typeof aprenderDeVeredictos> {
  const raiz = await raizDelRepo(ctx.cwd);
  return aprenderDeVeredictos({ home: ctx.home, repo: await nombreRepo(raiz), raiz, estado, hallazgos, veredictos });
}

async function ordenResultado(ctx: Contexto, id: string, archivoVeredictos: string | undefined, json: boolean): Promise<number> {
  const veredictos = archivoVeredictos === undefined ? undefined : await leerVeredictos(archivoVeredictos);
  const e = ejecutor.estado(id, ctx.home);
  if (e.fase === 'en-curso') throw new ErrorFabrica(`El recorrido ${id} sigue en curso; espera a que termine`);
  let ruta = path.join(e.dir, 'consolidado.md');
  let texto = leerSinEnlaces(ruta);
  if (texto === null) {
    ruta = await escribirConsolidado(e, hallazgosGuardados(e.dir));
    texto = leerSinEnlaces(ruta) ?? '';
  }
  const hallazgos = hallazgosDe(e, hallazgosGuardados(e.dir));
  // Sin hallazgos no hay veredictos que dar, pero cuenta como trabajo limpio para medir las lecciones del proyecto.
  const aprendizaje =
    veredictos === undefined && hallazgos.length > 0 ? undefined : await aprenderConVeredictos(ctx, e, hallazgos, veredictos ?? []);
  if (json) await salida(ctx, JSON.stringify({ ...e, consolidado: ruta, hallazgos, ...(aprendizaje === undefined ? {} : { aprendizaje }) }, null, 2));
  else {
    await salida(ctx, limpiar(texto).trimEnd());
    if (aprendizaje !== undefined) {
      if (veredictos !== undefined) await salida(
        ctx,
        `\nEvidencia: ${aprendizaje.aplicados} veredictos aplicados, ${aprendizaje.repetidos} repetidos, ${aprendizaje.dudosos} dudosos, ${aprendizaje.ignorados} ignorados.`,
      );
      for (const a of aprendizaje.avisos) await aviso(ctx)(enUnaLinea(a));
    }
  }
  return codigoSalida(e);
}

async function ordenCancelar(ctx: Contexto, id: string): Promise<number> {
  await ejecutor.cancelar(id, ctx.home);
  const e = ejecutor.estado(id, ctx.home);
  if (e.fase === 'en-curso') {
    // Un recorrido solo se puede interrumpir desde el proceso que lo ejecuta.
    await ctx.io.err(
      `El recorrido ${limpiar(id)} figura en curso en otro proceso y desde aquí no se puede interrumpir; pulsa Ctrl+C en la terminal donde lo lanzaste\n`,
    );
    return 1;
  }
  await salida(ctx, e.fase === 'cancelado' ? `Recorrido ${limpiar(id)} cancelado` : `El recorrido ${limpiar(id)} ya había terminado (${limpiar(e.fase)})`);
  return 0;
}

// ---------------------------------------------------------------------------------------------
// Encargar

const TIEMPO_POR_DEFECTO_MIN = 20;
const TIEMPO_MAXIMO_MIN = 120;
const EsquemaOrdenes = z.array(z.string().min(1)).max(100);
const IAS_ENCARGO = ['codex', 'antigravity', 'auto'] as const;

async function leerTextoEncargo(archivo: string): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = await readFile(archivo);
  } catch (error) {
    throw new ErrorUso(`No se pudo leer el archivo del encargo ${archivo}: ${mensajeDe(error)}`);
  }
  if (bytes.length > MAX_BYTES_CAMBIOS) throw new ErrorUso('El archivo del encargo supera 1 MiB');
  const texto = bytes.toString('utf8').replace(/^﻿/u, '');
  if (texto.trim() === '') throw new ErrorUso('El archivo del encargo está vacío');
  return texto;
}

/** Estados con los que `encargar` sale con 0. */
const estadoBueno = (estado: InformeEncargo['estado']): boolean => estado === 'ok' || estado === 'sin-cambios';

/** Etiqueta legible de cada estado del encargo (el código interno sigue en `--json`). */
const ETIQUETAS_ESTADO: Record<InformeEncargo['estado'], string> = {
  ok: 'listo (diff para revisar)',
  'sin-cambios': 'sin cambios',
  'tiempo-agotado': 'tiempo agotado (sin diff)',
  cancelado: 'cancelado (sin diff)',
  invalido: 'inválido (sin diff aplicable)',
  fallido: 'fallido (sin diff)',
};

export function lineasInforme(i: InformeEncargo): string[] {
  const lineas = [`Encargo ${limpiar(i.id)}: ${ETIQUETAS_ESTADO[i.estado] ?? limpiar(i.estado)}`];
  if (i.explicacion !== undefined) lineas.push(enUnaLinea(i.explicacion));
  if (i.ia !== null) {
    lineas.push(`IA: ${enUnaLinea(i.ia)} · modelo: ${enUnaLinea(i.modelo ?? '-')}${i.esfuerzo === null ? '' : ` · esfuerzo: ${enUnaLinea(i.esfuerzo)}`}`);
  }
  lineas.push(`Duración: ${i.segundos} s${i.tokens === null ? ' · tokens: sin cifra' : ` · tokens: ${i.tokens.total}`}`);
  if (i.motivo !== undefined) lineas.push(`Motivo: ${enUnaLinea(i.motivo)}`);
  for (const t of i.intentos ?? []) lineas.push(`Intento anterior: ${enUnaLinea(t.ia)} ${enUnaLinea(t.modelo ?? '-')} no entregó: ${enUnaLinea(t.motivo)}`);
  if (i.ordenesPorDefecto.length > 0) lineas.push(`Órdenes por defecto: ${i.ordenesPorDefecto.map((o) => `«${enUnaLinea(o)}»`).join(', ')}`);
  if (i.ordenesExtra.length > 0) {
    lineas.push(`Órdenes extra (en Codex son una guía, su frontera es el sandbox; Antigravity no ejecuta órdenes): ${i.ordenesExtra.map((o) => `«${enUnaLinea(o)}»`).join(', ')}`);
  }
  if (i.rutaDiff !== null) {
    lineas.push(`Diff: ${i.rutaDiff}`, `Para aplicarlo tras revisarlo (desde la raíz de tu repo): git apply "${i.rutaDiff}"`);
    if (i.archivos.length > 0) lineas.push('Archivos:', ...i.archivos.map((a) => `  - ${enUnaLinea(a)}`));
  }
  const alertas = i.alertas ?? [];
  if (alertas.length > 0) {
    lineas.push('ATENCIÓN: revisa a mano estos cambios antes de aplicar el diff:', ...alertas.map((a) => `  ! ${enUnaLinea(a)}`));
  }
  if (i.rutasVetadas.length > 0) lineas.push('Rutas vetadas (no hay cambios.diff):', ...i.rutasVetadas.map((r) => `  - ${enUnaLinea(r)}`));
  if (i.escriturasFuera.length > 0) lineas.push('Escrituras fuera de la copia:', ...i.escriturasFuera.map((r) => `  - ${enUnaLinea(r)}`));
  const ignoradas = i.escriturasIgnoradas ?? [];
  if (ignoradas.length > 0) {
    lineas.push('Escrituras en carpetas que git ignora (suele ser la sesión que encargó):', ...ignoradas.map((r) => `  - ${enUnaLinea(r)}`));
  }
  if (i.rutaDiffNoFiable != null) {
    lineas.push(
      `Diff NO FIABLE (trabajo de la IA conservado): ${i.rutaDiffNoFiable}`,
      'No lo apliques con git apply sin revisarlo a mano línea a línea: el encargo es inválido.',
    );
    if (i.archivos.length > 0) lineas.push('Archivos del diff no fiable:', ...i.archivos.map((a) => `  - ${enUnaLinea(a)}`));
  }
  if (i.denegaciones.length > 0) lineas.push(`Denegaciones: ${i.denegaciones.length}`);
  if (i.estado === 'invalido' && (i.escriturasFuera.length > 0 || ignoradas.length > 0)) {
    lineas.push('No edites el repo mientras corre un encargo: cualquier cambio fuera de la copia lo invalida.');
  }
  for (const a of i.avisos) lineas.push(`Aviso: ${enUnaLinea(a)}`);
  const problemas = i.problemasEntorno ?? [];
  if (problemas.length > 0) {
    lineas.push('PROBLEMAS DEL ENTORNO (la IA no pudo trabajar con normalidad; revísalos antes de repetir el encargo):', ...problemas.map((p) => `  ! ${enUnaLinea(p)}`));
  }
  if (i.resumen !== '') lineas.push('', 'Resumen de la IA:', limpiar(i.resumen).trimEnd());
  lineas.push('', `Informe: ${i.rutaInforme}`);
  return lineas;
}

async function ordenEncargar(ctx: Contexto, valores: Record<string, unknown>, json: boolean): Promise<number> {
  // Un valor vacío explícito no es «sin bandera»: se rechaza en vez de caer al valor por defecto.
  const ia = valores['ia'] === undefined ? 'auto' : String(valores['ia']);
  if (!(IAS_ENCARGO as readonly string[]).includes(ia)) throw new ErrorUso('--ia debe ser codex, antigravity o auto');
  const tipo = valores['tipo'];
  if (tipo !== undefined && !esTipoEncargo(tipo)) throw new ErrorUso(`--tipo debe ser uno de: ${TIPOS_ENCARGO.join(', ')}`);
  const dificultad = valores['dificultad'];
  if (dificultad !== undefined && !esDificultad(dificultad)) throw new ErrorUso(`--dificultad debe ser una de: ${DIFICULTADES.join(', ')}`);
  const tiempoTexto = valores['tiempo'] === undefined ? undefined : String(valores['tiempo']);
  let tiempoMin = TIEMPO_POR_DEFECTO_MIN;
  if (tiempoTexto !== undefined) {
    tiempoMin = /^\d{1,3}$/u.test(tiempoTexto) ? Number(tiempoTexto) : 0;
    if (tiempoMin < 1 || tiempoMin > TIEMPO_MAXIMO_MIN) throw new ErrorUso(`--tiempo debe ser un entero de 1 a ${TIEMPO_MAXIMO_MIN} (minutos)`);
  }
  const texto = await leerTextoEncargo(exigir(valorTexto(valores, 'encargo'), '--encargo'));
  const archivoOrdenes = valorTexto(valores, 'ordenes');
  const ordenes = archivoOrdenes === undefined ? undefined : await leerJsonValidado(archivoOrdenes, 'órdenes', EsquemaOrdenes);
  const raiz = await raizDelRepo(ctx.cwd);

  const control = new AbortController();
  const alInterrumpir = (): void => {
    // El segundo aviso termina el proceso aunque el cierre ordenado siga en curso.
    if (control.signal.aborted) {
      ctx.salir(130);
      return;
    }
    if (!json) void ctx.io.out('\nCancelando el encargo; espero a que la IA cierre y borro la copia aislada...\n');
    control.abort();
  };
  process.on('SIGINT', alInterrumpir);
  process.on('SIGTERM', alInterrumpir);
  let informe: InformeEncargo;
  try {
    if (!json) await salida(ctx, `Encargo a ${ia}: preparando la copia aislada del repo (máximo ${tiempoMin} min; Ctrl+C cancela)...`);
    informe = await ejecutarEncargo({
      raiz,
      ia: ia as (typeof IAS_ENCARGO)[number],
      tipo,
      dificultad,
      modelo: valorTexto(valores, 'modelo'),
      esfuerzo: valorTexto(valores, 'esfuerzo'),
      texto,
      ordenesPermitidas: ordenes,
      tiempoMs: tiempoMin * 60_000,
      home: ctx.home,
      entorno: ctx.entorno,
      señal: control.signal,
      ...ctx.encargo,
      alCrear: (id) => {
        if (!json) void ctx.io.out(`Encargo ${limpiar(id)}: la IA trabaja en ${path.join(ctx.home, '.nexakit', 'encargos', limpiar(id), 'repo')}\n`);
      },
    });
  } finally {
    process.off('SIGINT', alInterrumpir);
    process.off('SIGTERM', alInterrumpir);
  }
  if (json) await salida(ctx, JSON.stringify(informe, null, 2));
  else await salida(ctx, lineasInforme(informe).join('\n'));
  return estadoBueno(informe.estado) ? 0 : 1;
}

// ---------------------------------------------------------------------------------------------
// Esperar: un encargo o un recorrido que corre en otro proceso (el servidor MCP)

/** El tope de un encargo (120 min) más el cierre de la IA y del worktree. */
const ESPERA_ENCARGO_MIN = 130;
const ESPERA_RECORRIDO_MIN = 60;
const ESPERA_MAXIMA_MIN = 240;
/** Código de salida cuando se agota el tiempo de espera y el trabajo sigue en curso. */
const ESPERA_AGOTADA = 3;
/** Lecturas seguidas sin proceso vivo antes de dar el trabajo por huérfano (evita la carrera con su último guardado). */
const LECTURAS_HUERFANO = 2;

function minutosEspera(valores: Record<string, unknown>, porDefecto: number): number {
  if (valores['tiempo'] === undefined) return porDefecto;
  const texto = String(valores['tiempo']);
  const minutos = /^\d{1,3}$/u.test(texto) ? Number(texto) : 0;
  if (minutos < 1 || minutos > ESPERA_MAXIMA_MIN) throw new ErrorUso(`--tiempo debe ser un entero de 1 a ${ESPERA_MAXIMA_MIN} (minutos)`);
  return minutos;
}

const dormir = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sondea `leer` hasta que devuelve un resultado, el trabajo queda huérfano o se agota el tiempo.
 * `leer` devuelve el resultado final, `'vivo'` si sigue en curso con su proceso, o `'sin-proceso'`.
 */
async function sondearHastaFin<T>(ctx: Contexto, tiempoMin: number, leer: () => T | 'vivo' | 'sin-proceso'): Promise<T | 'huerfano' | 'agotado'> {
  const limite = Date.now() + tiempoMin * ctx.minutoMs;
  let sinProceso = 0;
  for (;;) {
    const lectura = leer();
    if (lectura !== 'vivo' && lectura !== 'sin-proceso') return lectura;
    sinProceso = lectura === 'sin-proceso' ? sinProceso + 1 : 0;
    if (sinProceso >= LECTURAS_HUERFANO) return 'huerfano';
    const resta = limite - Date.now();
    if (resta <= 0) return 'agotado';
    await dormir(Math.min(ctx.sondeoMs, resta));
  }
}

const NOTA_HUERFANO = 'el proceso que lo ejecutaba ya no está (se cerró la sesión o el servidor MCP)';

async function ordenEsperarEncargo(ctx: Contexto, id: string, tiempoMin: number, json: boolean): Promise<number> {
  const carpeta = path.join(ctx.home, '.nexakit', 'encargos', id);
  const fin = await sondearHastaFin<InformeEncargo | 'ausente'>(ctx, tiempoMin, () => {
    // El candado antes que el informe: el encargo escribe el informe antes de soltarlo, así no hay carrera.
    const vivo = encargoEnCurso(ctx.home, id);
    const informe = leerInformeEncargo(ctx.home, id);
    if (informe !== null) return informe;
    if (vivo) return 'vivo';
    return lstatSync(carpeta, { throwIfNoEntry: false })?.isDirectory() === true ? 'sin-proceso' : 'ausente';
  });
  if (fin === 'ausente') {
    await ctx.io.err(`No existe el encargo ${limpiar(id)} (ni su carpeta ni un proceso que lo ejecute)\n`);
    return 1;
  }
  if (fin === 'huerfano') {
    await ctx.io.err(`El encargo ${limpiar(id)} no terminó: ${NOTA_HUERFANO}. No hay diff que revisar.\n`);
    return 1;
  }
  if (fin === 'agotado') {
    await ctx.io.err(`El encargo ${limpiar(id)} sigue en curso tras ${tiempoMin} min de espera; vuelve a lanzar esta orden o consulta fabrica_estado.\n`);
    return ESPERA_AGOTADA;
  }
  if (json) await salida(ctx, JSON.stringify(fin, null, 2));
  else {
    await salida(ctx, lineasInforme(fin).join('\n'));
    await salida(ctx, `\nTras integrarlo o descartarlo: nexakit encargar valorar --id ${limpiar(id)} --resultado aplicado|corregido|descartado [--nota "<qué corregiste>"]`);
  }
  return estadoBueno(fin.estado) ? 0 : 1;
}

async function ordenEsperarRecorrido(ctx: Contexto, id: string, tiempoMin: number, json: boolean): Promise<number> {
  const fin = await sondearHastaFin<ejecutor.EstadoRecorrido>(ctx, tiempoMin, () => {
    const e = ejecutor.estado(id, ctx.home);
    if (e.fase !== 'en-curso') return e;
    return e.pid === undefined || procesoVivo(e.pid) ? 'vivo' : 'sin-proceso';
  });
  if (fin === 'huerfano') {
    await ctx.io.err(`El recorrido ${limpiar(id)} no terminó: ${NOTA_HUERFANO}. Propón y lanza uno nuevo.\n`);
    return 1;
  }
  if (fin === 'agotado') {
    await ctx.io.err(`El recorrido ${limpiar(id)} sigue en curso tras ${tiempoMin} min de espera; vuelve a lanzar esta orden o consulta fabrica_estado.\n`);
    return ESPERA_AGOTADA;
  }
  const consolidado = await escribirConsolidado(fin, hallazgosGuardados(fin.dir));
  if (json) await salida(ctx, JSON.stringify({ ...fin, consolidado }, null, 2));
  else {
    await salida(ctx, lineasEstado(fin).join('\n'));
    await salida(ctx, `Consolidado: ${consolidado}`);
    await salida(ctx, `Siguiente paso: fabrica_resultado con el id ${limpiar(id)} (y los hallazgos de las estaciones de Claude, si las hay).`);
  }
  return codigoSalida(fin);
}

// ---------------------------------------------------------------------------------------------
// Banco

async function ordenBancoPlanificar(ctx: Contexto, faseTexto: string | undefined, estacion: string | undefined, ia: string | undefined, json: boolean): Promise<number> {
  if (faseTexto !== undefined && faseTexto !== '1' && faseTexto !== '2') throw new ErrorUso('--fase debe ser 1 o 2');
  if (ia !== undefined && ia !== 'codex' && ia !== 'antigravity') throw new ErrorUso('--ia debe ser codex o antigravity');
  const fase = faseTexto === '2' ? 2 : 1;
  const { evidencia, aviso: avisoEvidencia } = await cargar(ctx.home);
  if (fase === 2 && !evidencia.filas.some((f) => f.banco > 0 && (ia === undefined || f.ia === ia))) {
    throw new ErrorFabrica('La fase 2 necesita medidas del banco: planifica y ejecuta antes la fase 1');
  }
  if (avisoEvidencia !== null) await aviso(ctx)(enUnaLinea(avisoEvidencia));
  const conectores = await crearConectoresDesdeEntorno({
    entorno: ctx.entorno, avisar: aviso(ctx), ...(ia === undefined ? {} : { ias: [ia] }),
  });
  let catalogos;
  try {
    catalogos = await consultarCatalogos(conectores, aviso(ctx));
  } finally {
    await cerrarConectores(conectores);
  }
  const plan = planificarBanco({
    fase, catalogos, evidencia,
    ...(ia === undefined ? {} : { ia }),
    ...(estacion === undefined ? {} : { estaciones: [estacion] }),
  });
  const ruta = await guardarPlanBanco(ctx.home, plan);
  if (json) await salida(ctx, JSON.stringify({ ...plan, archivo: ruta }, null, 2));
  else {
    await salida(ctx, limpiar(describirPlan(plan)));
    await salida(ctx, `\nPlan guardado en ${ruta}`);
    await salida(ctx, `Para ejecutarlo, con la aprobación de la persona: nexakit fabrica banco ejecutar --huella ${plan.huella}`);
  }
  return 0;
}

interface ResumenEstacion {
  estacion: string;
  aciertos: number;
  fallos: number;
  invalidas: number;
  tokens: number;
}

/** Suma por estación los aciertos, fallos, ejecuciones inválidas y tokens de lo medido. */
function resumirBanco(ejecuciones: readonly EjecucionMedida[]): ResumenEstacion[] {
  const por = new Map<string, ResumenEstacion>();
  for (const e of ejecuciones) {
    const estacion = e.caso.split('/')[0] ?? e.caso;
    const r = por.get(estacion) ?? { estacion, aciertos: 0, fallos: 0, invalidas: 0, tokens: 0 };
    if (e.valida) {
      r.aciertos += e.observacion?.aciertos ?? 0;
      r.fallos += e.observacion?.fallos ?? 0;
    } else r.invalidas += 1;
    r.tokens += e.tokens ?? 0;
    por.set(estacion, r);
  }
  return [...por.values()];
}

async function ordenBancoEjecutar(ctx: Contexto, huella: string, json: boolean): Promise<number> {
  // El plan solo llega del archivo que dejó `planificar`: nunca por argumentos ni por stdin.
  // Se consume antes de nada: una aprobación vale para una sola ejecución, aunque falle la verificación o se corte.
  const guardado = await consumirPlanBanco(ctx.home);
  if (guardado === null) throw new ErrorFabrica('No hay un plan del banco guardado; planifícalo antes con «nexakit fabrica banco planificar»');
  const plan = verificarPlanAprobado(guardado, huella);
  const ias = [...new Set(plan.ejecuciones.map((e) => e.ia))];
  const conectores = await crearConectoresDesdeEntorno({ ias, entorno: ctx.entorno, avisar: aviso(ctx) });
  let resultado: ResultadoBanco;
  // Ctrl+C aborta la ejecución en curso (y borra su repo temporal) y no lanza las siguientes.
  const control = new AbortController();
  const alInterrumpir = (): void => {
    // El segundo Ctrl+C termina el proceso aunque el cierre ordenado siga en curso.
    if (control.signal.aborted) {
      ctx.salir(130);
      return;
    }
    if (!json) void ctx.io.out('\nInterrumpido por Ctrl+C; cierro la ejecución en curso y borro su repo temporal...\n');
    control.abort();
  };
  process.on('SIGINT', alInterrumpir);
  try {
    resultado = await ejecutarBanco(plan, {
      huella,
      conectores,
      home: ctx.home,
      señal: control.signal,
      alAvanzar: (m, i, total) => {
        if (json) return;
        const estado = m.valida ? 'válida' : `inválida (${m.motivo ?? 'sin motivo'})`;
        void ctx.io.out(`[${i + 1}/${total}] ${enUnaLinea(m.caso)}: ${enUnaLinea(m.ia)} ${enUnaLinea(m.modelo)}${m.esfuerzo === null ? '' : ` ${enUnaLinea(m.esfuerzo)}`} - ${estado}\n`);
      },
    });
  } finally {
    process.off('SIGINT', alInterrumpir);
    await cerrarConectores(conectores);
  }
  const resumen = resumirBanco(resultado.ejecuciones);
  const invalidas = resumen.reduce((n, r) => n + r.invalidas, 0);
  if (json) await salida(ctx, JSON.stringify({ ...resultado, resumen }, null, 2));
  else {
    await salida(ctx, `\nResumen del banco, fase ${resultado.fase}:`);
    for (const r of resumen) {
      await salida(ctx, `  ${enUnaLinea(r.estacion)}: ${r.aciertos} aciertos, ${r.fallos} fallos, ${r.invalidas} inválidas, ${r.tokens} tokens`);
    }
    for (const a of resultado.avisos) await aviso(ctx)(enUnaLinea(a));
    const validas = resultado.ejecuciones.filter((e) => e.valida && e.observacion !== undefined).length;
    await salida(
      ctx,
      validas > 0
        ? `La evidencia quedó actualizada con ${validas} ${validas === 1 ? 'ejecución válida' : 'ejecuciones válidas'}. El plan ya se consumió: para medir de nuevo hay que planificar otra vez.`
        : 'Ninguna ejecución fue válida: la evidencia no cambió. El plan ya se consumió: para medir de nuevo hay que planificar otra vez.',
    );
  }
  return invalidas > 0 || control.signal.aborted ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------
// Entrada

async function ordenPreferencias(ctx: Contexto, valor: unknown, revision: unknown, json: boolean): Promise<number> {
  if (valor !== undefined && !esCriterio(valor)) {
    throw new ErrorUso('El criterio debe ser «calidad» o «barato»');
  }
  if (revision !== undefined && revision !== 'si' && revision !== 'sí' && revision !== 'no') {
    throw new ErrorUso('La revisión cruzada debe ser «sí» o «no»');
  }
  const preferencias = valor === undefined && revision === undefined
    ? await leerPreferencias(ctx.home)
    : await guardarPreferencias(ctx.home, {
      ...(valor === undefined ? {} : { criterio: valor }),
      ...(revision === undefined ? {} : { revisionCruzada: revision !== 'no' }),
    });
  const { criterio, revisionCruzada } = preferencias;
  await salida(ctx, json ? JSON.stringify(preferencias) : `Criterio de la fábrica: ${criterio}\nRevisión cruzada: ${revisionCruzada ? 'sí' : 'no'}`);
  return 0;
}

const OPCIONES: Record<string, ParseArgsOptionsConfig> = {
  cuotas: { json: { type: 'boolean' } },
  preferencias: { criterio: { type: 'string' }, 'revision-cruzada': { type: 'string' }, json: { type: 'boolean' } },
  proponer: { base: { type: 'string' }, foco: { type: 'string' }, completa: { type: 'boolean' }, json: { type: 'boolean' } },
  lanzar: { huella: { type: 'string' }, cambios: { type: 'string' }, json: { type: 'boolean' } },
  estado: { id: { type: 'string' }, json: { type: 'boolean' } },
  resultado: { id: { type: 'string' }, veredictos: { type: 'string' }, json: { type: 'boolean' } },
  cancelar: { id: { type: 'string' } },
  esperar: { id: { type: 'string' }, tiempo: { type: 'string' }, json: { type: 'boolean' } },
  'encargar esperar': { id: { type: 'string' }, tiempo: { type: 'string' }, json: { type: 'boolean' } },
  'encargar valorar': { id: { type: 'string' }, resultado: { type: 'string' }, nota: { type: 'string' } },
  encargar: {
    ia: { type: 'string' },
    tipo: { type: 'string' },
    dificultad: { type: 'string' },
    modelo: { type: 'string' },
    esfuerzo: { type: 'string' },
    encargo: { type: 'string' },
    ordenes: { type: 'string' },
    tiempo: { type: 'string' },
    json: { type: 'boolean' },
  },
  'banco planificar': { fase: { type: 'string' }, estacion: { type: 'string' }, ia: { type: 'string' }, json: { type: 'boolean' } },
  'banco ejecutar': { huella: { type: 'string' }, json: { type: 'boolean' } },
};

function valorTexto(valores: Record<string, unknown>, nombre: string): string | undefined {
  const v = valores[nombre];
  return typeof v === 'string' && v !== '' ? v : undefined;
}

function exigir(valor: string | undefined, bandera: string): string {
  if (valor === undefined) throw new ErrorUso(`Falta ${bandera}`);
  return valor;
}

async function ordenCuotas(ctx: Contexto, json: boolean): Promise<number> {
  try {
    const conectores = await crearConectoresDesdeEntorno({ entorno: ctx.entorno, home: ctx.home });
    try {
      await Promise.allSettled(Object.values(conectores).map((conector) => conector.consultarCuota?.()));
    } finally {
      await cerrarConectores(conectores);
    }
  } catch {
    // La consulta es de cortesía: también se puede ver el estado guardado sin ellas.
  }
  const cuotas = leerCuotas(ctx.home);
  const ahora = Date.now();
  const datos = IAExterna.options.map((ia) => {
    const estado = cuotas[ia];
    const efectivo = estadoCuota(estado, ahora);
    const ventanas = ventanasCuota(estado, ahora);
    const vigente = efectivo.porcentajeUsado !== undefined;
    return { ia, estado, efectivo, ventanas, vigente };
  });
  if (json) {
    const salidaJson = Object.fromEntries(datos.map(({ ia, estado, efectivo, ventanas, vigente }) => [
      ia, { ...estado, ventanas, vigente, agotadaHasta: efectivo.agotadaHasta ?? null, agotada: efectivo.agotadaHasta !== undefined },
    ]));
    await salida(ctx, JSON.stringify(salidaJson, null, 2));
    return 0;
  }
  const formatoReinicio = (fecha: string | undefined): string =>
    fecha === undefined ? 'reinicio desconocido' : `reinicio ${fechaCuota(fecha, ahora)}`;
  for (const { ia, estado, efectivo, ventanas, vigente } of datos) {
    const { agotadaHasta, ventanaAgotada, porcentajeUsado } = efectivo;
    const nombre = nombreCuota(ia);
    let situacion = `${nombre}: sin datos de cuota vigentes`;
    if (agotadaHasta !== undefined) situacion = sinCuota(ia, agotadaHasta, ventanaAgotada, ahora);
    else if (porcentajeUsado !== undefined) situacion = `${nombre}: cuota ${porcentajeUsado >= UMBRAL_CUOTA_BAJA ? 'baja' : 'disponible'}`;
    await salida(ctx, situacion);
    for (const clave of CLAVES_VENTANA) {
      const ventana = ventanas?.[clave];
      if (ventana === undefined) continue;
      const etiqueta = NOMBRES_VENTANA[clave];
      const caducada = ventana.vigente ? '' : ' (caducada)';
      await salida(ctx, `  ${etiqueta}${caducada}: ${ventana.porcentajeUsado} % usado, ${formatoReinicio(ventana.reinicio)}`);
    }
    if (ventanas === undefined && estado?.porcentajeUsado !== undefined) {
      const lectura = `${estado.porcentajeUsado} % usado, ${formatoReinicio(estado.reinicio)}`;
      if (vigente) await salida(ctx, `  ${lectura}`);
      else if (estado.fecha !== undefined) await salida(ctx, `  Última lectura caducada (${fechaCuota(estado.fecha, ahora)}): ${lectura}`);
    }
    if (ia === 'antigravity' && !vigente) await salida(ctx, '  No se pudo consultar su cuota ahora; también se actualiza al usar la barra de agy.');
  }
  return 0;
}

/** Ejecuta las órdenes de la fábrica y devuelve su código de salida. */
export async function ejecutarCli(argv: string[], io: IoCli, opciones: OpcionesCli = {}): Promise<number> {
  const ctx: Contexto = {
    io,
    home: opciones.homeDirectory ?? os.homedir(),
    entorno: opciones.environment ?? process.env,
    cwd: opciones.cwd ?? process.cwd(),
    sondeoMs: opciones.sondeoMs ?? SONDEO_MS,
    minutoMs: opciones.minutoMs ?? 60_000,
    encargo: opciones.encargo ?? {},
    salir: opciones.salir ?? ((codigo) => process.exit(codigo)),
  };
  const [primera, ...siguientes] = argv;
  // `banco` lleva su propia orden: `banco planificar` y `banco ejecutar`.
  const compuesta = primera === 'banco' || (primera === 'encargar' && (siguientes[0] === 'valorar' || siguientes[0] === 'esperar'));
  const orden = compuesta ? `${primera} ${siguientes[0] ?? ''}`.trimEnd() : primera;
  const resto = compuesta ? siguientes.slice(1) : siguientes;
  // `--help` y `-h` en cualquier orden (y en `banco <sub>`) muestran la ayuda completa antes de analizar opciones.
  const pideAyuda = (args: readonly string[]): boolean => args.includes('--help') || args.includes('-h');
  const esOrdenConocida = orden !== undefined && Object.hasOwn(OPCIONES, orden);
  if (orden === '--help' || orden === '-h' || (compuesta && pideAyuda(siguientes)) || (esOrdenConocida && pideAyuda(resto))) {
    await io.out(AYUDA);
    return 0;
  }
  // `banco` solo, sin subcomando: la ayuda, sin «Orden desconocida».
  if (compuesta && siguientes[0] === undefined) {
    await io.err(`${USOS['banco planificar']}\n${USOS['banco ejecutar']}\n${PIE_AYUDA}\n`);
    return 2;
  }
  const especificacion = orden === undefined ? undefined : Object.hasOwn(OPCIONES, orden) ? OPCIONES[orden] : undefined;
  if (orden === undefined || especificacion === undefined) {
    if (orden === undefined) await io.err(AYUDA);
    else await io.err(errorDeUso(`Orden desconocida: ${limpiar(orden)}`));
    return 2;
  }

  try {
    let valores: Record<string, unknown>;
    try {
      const analizado = parseArgs({ args: resto, options: especificacion, allowPositionals: true, strict: true });
      if (analizado.positionals.length > 0) throw new ErrorUso('Sobran argumentos');
      valores = analizado.values;
    } catch (error) {
      throw error instanceof ErrorUso ? error : new ErrorUso(`Argumentos no válidos para «${primera === 'encargar' || primera === 'cuotas' ? '' : 'fabrica '}${orden}»`);
    }
    const json = valores['json'] === true;
    switch (orden) {
      case 'cuotas':
        return await ordenCuotas(ctx, json);
      case 'preferencias':
        return await ordenPreferencias(ctx, valores['criterio'], valores['revision-cruzada'], json);
      case 'proponer':
        return await ordenProponer(ctx, exigir(valorTexto(valores, 'base'), '--base'), valorTexto(valores, 'foco'), valores['completa'] === true, json);
      case 'lanzar':
        return await ordenLanzar(ctx, exigir(valorTexto(valores, 'huella'), '--huella'), valorTexto(valores, 'cambios'), json);
      case 'encargar':
        return await ordenEncargar(ctx, valores, json);
      case 'encargar esperar': {
        const id = exigir(valorTexto(valores, 'id'), '--id');
        if (!RE_ID_ENCARGO.test(id)) throw new ErrorUso('El id del encargo no es válido');
        return await ordenEsperarEncargo(ctx, id, minutosEspera(valores, ESPERA_ENCARGO_MIN), json);
      }
      case 'esperar':
        return await ordenEsperarRecorrido(ctx, exigir(valorTexto(valores, 'id'), '--id'), minutosEspera(valores, ESPERA_RECORRIDO_MIN), json);
      case 'encargar valorar': {
        const id = exigir(valorTexto(valores, 'id'), '--id');
        if (!RE_ID_ENCARGO.test(id)) throw new ErrorUso('El id del encargo no es válido');
        const resultado = ResultadoValoracion.safeParse(exigir(valorTexto(valores, 'resultado'), '--resultado'));
        if (!resultado.success) throw new ErrorUso('--resultado debe ser aplicado, corregido o descartado');
        try {
          const valoracion = await valorarEncargo(ctx.home, id, resultado.data, valorTexto(valores, 'nota'));
          if (!valoracion.registrada) throw new ErrorFabrica(valoracion.motivo);
          await salida(ctx, `Valoración del encargo ${id} registrada como «${valoracion.resultado}».`);
          if (valoracion.aviso !== undefined) await aviso(ctx)(enUnaLinea(valoracion.aviso));
          return 0;
        } catch (error) {
          await io.err(`No se registró la valoración del encargo ${id}: ${enUnaLinea(mensajeDe(error))}\n`);
          return 1;
        }
      }
      case 'banco planificar':
        return await ordenBancoPlanificar(ctx, valorTexto(valores, 'fase'), valorTexto(valores, 'estacion'), valorTexto(valores, 'ia'), json);
      case 'banco ejecutar':
        return await ordenBancoEjecutar(ctx, exigir(valorTexto(valores, 'huella'), '--huella'), json);
      case 'estado':
        return await ordenEstado(ctx, exigir(valorTexto(valores, 'id'), '--id'), json);
      case 'resultado':
        return await ordenResultado(ctx, exigir(valorTexto(valores, 'id'), '--id'), valorTexto(valores, 'veredictos'), json);
      default:
        return await ordenCancelar(ctx, exigir(valorTexto(valores, 'id'), '--id'));
    }
  } catch (error) {
    if (error instanceof ErrorUso || error instanceof ErrorEntorno) {
      await io.err(errorDeUso(error.message, orden));
      return 2;
    }
    await io.err(`${error instanceof ErrorFabrica ? limpiar(error.message) : `Error inesperado: ${limpiar(mensajeDe(error))}`}\n`);
    return 1;
  }
}
