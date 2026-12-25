/**
 * Reparto de encargos por tipo de tarea: a qué IA, modelo y esfuerzo va cada encargo.
 *
 * La tabla sale de la investigación del 2026-12-02 (diseño `colaboracion-plena`): página de modelos de Codex, blog de
 * Google sobre Gemini 4 Neon, guía de modelos de Antigravity y WebDev Arena. Resumen de lo verificado:
 * - gpt-6.2-astra: trabajo exigente, como diagnosticar un fallo entre servicios.
 * - gpt-6.2-sol: trabajo diario de código y revisión.
 * - gpt-6.1-terra: escritura clara y comprensión visual (interfaz).
 * - Gemini 4 Neon: código complejo con equilibrio; Carbon: proyectos largos y difíciles.
 * - En Antigravity, claude-sonnet-5-5 lidera WebDev Arena y claude-opus-5-5 destaca en refactors y migraciones.
 * - Codex ejecuta las pruebas del repo dentro de su sandbox; Antigravity no ejecuta órdenes en un encargo.
 *
 * Sin suelo: ningún modelo ni esfuerzo del catálogo está vetado. La tabla es el punto de partida sin datos, con el
 * esfuerzo que pide cada tipo (más en depurar y refactor, menos en documentar); con encargos valorados, la evidencia
 * elige entre todo lo que se ha medido, con una exigencia que sube con el riesgo del tipo.
 */
import { familyOfModel } from '../../../src/agent-models.js';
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
  /** Por qué va primero la primera IA; entra en la explicación de la elección. */
  porque: string;
}

const codex = (modelo: string, esfuerzo = 'high'): CandidatoReparto => ({ ia: 'codex', modelo, esfuerzo });
const agy = (modelo: string): CandidatoReparto => ({ ia: 'antigravity', modelo, esfuerzo: null });

export const TABLA_REPARTO: Readonly<Record<TipoEncargo, FilaReparto>> = Object.freeze({
  implementar: {
    orden: ['codex', 'antigravity'],
    codex: [codex('gpt-6.2-sol'), codex('gpt-6.1-sol')],
    antigravity: [agy('gemini-4-neon-high'), agy('claude-sonnet-5-5-high')],
    porque: 'Codex ejecuta las pruebas del repo mientras programa',
  },
  pruebas: {
    orden: ['codex', 'antigravity'],
    codex: [codex('gpt-6.2-sol'), codex('gpt-6.1-sol')],
    antigravity: [agy('gemini-4-neon-high')],
    porque: 'Codex puede ejecutar las pruebas que escribe',
  },
  depurar: {
    orden: ['codex', 'antigravity'],
    codex: [codex('gpt-6.2-astra', 'xhigh'), codex('gpt-6-astra', 'xhigh')],
    antigravity: [agy('gemini-4-carbon-high'), agy('claude-opus-5-5-high')],
    porque: 'Astra es el modelo de Codex para diagnosticar fallos entre módulos y reproduce el fallo con las pruebas',
  },
  refactor: {
    orden: ['antigravity', 'codex'],
    codex: [codex('gpt-6.2-astra', 'xhigh'), codex('gpt-6-astra', 'xhigh')],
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
    antigravity: [agy('gemini-4-neon-medium'), agy('gemini-4-neon-high')],
    porque: 'Sol escribe con el contexto del código y comprueba los ejemplos; documentar no necesita un esfuerzo alto',
  },
});

/** Escala de esfuerzos, de menos a más; sirve para buscar el más cercano al que pide la tabla. */
const ESCALA = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;

/** Esfuerzo que lleva un id de Antigravity (`gemini-4-neon-high` → `high`), o `null`. */
function esfuerzoDelId(modelo: string): string | null {
  return /-(minimal|low|medium|high|xhigh|max|ultra)$/u.exec(modelo)?.[1] ?? null;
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

export const riesgoDelTipo = (tipo: TipoEncargo): 'bajo' | 'medio' | 'alto' => RIESGO[tipo];

/**
 * De los esfuerzos que admite un modelo, el que pide la tabla si está; si no, el más cercano en la escala (a igual
 * distancia, el mayor). `null` si el modelo no declara esfuerzos que conozcamos.
 */
function esfuerzoCercano(pedido: string | null, admitidos: readonly string[]): string | null {
  if (pedido !== null && admitidos.includes(pedido)) return pedido;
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

/**
 * Candidatos de una IA para un tipo, comprobados contra su catálogo vivo y en orden de preferencia. Si ninguno de la
 * tabla está en el catálogo, sirve el primero del catálogo de la misma familia que el preferido, con el esfuerzo de la
 * tabla o el más cercano que admita (por ejemplo, un `gpt-6.3-sol` más nuevo). No veta ningún modelo ni esfuerzo.
 */
export function candidatosDe(
  tipo: TipoEncargo,
  ia: IAEncargo,
  catalogo: ReadonlyArray<{ modelo: string; esfuerzos: readonly string[] }>,
): CandidatoReparto[] {
  const tabla = TABLA_REPARTO[tipo][ia];
  const admite = ({ modelo, esfuerzo }: CandidatoReparto): boolean => {
    const entrada = catalogo.find((e) => e.modelo === modelo);
    return entrada !== undefined && (ia === 'antigravity' || (esfuerzo !== null && entrada.esfuerzos.includes(esfuerzo)));
  };
  const directos = tabla.filter((c) => admite(c));
  if (directos.length > 0) return directos;
  const resultado: CandidatoReparto[] = [];
  for (const preferido of tabla) {
    const familia = familyOfModel(preferido.modelo);
    if (familia === null) continue;
    for (const entrada of catalogo) {
      if (familyOfModel(entrada.modelo) !== familia) continue;
      const candidato: CandidatoReparto =
        ia === 'antigravity'
          ? { ia, modelo: entrada.modelo, esfuerzo: null }
          : {
              ia,
              modelo: entrada.modelo,
              // El esfuerzo que pide la tabla (p. ej. `xhigh` en refactor) si el modelo lo admite; si no, el más cercano.
              esfuerzo: esfuerzoCercano(preferido.esfuerzo, entrada.esfuerzos),
            };
      if (ia === 'codex' && candidato.esfuerzo === null) continue;
      if (!resultado.some((r) => r.modelo === candidato.modelo)) resultado.push(candidato);
    }
    if (resultado.length > 0) break;
  }
  // En Antigravity el esfuerzo va en el id: se prefiere la variante con el esfuerzo que pide la tabla para este tipo.
  if (ia === 'antigravity') {
    const pedido = esfuerzoDelId(tabla[0]?.modelo ?? '') ?? 'high';
    resultado.sort((a, b) => Number(esfuerzoDelId(b.modelo) === pedido) - Number(esfuerzoDelId(a.modelo) === pedido));
  }
  return resultado;
}
