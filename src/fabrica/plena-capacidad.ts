/**
 * Plena capacidad: la regla común de encargos, estaciones de revisión y banco. Nunca se usa una familia rebajada (Luna,
 * Hydrogen, Flash, Haiku) ni un esfuerzo por debajo de `high`. En Antigravity el esfuerzo va en el sufijo del id
 * (`gemini-4-neon-high`).
 */
import { familyOfModel } from '../../src/agent-models.js';

/** Familias que nunca se usan: rebajarían la calidad. */
export const FAMILIAS_REBAJADAS: ReadonlySet<string> = new Set(['luna', 'hydrogen', 'flash', 'haiku']);
/** Esfuerzos plenos, de menor a mayor. */
export const ESFUERZOS_PLENOS = ['high', 'xhigh', 'max'] as const;

export interface ParModelo {
  ia: string;
  modelo: string;
  esfuerzo: string | null;
}

/** Esfuerzo que lleva un id de Antigravity (`gemini-4-neon-high` → `high`), o `null` si no lleva sufijo. */
export function esfuerzoDelId(modelo: string): string | null {
  return /-(minimal|low|medium|high|xhigh|max)$/u.exec(modelo)?.[1] ?? null;
}

export const esFamiliaRebajada = (modelo: string): boolean => FAMILIAS_REBAJADAS.has(familyOfModel(modelo) ?? '');
export const esEsfuerzoPleno = (esfuerzo: string | null): boolean =>
  esfuerzo !== null && (ESFUERZOS_PLENOS as readonly string[]).includes(esfuerzo);

/** Encargos: `true` si el modelo o el esfuerzo bajarían de plena capacidad. Un id de Antigravity sin sufijo no vale. */
export function esRebajado({ ia, modelo, esfuerzo }: ParModelo): boolean {
  if (esFamiliaRebajada(modelo)) return true;
  return !esEsfuerzoPleno(ia === 'antigravity' ? esfuerzoDelId(modelo) : esfuerzo);
}

/**
 * Estaciones de revisión y banco: como `esRebajado`, pero Claude (subagentes de la sesión) nunca rebaja y un id de
 * Antigravity sin sufijo de esfuerzo (`gemini-pro-orchestrator-neon`) usa su nivel propio y se admite.
 */
export function rebajaLaRevision({ ia, modelo, esfuerzo }: ParModelo): boolean {
  if (ia === 'claude') return false;
  if (esFamiliaRebajada(modelo)) return true;
  if (ia === 'antigravity') {
    const delId = esfuerzoDelId(modelo);
    return delId !== null && !esEsfuerzoPleno(delId);
  }
  return !esEsfuerzoPleno(esfuerzo);
}

export const MOTIVO_REBAJADO = 'rebajaría la revisión (familia ligera o esfuerzo por debajo de high)';

/**
 * Dice si el banco puede medir esta entrada del catálogo a plena capacidad: Claude siempre; en Antigravity, un id de
 * familia no rebajada cuyo sufijo de esfuerzo (si lo tiene) es pleno; en Codex, un modelo de familia no rebajada que
 * declara al menos un esfuerzo pleno. Sirve para no pedir que se mida lo que el banco nunca medirá.
 */
export function seMideAPlenaCapacidad(ia: string, entrada: { modelo: string; esfuerzos: readonly string[] }): boolean {
  if (ia === 'claude') return true;
  if (esFamiliaRebajada(entrada.modelo)) return false;
  if (ia === 'antigravity') {
    const delId = esfuerzoDelId(entrada.modelo);
    return delId === null || esEsfuerzoPleno(delId);
  }
  return entrada.esfuerzos.some((e) => esEsfuerzoPleno(e));
}
