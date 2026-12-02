// Decide qué mostrar cruzando la recomendación del mensaje con el modelo y el esfuerzo de la sesión. Datos puros,
// sin llamar a ningún modelo. Modo completo (0.14.0): la barra es informativa y solo propone subir. Nunca propone
// bajar de modelo ni de esfuerzo, delegar, abrir una sesión nueva para ahorrar ni rebajar por el límite de uso.
import { familia, nombreModelo } from './barra.js';

// Límite de uso a partir del cual el porcentaje se pinta en rojo en la barra de Antigravity (solo informa).
export const LIMITE_ALTO = 80;

const RANGO = { haiku: 0, sonnet: 1, opus: 2, fable: 3 };
const ESFUERZO = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4 };
const rango = (model) => RANGO[familia(model)] ?? -1;
const esfuerzo = (e) => ESFUERZO[e] ?? -1;

const etiqueta = (r) => `${nombreModelo(r.model)} · ${r.effort}`;

export function decidir({ recommendation: r, model, effort }) {
  if (!r) return null;
  // Un modelo más capaz que el de la sesión: se propone subir.
  if (rango(r.model) > rango(model)) return { accion: 'cambiar', texto: etiqueta(r) };
  // Sin el esfuerzo de la sesión no se sabe si coincide: no se pinta nada.
  if (!effort) return null;
  // Mismo modelo (o uno más capaz ya en uso) y un esfuerzo mayor: se propone subir el esfuerzo.
  if (esfuerzo(r.effort) > esfuerzo(effort)) {
    return familia(model) === familia(r.model) ? { accion: 'esfuerzo', texto: etiqueta(r) } : { accion: 'esfuerzo', texto: r.effort };
  }
  return { accion: 'mantener', texto: '✓' };
}
