import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { getStaticTOMLValue, parseTOML } from 'toml-eslint-parser';
import { agentModels, familyOfModel } from './agent-models.js';
import { listAntigravityModels } from './antigravity-models.js';
import pkg from '../package.json' with { type: 'json' };

// Capacidad completa: Neon es el modelo intermedio (normal y exigente), Carbon el del trabajo alto; Argon y Flash
// quedan al final solo como respaldo para catálogos antiguos. Sin la variante xhigh, alto usa high.
const ANTIGRAVITY_FAMILIES_BY_LEVEL = {
  Ligero: ['helium', 'hydrogen', 'neon', 'flash', 'argon'],
  Normal: ['neon', 'helium', 'hydrogen', 'flash', 'argon'],
  Exigente: ['neon', 'carbon', 'helium', 'hydrogen', 'argon', 'flash'],
  Alto: ['carbon', 'neon', 'argon', 'flash'],
};
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];

export function recommendAntigravity(models, { level, effort }) {
  // Por encima de high, sin la variante pedida se baja un escalón hasta high (xhigh → high), nunca más.
  const wanted = EFFORT_ORDER.indexOf(effort);
  const floor = Math.min(EFFORT_ORDER.indexOf('high'), wanted);
  const tries = wanted < 0 ? [effort] : EFFORT_ORDER.slice(floor, wanted + 1).reverse();
  // Por familia en el orden del nivel: Carbon con high gana a Neon con xhigh en el nivel alto.
  for (const family of ANTIGRAVITY_FAMILIES_BY_LEVEL[level]) {
    for (const tried of tries) {
      const match = models.find(({ model, efforts }) => model.startsWith('gemini-') && efforts.includes(tried) && familyOfModel(model) === family);
      if (match) return { model: match.model, effort: tried };
    }
  }
  return null;
}

export async function inspectModels({
  homeDirectory = os.homedir(),
  environment = process.env,
  codexProfile,
  runCommand,
  includeAntigravity = true,
} = {}) {
  const codexHome = environment.CODEX_HOME ?? path.join(homeDirectory, '.codex');
  const claudeHome = environment.CLAUDE_CONFIG_DIR ?? path.join(homeDirectory, '.claude');
  const old = await agentModels({ codexHome, claudeHome });
  let cache = {},
    config = {},
    settings = {};
  try {
    cache = JSON.parse(await fs.readFile(path.join(codexHome, 'models_cache.json'), 'utf8'));
  } catch {}
  try {
    config = getStaticTOMLValue(parseTOML(await fs.readFile(path.join(codexHome, 'config.toml'), 'utf8')));
  } catch {}
  try {
    settings = JSON.parse(await fs.readFile(path.join(claudeHome, 'settings.json'), 'utf8'));
  } catch {}
  const profile = codexProfile ?? config.profile;
  const selected = profile ? config.profiles?.[profile] : null;
  let storedCodex =
    profile && !selected
      ? null
      : {
          model: selected?.model ?? config.model ?? null,
          effort: selected?.model_reasoning_effort ?? config.model_reasoning_effort ?? null,
        };
  // Modern Codex profiles can also be separate files; no shell interpolation.
  if (profile && /^[a-zA-Z0-9._-]+$/u.test(profile)) {
    try {
      const layer = getStaticTOMLValue(
        parseTOML(await fs.readFile(path.join(codexHome, `${profile}.config.toml`), 'utf8')),
      );
      storedCodex = {
        model: layer.model ?? config.model ?? null,
        effort: layer.model_reasoning_effort ?? config.model_reasoning_effort ?? null,
      };
    } catch {}
  }
  let antigravity = [],
    error = null;
  if (includeAntigravity) ({ models: antigravity, error } = await listAntigravityModels({ environment, runCommand }));
  const codex = old.codex.models.map((item) => ({
    ...item,
    defaultEffort: cache.models?.find((m) => m.slug === item.model)?.default_reasoning_level ?? null,
  }));
  return {
    catalogs: { claude: old.claude.map((m) => ({ ...m, defaultEffort: 'medium' })), codex, antigravity },
    stored: {
      claude: {
        model: settings.model ?? null,
        effort: settings.modelSettings?.[settings.model]?.effortLevel ?? settings.effortLevel ?? null,
      },
      codex: storedCodex,
      antigravity: null,
    },
    sources: {
      claude: `lista incluida en nexakit ${pkg.version}`,
      codex: 'models_cache.json de Codex',
      antigravity: error ?? 'agy models; el esfuerzo forma parte del id',
    },
    levels: old.levels,
  };
}

export async function validateReviewChoice(options) {
  const data = await inspectModels({ ...options, includeAntigravity: options.client === 'antigravity' });
  const match = data.catalogs[options.client]?.find((item) => item.model === options.model);
  if (!match || !match.efforts.includes(options.effort))
    throw new Error('Modelo o esfuerzo no disponible en el catálogo real; consulta nexakit modelo.');
}
export async function runModelCommand(args, { out, err }, options = {}) {
  let level, client, profile;
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i],
      value = args[++i];
    if (seen.has(flag) || !value) {
      await err('Argumentos de modelo inválidos.\n');
      return 2;
    }
    seen.add(flag);
    if (flag === '--nivel') level = value;
    else if (flag === '--ia') client = value;
    else if (flag === '--perfil-codex') profile = value;
    else return 2;
  }
  if (client && !['claude', 'codex', 'antigravity'].includes(client)) return 2;
  const data = await inspectModels({ ...options, codexProfile: profile });
  const row = level ? data.levels.find((x) => x.level.toLowerCase() === level.toLowerCase()) : null;
  if (level && !row) return 2;
  for (const ia of client ? [client] : ['claude', 'codex', 'antigravity']) {
    await out(`${ia}: ${data.sources[ia]}\n`);
    for (const model of data.catalogs[ia]) {
      const defaultEffort = ia === 'antigravity' ? '' : ` · defecto ${model.defaultEffort ?? 'no informado'}`;
      await out(`  ${model.model} · ${model.efforts.join(', ')}${defaultEffort}\n`);
    }
    const stored = data.stored[ia],
      wanted = row && (ia === 'antigravity' ? recommendAntigravity(data.catalogs[ia], row) : row[ia]);
    const mark =
      !stored?.model || !stored?.effort || !wanted
        ? '?'
        : stored.model === wanted.model && stored.effort === wanted.effort
          ? '✓'
          : '→';
    const recommendation = wanted ? ` · recomendado ${wanted.model} · ${wanted.effort}`
      : row && ia === 'antigravity' ? ' · sin recomendación disponible' : '';
    await out(`${mark} Guardado: ${stored?.model ?? 'no comprobable'} · ${stored?.effort ?? 'no informado'}${recommendation}\n`);
  }
  await out('Compara lo guardado; una sesión abierta puede diferir. Compruébalo en /model.\n');
  return 0;
}
