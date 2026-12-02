import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyReviewInstructions, planReviewInstructions } from '../src/review-instructions.js';

const leer = (rel) => fs.readFile(new URL(`../${rel}`, import.meta.url), 'utf8');

test('el bloque global trabaja a plena capacidad: subagentes opcionales y encargos y fábrica solo a petición', async (t) => {
  const homeDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'orquesta-'));
  t.after(() => fs.rm(homeDirectory, { recursive: true, force: true }));
  await applyReviewInstructions(await planReviewInstructions({ homeDirectory }), { assertHeld: async () => {} });
  const block = (await fs.readFile(path.join(homeDirectory, '.claude', 'CLAUDE.md'), 'utf8'))
    .match(/<!-- nexakit:review:start -->[\s\S]*?<!-- nexakit:review:end -->/u)[0];
  const plano = block.replace(/\s+/gu, ' ');
  assert.doesNotMatch(block, /revision-cruzada/u);
  // Se mantiene: Superpowers, commits y autorización, no preguntar de más, modo tutor a petición.
  assert.match(plano, /proceso de Superpowers \(obligatorio\)/u);
  assert.match(plano, /commits locales en ramas de trabajo sin pedir permiso; push, PR, fusión y memoria solo con autorización/u);
  assert.match(plano, /No pidas confirmaciones dentro de una tarea ya autorizada/u);
  assert.match(plano, /Modo tutor[^.]*solo si (?:la persona )?lo pide/u);
  // Plena capacidad: la calidad antes que ahorrar tokens.
  assert.match(plano, /Trabaja a plena capacidad: la calidad del resultado va antes que ahorrar tokens/u);
  // Subagentes opcionales, para paralelo o trabajo largo; no hay que delegar todo.
  assert.match(plano, /Subagentes \(opcionales\): úsalos para trabajo independiente en paralelo o de larga duración/u);
  assert.match(plano, /no hace falta delegar todo y puedes hacer el trabajo tú/u);
  for (const nivel of ['ligero', 'normal', 'exigente', 'alto']) assert.match(block, new RegExp(nivel, 'u'));
  assert.match(block, /niveles:nivel-<nivel>/u);
  assert.match(block, /nivel_<nivel>/u);
  assert.match(block, /bifurca la sesión \(fork\)|bifurca la\s+sesión \(fork\)/u);
  // Encargos y fábrica, solo a petición.
  assert.match(plano, /Encargos a Codex o Antigravity \(fabrica_encargar o ~\/\.nexakit\/nexakit encargar\): solo cuando la persona lo pida/u);
  assert.match(plano, /La fábrica \(revisión con varias IA\) solo cuando la persona la pida \(\/fabrica o «pásalo por la fábrica»\); no la lances sola al cerrar cada tarea/u);
  // Se elimina: delegar todo, encargar primero, vetos, lanzar la fábrica por su cuenta y el ahorro por delante.
  assert.doesNotMatch(plano, /PRIMERO|se encargan primero|\[sin encargo\]|la lanzas tú, sin pedir permiso|Trabaja tú solo lo que se hace en uno o dos pasos|ahorra tokens|de uno en uno/u);
});

test('los subagentes de nivel se ofrecen para cualquier tarea, no solo para la revisión', async () => {
  for (const nivel of ['ligero', 'normal', 'exigente', 'alto']) {
    const md = await leer(`plugins/niveles/agents/nivel-${nivel}.md`);
    assert.doesNotMatch(md, /revision-cruzada|revisión cruzada/u, nivel);
    assert.match(md.match(/^description: (.*)$/mu)[1], /Úsalo (?:para|cuando)/u, nivel);
    assert.doesNotMatch(md, /\d+ palabras|Responde breve/u, nivel);
    assert.match(md, /rutas con línea/u, nivel);
  }
  const { levelAgentPlan } = await import('../src/level-agents.js');
  assert.equal(typeof levelAgentPlan, 'function');
  assert.doesNotMatch(await leer('src/level-agents.js'), /revision-cruzada|revisión cruzada/u);
  assert.doesNotMatch(await leer('src/level-agents.js'), /\d+ palabras|Responde breve/u);
});

test('fabrica es la única skill de revisión y revision-cruzada y revisar quedan retiradas', async () => {
  await assert.rejects(fs.access(new URL('../skills/revision-cruzada/SKILL.md', import.meta.url)));
  await assert.rejects(fs.access(new URL('../skills/revisar/SKILL.md', import.meta.url)));
  const fabrica = await leer('skills/fabrica/SKILL.md');
  assert.doesNotMatch(fabrica, /(?<!--)revision-cruzada|automátic/u);
  const { RETIRED_SKILLS } = await import('../src/toolkit-setup.js');
  assert.ok(RETIRED_SKILLS.includes('revision-cruzada'));
  assert.ok(RETIRED_SKILLS.includes('revisar'));
  for (const rel of ['skills/quality-gate/SKILL.md', 'README.md', 'docs/guias/guia-de-comandos.md', 'docs/guias/guia-de-comandos.html', 'docs/skills/superpowers-integration.md', 'docs/agentes/coordinacion/fabrica.md'])
    assert.doesNotMatch(await leer(rel), /(?<!--)revision-cruzada|[Rr]evisión automática/u, rel);
});
