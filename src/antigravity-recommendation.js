import { CONFIRMACION as CONFIRMATION_RE, recomendarPorTexto } from '../plugins/nexakit-modelo/hooks/recomendar.js';

const MAX_TASK_BYTES = 16 * 1024;
const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/iu;
const EFFORT_PAREN_RE = /\s*\((low|medium|high|xhigh|max)\)\s*$/iu;
const KNOWN_FAMILY_RE = /\b(flash|helium|hydrogen|neon|argon|carbon|luna|terra|sol|astra|haiku|sonnet|opus)\b/iu;
const SLUG_FAMILY_RE = /^(?:gpt|gemini|claude)-\d+(?:\.\d+)*-([a-z][a-z0-9]*)$/iu;
const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

const FAMILIES_BY_LEVEL = Object.freeze({
  // Argon y Flash van al final solo como respaldo para catálogos antiguos.
  Ligero: ['helium', 'hydrogen', 'neon', 'flash', 'argon'],
  Normal: ['neon', 'helium', 'hydrogen', 'flash', 'argon'],
  Exigente: ['neon', 'carbon', 'helium', 'hydrogen', 'argon', 'flash'],
  Alto: ['carbon', 'neon', 'argon', 'flash'],
});

const DEFAULT_FAMILY_BY_LEVEL = Object.freeze({
  Ligero: 'helium',
  Normal: 'neon',
  Exigente: 'neon',
  Alto: 'carbon',
});

const FAMILY_LABELS = Object.freeze({
  flash: 'Flash',
  helium: 'Helium',
  hydrogen: 'Hydrogen',
  neon: 'Neon',
  argon: 'Argon',
  carbon: 'Carbon',
});

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();

// Para no proponer bajar: un modelo o un esfuerzo actual por encima del recomendado se mantiene.
export const FAMILY_RANK = Object.freeze({ flash: 0, helium: 1, hydrogen: 1, neon: 2, argon: 2, carbon: 3 });
export const EFFORT_RANK = Object.freeze({ low: 0, medium: 1, high: 2, xhigh: 3, max: 4 });
export function isAtLeast(current, family, effort) {
  const currentRank = FAMILY_RANK[current?.family] ?? -1;
  const wantedRank = FAMILY_RANK[family] ?? -1;
  if (currentRank < 0 || wantedRank < 0) return false;
  if (currentRank !== wantedRank) return currentRank > wantedRank;
  return current.family === family && (EFFORT_RANK[current.effort] ?? -1) >= (EFFORT_RANK[effort] ?? 99);
}

/** Extract clean display name, family, and effort from an Antigravity model payload or string. */
export function parseAntigravityModel(model) {
  const rawName = typeof model === 'string'
    ? model.trim()
    : model && typeof model === 'object'
      ? String(model.display_name || model.id || '').trim()
      : '';
  if (!rawName) return { name: 'modelo ?', family: null, effort: null };

  const rawEffort = model && typeof model === 'object' && typeof model.effort === 'string'
    ? model.effort.trim().toLowerCase()
    : null;
  const suffixEffort = rawName.match(EFFORT_SUFFIX_RE)?.[1]?.toLowerCase() ?? null;
  const parenEffort = rawName.match(EFFORT_PAREN_RE)?.[1]?.toLowerCase() ?? null;
  const candidateEffort = rawEffort || parenEffort || suffixEffort;
  const effort = candidateEffort && VALID_EFFORTS.has(candidateEffort) ? candidateEffort : null;

  const cleanName = rawName.replace(EFFORT_PAREN_RE, '').replace(EFFORT_SUFFIX_RE, '').trim() || rawName;
  const family = cleanName.match(KNOWN_FAMILY_RE)?.[1]?.toLowerCase()
    ?? cleanName.match(SLUG_FAMILY_RE)?.[1]?.toLowerCase()
    ?? null;
  return { name: cleanName, family, effort };
}

