/**
 * Reparto de encargos por tipo de tarea: a qué IA, modelo y esfuerzo va cada encargo.
 *
 * La tabla sale de las páginas de modelos de Codex y de Antigravity y de WebDev Arena, revisadas el 2026-12-25:
 * - gpt-6.3-astra: el trabajo más difícil de principio a fin. gpt-6.2-astra ya consta como versión anterior.
 * - gpt-6.2-sol: trabajo diario de código y revisión.
 * - gpt-6.1-terra: escritura clara y comprensión visual (interfaz).
 * - Gemini 4 Neon: código complejo con equilibrio; Carbon: proyectos largos y difíciles.
 * - Gemini Helium (2026-12-18): rápido, para código del día a día y tareas acotadas.
 * - En Antigravity, claude-sonnet-5-5 lidera WebDev Arena y claude-opus-5-5 destaca en refactors y migraciones.
 * - Codex ejecuta las pruebas del repo dentro de su sandbox; Antigravity no ejecuta órdenes en un encargo.
 *
 * - OpenAI aconseja partir del esfuerzo normal y subirlo cuando la tarea lo pide: `high` y `xhigh` son para lo difícil y
 *   casi nada necesita `max` ni `ultra`.
 *
 * Son dos decisiones. El modelo: la tabla nombra familias (la versión es la que había al escribirla) y se usa la más
 * nueva del catálogo vivo; con encargos valorados decide la evidencia de cada familia. El esfuerzo: lo pide el tipo y lo
 * mueve un nivel la dificultad de la pieza; la evidencia solo lo cambia si ese esfuerzo falla o si uno menor ya bastó.
 */
import type { IAEncargo } from './ejecutar.js';

export const TIPOS_ENCARGO = ['implementar', 'pruebas', 'depurar', 'refactor', 'interfaz', 'documentar'] as const;
export type TipoEncargo = (typeof TIPOS_ENCARGO)[number];

/** Un modelo candidato para un encargo. En Antigravity el esfuerzo va dentro del id del modelo y aquí es `null`. */
export interface CandidatoReparto {
  ia: IAEncargo;
  modelo: string;
  esfuerzo: string | null;
}

interface FilaReparto {
  /** Orden de preferencia de las IA para este tipo (antes de la evidencia, la cuota y los candados). */
  orden: readonly IAEncargo[];
  codex: readonly CandidatoReparto[];
  antigravity: readonly CandidatoReparto[];
  /** Lo que se antepone cuando la pieza es fácil o difícil, ya con su esfuerzo. */
  facil?: readonly CandidatoReparto[];
  dificil?: readonly CandidatoReparto[];
  /** Por qué va primero la primera IA; entra en la explicación de la elección. */
  porque: string;
}

const codex = (modelo: string, esfuerzo = 'high'): CandidatoReparto => ({ ia: 'codex', modelo, esfuerzo });
const agy = (modelo: string): CandidatoReparto => ({ ia: 'antigravity', modelo, esfuerzo: null });
const RAPIDO = [agy('gemini-helium-high')];

export const TABLA_REPARTO: Readonly<Record<TipoEncargo, FilaReparto>> = Object.freeze({
  implementar: {
    orden: ['codex', 'antigravity'],
    codex: [codex('gpt-6.2-sol')],
    antigravity: [agy('gemini-4-neon-high'), agy('claude-sonnet-5-5-high')],
    facil: RAPIDO,
    dificil: [codex('gpt-6.3-astra')],
    porque: 'Codex ejecuta las pruebas del repo mientras programa',
  },
  pruebas: {
    orden: ['codex', 'antigravity'],
    codex: [codex('gpt-6.2-sol')],
    antigravity: [agy('gemini-4-neon-high')],
    facil: RAPIDO,
    porque: 'Codex puede ejecutar las pruebas que escribe',
  },
  depurar: {
    orden: ['codex', 'antigravity'],
    codex: [codex('gpt-6.3-astra')],
    antigravity: [agy('gemini-4-carbon-high'), agy('claude-opus-5-5-high')],
    porque: 'Astra es el modelo de Codex para diagnosticar fallos entre módulos y reproduce el fallo con las pruebas',
  },
  refactor: {
    orden: ['antigravity', 'codex'],
    codex: [codex('gpt-6.3-astra')],
    antigravity: [agy('claude-opus-5-5-high'), agy('gemini-4-carbon-high')],
    porque: 'Opus y Carbon destacan en refactors multiarchivo y trabajos largos',
  },
  interfaz: {
    orden: ['antigravity', 'codex'],
    codex: [codex('gpt-6.1-terra'), codex('gpt-6.2-sol')],
    antigravity: [agy('claude-sonnet-5-5-high'), agy('gemini-4-neon-high')],
    porque: 'Sonnet y Neon lideran WebDev Arena',
  },
  documentar: {
    orden: ['codex', 'antigravity'],
    codex: [codex('gpt-6.2-sol', 'medium'), codex('gpt-6.1-terra', 'medium')],
    antigravity: [agy('gemini-4-neon-medium')],
    facil: RAPIDO,
    porque: 'Sol escribe con el contexto del código y comprueba los ejemplos; documentar no necesita un esfuerzo alto',
  },
});

export const DIFICULTADES = ['facil', 'normal', 'dificil'] as const;
/** Lo que cuesta una pieza dentro de su tipo. La dice quien encarga; sin ella, `normal`. */
export type Dificultad = (typeof DIFICULTADES)[number];

export const esDificultad = (valor: unknown): valor is Dificultad => typeof valor === 'string' && (DIFICULTADES as readonly string[]).includes(valor);

export const masDificil = (d: Dificultad): Dificultad => (d === 'facil' ? 'normal' : 'dificil');

/** Escala de esfuerzos, de menos a más; sirve para buscar el más cercano al que pide la tabla. */
const ESCALA = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
/** Los que nexakit usa por su cuenta: `max` y `ultra` solo si alguien los pide. */
const AUTOMATICOS = ['low', 'medium', 'high', 'xhigh'];
const FINAL = /-(minimal|low|medium|high|xhigh|max|ultra)$/u;

/** El esfuerzo de un candidato; en Antigravity va en el id (`gemini-4-neon-high` → `high`). */
export const esfuerzoDe = ({ ia, modelo, esfuerzo }: CandidatoReparto): string | null =>
  ia === 'antigravity' ? (FINAL.exec(modelo)?.[1] ?? null) : esfuerzo;

export const conEsfuerzo = <T extends CandidatoReparto>(c: T, esfuerzo: string): T =>
  c.ia === 'antigravity' ? { ...c, modelo: c.modelo.replace(FINAL, `-${esfuerzo}`) } : { ...c, esfuerzo };

/** El esfuerzo que está `pasos` niveles más allá, sin salir de los automáticos. */
export function moverEsfuerzo(esfuerzo: string, pasos: number): string {
  const i = AUTOMATICOS.indexOf(esfuerzo);
  return i < 0 ? esfuerzo : (AUTOMATICOS[Math.min(AUTOMATICOS.length - 1, Math.max(0, i + pasos))] as string);
}

/** Familia y versión: `gpt-6.2-sol` → `gpt-sol` 6.2; `claude-opus-5-5-high` → `claude-opus` 5.5; `gemini-helium` no lleva versión. */
function partes({ ia, modelo }: Pick<CandidatoReparto, 'ia' | 'modelo'>): { familia: string; version: number[] } {
  const base = ia === 'antigravity' ? modelo.replace(FINAL, '') : modelo;
  const [, marca, version = '', familia] = /^(gpt|gemini)-(?:(\d+(?:\.\d+)*)-)?([a-z]+)$/u.exec(base) ?? [];
  if (marca !== undefined) return { familia: `${ia}:${marca}-${familia}`, version: version.split('.').map(Number) };
  const claude = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/u.exec(base);
  if (claude !== null) return { familia: `${ia}:claude-${claude[1]}`, version: (claude[2] as string).split('-').map(Number) };
  return { familia: `${ia}:${base}`, version: [] };
}

/** Lo que comparten las versiones de un mismo modelo: el historial de encargos se junta por aquí. */
export const familiaDe = (c: Pick<CandidatoReparto, 'ia' | 'modelo'>): string => partes(c).familia;

export const mismoModelo = (a: CandidatoReparto, b: CandidatoReparto): boolean =>
  familiaDe(a) === familiaDe(b) && compararVersiones(partes(a).version, partes(b).version) === 0;