function resolveCatalogPick(catalog, level, effort) {
  if (!Array.isArray(catalog) || catalog.length === 0) return null;
  const families = FAMILIES_BY_LEVEL[level] ?? [];
  const valid = catalog.filter((entry) => entry && typeof entry.model === 'string' && entry.model.trim());
  // xhigh es opcional: si la familia no lo ofrece se baja a high, nunca más.
  const tries = effort === 'xhigh' ? ['xhigh', 'high'] : [effort];
  const exactFor = (family) => {
    for (const tried of tries) {
      const found = valid.find((entry) => {
        const parsed = parseAntigravityModel(entry.model);
        const efforts = Array.isArray(entry.efforts) && entry.efforts.length ? entry.efforts : parsed.effort ? [parsed.effort] : [];
        return parsed.family === family && efforts.includes(tried);
      });
      if (found) return { entry: found, effort: tried };
    }
    return null;
  };
  const backup = new Set(['argon', 'flash']);
  for (const family of families) {
    if (backup.has(family)) continue;
    const exact = exactFor(family);
    if (exact) return { model: exact.entry.model, family, effort: exact.effort };
  }
  for (const family of families) {
    if (backup.has(family)) {
      const exact = exactFor(family);
      if (exact) return { model: exact.entry.model, family, effort: exact.effort };
    }
    const fallback = valid.find((entry) => parseAntigravityModel(entry.model).family === family);
    if (fallback) {
      const parsed = parseAntigravityModel(fallback.model);
      const pickedEffort = Array.isArray(fallback.efforts) && fallback.efforts[0] ? fallback.efforts[0] : (parsed.effort ?? effort);
      return { model: fallback.model, family, effort: pickedEffort };
    }
  }
  return null;
}

// Modo completo (0.14.0): nunca propone delegar, bajar a un modelo ligero ni rebajar por la cuota.
function classifyToAntigravity(classification) {
  if (classification.model === 'opus') {
    return classification.fallo
      ? { level: 'Alto', effort: 'xhigh', delegate: null, reason: 'fallo difícil o seguridad', isDesign: false }
      : { level: 'Alto', effort: 'xhigh', delegate: null, reason: 'diseño o ambigüedad', isDesign: true };
  }
  if (classification.effort === 'high') {
    return { level: 'Exigente', effort: 'high', delegate: null, reason: 'fallo o pruebas: verificar importa', isDesign: false };
  }
  return { level: 'Normal', effort: 'high', delegate: null, reason: classification.mecanica ? 'tarea mecánica' : 'trabajo habitual', isDesign: false };
}

function unavailableResult(reason) {
  return {
    available: false,
    silent: false,
    recommendation: null,
    action: 'unavailable',
    delegate: null,
    reason,
    message: `NexaKit no pudo recomendar para Antigravity: ${reason}.`,
    source: 'family-guide',
    automaticChange: false,
  };
}

/** Classify a task locally for Antigravity CLI without calling any model or network. */
export async function recommendAntigravityTask(text, options = {}) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_TASK_BYTES) {
    return unavailableResult('texto no válido o superior al límite de 16 KiB');
  }
  const trimmed = text.trim();
  const classification = recomendarPorTexto(trimmed);
  if (!trimmed || (classification.reason === 'trabajo habitual' && !classification.fallo && trimmed.length < 40 && CONFIRMATION_RE.test(trimmed))) {
    return {
      available: true,
      silent: true,
      recommendation: null,
      action: 'keep',
      delegate: null,
      reason: '',
      message: '',
      source: Array.isArray(options.catalog) && options.catalog.length ? 'agy-models' : 'family-guide',
      automaticChange: false,
    };
  }

  const target = classifyToAntigravity(classification);
  const pick = resolveCatalogPick(options.catalog, target.level, target.effort);
  const source = pick ? 'agy-models' : 'family-guide';
  const family = pick?.family ?? DEFAULT_FAMILY_BY_LEVEL[target.level];
  const effort = pick?.effort ?? (target.effort === 'xhigh' ? 'high' : target.effort);
  const model = pick?.model ?? null;
  const familyLabel = FAMILY_LABELS[family] ?? capitalize(family);
  const label = `${familyLabel} · ${effort}`;

  const current = parseAntigravityModel(options.currentModel);
  let action = 'model';
  if (isAtLeast(current, family, effort)) action = 'keep';
  else if (current.family && current.family === family) action = 'effort';

  const proposal = model ? `${model} (${label})` : label;

  return {
    available: true,
    silent: false,
    recommendation: { level: target.level, family, model, effort, label },
    action,
    delegate: target.delegate,
    reason: target.reason,
    message: `NexaKit recomienda ${proposal}. Razón: ${target.reason}.`,
    source,
    automaticChange: false,
  };
}