function compararVersiones(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Riesgo de cada tipo: cuánta calidad medida debe alcanzar un modelo para que la evidencia lo elija. */
const RIESGO: Readonly<Record<TipoEncargo, 'bajo' | 'medio' | 'alto'>> = Object.freeze({
  implementar: 'medio',
  pruebas: 'medio',
  depurar: 'alto',
  refactor: 'alto',
  interfaz: 'medio',
  documentar: 'bajo',
});

/** Tareas que se parecen lo bastante para compartir resultados: quien programa bien no siempre escribe buenas pruebas. */
const GRUPOS = {
  implementar: 'código',
  depurar: 'código',
  refactor: 'código',
  pruebas: 'pruebas',
  interfaz: 'pantallas',
  documentar: 'documentación',
} as const satisfies Record<TipoEncargo, string>;
export const grupoDelTipo = (tipo: TipoEncargo): (typeof GRUPOS)[TipoEncargo] => GRUPOS[tipo];

const RIESGOS = ['bajo', 'medio', 'alto'] as const;
const PASOS: Readonly<Record<Dificultad, number>> = { facil: -1, normal: 0, dificil: 1 };
export const riesgoDelTipo = (tipo: TipoEncargo, dificultad: Dificultad = 'normal'): (typeof RIESGOS)[number] =>
  RIESGOS[Math.min(2, Math.max(0, RIESGOS.indexOf(RIESGO[tipo]) + PASOS[dificultad]))] as (typeof RIESGOS)[number];

/**
 * De los esfuerzos que admite un modelo, el que pide la tabla si está; si no, el más cercano en la escala (a igual
 * distancia, el mayor). `max` y `ultra` solo si el modelo no admite ninguno de los automáticos. `null` si no declara
 * esfuerzos que conozcamos.
 */
export function esfuerzoCercano(pedido: string | null, todos: readonly string[]): string | null {
  if (pedido !== null && todos.includes(pedido)) return pedido;
  const automaticos = todos.filter((e) => AUTOMATICOS.includes(e));
  const admitidos = automaticos.length > 0 ? automaticos : todos;
  const objetivo = ESCALA.indexOf((pedido ?? 'high') as (typeof ESCALA)[number]);
  let mejor: string | null = null;
  let distancia = Infinity;
  for (const e of admitidos) {
    const i = ESCALA.indexOf(e as (typeof ESCALA)[number]);
    if (i < 0) continue;
    const d = Math.abs(i - objetivo);
    if (d < distancia || (d === distancia && mejor !== null && i > ESCALA.indexOf(mejor as (typeof ESCALA)[number]))) {
      mejor = e;
      distancia = d;
    }
  }
  return mejor;
}

/** Palabras clave de cada tipo, en español e inglés. */
const CLAVES: ReadonlyArray<[TipoEncargo, RegExp]> = [
  ['refactor', /\b(refactori\w*|refactor\w*|migra\w*|migration|reestructur\w*|restructur\w*|moderniz\w*|reorganiz\w*)/giu],
  ['depurar', /\b(fallos?|bugs?|depur\w*|debug\w*|arregl\w*|corrig\w*|corrige\w*|fix(?:es|ed|ing)?\b|regresi\w*|crash\w*|falla\w*|rompe\w*)/giu],
  ['interfaz', /\b(interfaz|interfaces|frontend|front-end|ui|ux|css|html|componentes?|pantallas?|p[aá]ginas?|react|vue|svelte|maquetas?|estilos?|accesibilidad|responsive|redise[nñ]\w*)\b/giu],
  ['pruebas', /\b(pruebas?|tests?|testing|cobertura|coverage|casos? borde|edge cases?|spec)\b/giu],
  ['documentar', /\b(document\w*|readme|gu[ií]as?|changelog|docstrings?|jsdoc|tutorial\w*|manual)\b/giu],
];

/**
 * Quita del texto lo que no describe la tarea sino cómo se comprueba: el código entre comillas invertidas, las rutas
 * y archivos (`test/x.test.js`), las órdenes (`npm test`) y las líneas de criterio de hecho, archivos y pruebas que
 * piden las propias instrucciones al redactar un encargo. Sin esto, casi todo encargo parecería de pruebas.
 */
function soloLaTarea(texto: string): string {
  // Por palabras y no con expresiones sobre el texto entero: un encargo puede traer 200 000 caracteres sin espacios y
  // un patrón como `\S*\/\S*` sería cuadrático.
  const ruido = (palabra: string): boolean =>
    palabra.includes('/') || palabra.includes('\\') || /\.(?:[cm]?[jt]sx?|py|go|rs|java|rb|json|ya?ml|md|html|css)\b/iu.test(palabra);
  return texto
    .split(/\r?\n/u)
    .filter((linea) => !/^\s*(?:[-*#>]\s*)*(?:criterio|hecho cuando|done when|pruebas?|tests?|archivos?|files?)\b[^:\n]{0,40}:/iu.test(linea))
    .join('\n')
    .replace(/`[^`\n]{0,400}`/gu, ' ')
    .replace(/\b(?:npm|pnpm|yarn|npx|node|bun)\s+(?:run\s+)?[\w:-]+/giu, ' ')
    .split(/\s+/u)
    .filter((palabra) => palabra.length > 0 && !ruido(palabra))
    .join(' ');
}

/** Deduce el tipo de un encargo por su texto. Sin pistas, o con un empate entre tipos, `implementar`. */
export function deducirTipo(texto: string): TipoEncargo {
  const limpio = soloLaTarea(texto);
  let mejor: TipoEncargo = 'implementar';
  let puntos = 0;
  let empate = false;
  for (const [tipo, patron] of CLAVES) {
    const cuenta = limpio.match(patron)?.length ?? 0;
    if (cuenta > puntos) {
      mejor = tipo;
      puntos = cuenta;
      empate = false;
    } else if (cuenta > 0 && cuenta === puntos) empate = true;
  }
  return empate ? 'implementar' : mejor;
}

export const esTipoEncargo = (valor: unknown): valor is TipoEncargo =>
  typeof valor === 'string' && (TIPOS_ENCARGO as readonly string[]).includes(valor);

/** Orden de preferencia de las IA para un tipo. */
export const ordenDeIAs = (tipo: TipoEncargo): readonly IAEncargo[] => TABLA_REPARTO[tipo].orden;

/** Por qué la tabla pone primero a su primera IA en este tipo. */
export const motivoDelTipo = (tipo: TipoEncargo): string => TABLA_REPARTO[tipo].porque;

/** Los candidatos de la tabla para una IA, en orden, con el esfuerzo que pide la dificultad. */
export function deTabla(tipo: TipoEncargo, ia: IAEncargo, dificultad: Dificultad = 'normal'): CandidatoReparto[] {
  const fila = TABLA_REPARTO[tipo];
  const antes = dificultad === 'normal' ? [] : (fila[dificultad] ?? []).filter((c) => c.ia === ia);
  return [...antes, ...fila[ia].map((c) => conEsfuerzo(c, moverEsfuerzo(esfuerzoDe(c) ?? 'high', PASOS[dificultad])))];
}

/**
 * El candidato tal como lo ofrece el catálogo vivo: la versión más nueva de su familia, con el esfuerzo pedido o el más
 * cercano que admita. `null` si la familia no está. Así un modelo nuevo entra solo, sin esperar a que cambie la tabla.
 */
export function enCatalogo(c: CandidatoReparto, catalogo: ReadonlyArray<{ modelo: string; esfuerzos: readonly string[] }>): CandidatoReparto | null {
  const { familia } = partes(c);
  const suyos = catalogo.flatMap(({ modelo, esfuerzos }) => {
    const p = partes({ ia: c.ia, modelo });
    return p.familia === familia ? [{ modelo, esfuerzos, version: p.version }] : [];
  });
  const ultima = suyos.map((m) => m.version).sort(compararVersiones).at(-1);
  if (ultima === undefined) return null;
  const nuevos = suyos.filter((m) => compararVersiones(m.version, ultima) === 0);
  const modelo = (nuevos[0] as (typeof nuevos)[number]).modelo;
  if (c.ia === 'codex') {
    const esfuerzo = esfuerzoCercano(c.esfuerzo, nuevos.flatMap((m) => m.esfuerzos));
    return esfuerzo === null ? null : { ...c, modelo, esfuerzo };
  }
  const variantes = nuevos.flatMap((m) => esfuerzoDe({ ...c, modelo: m.modelo }) ?? []);
  const esfuerzo = esfuerzoCercano(esfuerzoDe(c), variantes);
  return esfuerzo === null ? { ...c, modelo } : conEsfuerzo({ ...c, modelo: nuevos.find((m) => FINAL.test(m.modelo))?.modelo ?? modelo }, esfuerzo);
}

/**
 * Candidatos de una IA para un tipo y una dificultad, ya como los ofrece su catálogo vivo y en orden de preferencia. No
 * veta ningún modelo ni esfuerzo: si el pedido no está, sirve el más cercano.
 */
export function candidatosDe(
  tipo: TipoEncargo,
  ia: IAEncargo,
  catalogo: ReadonlyArray<{ modelo: string; esfuerzos: readonly string[] }>,
  dificultad: Dificultad = 'normal',
): CandidatoReparto[] {
  const vivos = deTabla(tipo, ia, dificultad).flatMap((c) => enCatalogo(c, catalogo) ?? []);
  return vivos.filter((c, i) => vivos.findIndex((otro) => otro.modelo === c.modelo) === i);
}
