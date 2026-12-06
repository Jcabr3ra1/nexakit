import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyReviewInstructions, planReviewInstructions } from '../src/review-instructions.js';

const leer = (rel) => fs.readFile(new URL(`../${rel}`, import.meta.url), 'utf8');

test('el bloque global trabaja a plena capacidad: equipo autónomo, subagentes opcionales y revisión cruzada antes del PR', async (t) => {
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
  assert.match(plano, /Subagentes \(opcionales\), para trabajo en paralelo o largo; puedes hacerlo tú/u);
  for (const nivel of ['ligero', 'normal', 'exigente', 'alto']) assert.match(block, new RegExp(nivel, 'u'));
  assert.match(block, /niveles:nivel-<nivel>/u);
  assert.match(block, /nivel_<nivel>/u);
  assert.match(block, /bifurca la sesión \(fork\)|bifurca la\s+sesión \(fork\)/u);
  // Equipo autónomo (0.15.0): Claude reparte sin pedir permiso, por tipo, en paralelo y en su propia copia.
  assert.match(plano, /Equipo: Codex y Antigravity trabajan contigo\. Reparte tú, sin pedir permiso/u);
  assert.match(plano, /el diseño, lo difícil y la seguridad son tuyos/u);
  assert.match(plano, /fabrica_encargar \(o ~\/\.nexakit\/nexakit encargar\) y su tipo \(implementar, pruebas, depurar, refactor, interfaz o documentar\)/u);
  assert.match(plano, /nexakit elige IA, modelo y esfuerzo según la tarea, sin vetar ninguno/u);
  assert.match(plano, /Puede correr a la vez un encargo de Codex y otro de Antigravity/u);
  assert.match(plano, /git worktree add fuera del repo\); mientras corren, trabaja ahí sin commits ni ramas nuevas/u);
  // Aviso al terminar (0.15.3): la orden de espera en segundo plano, sin consultar en bucle.
  assert.match(plano, /Lanza en segundo plano la orden esperar que devuelve: te avisa al terminar/u);
  assert.match(plano, /Sin cuota o si no conviene, hazlo tú y dilo/u);
  assert.match(plano, /consulta a Gemini \(skill investigar\)/u);
  // Revisión cruzada automática antes de cada PR, con las IA que tengan cuota.
  assert.match(plano, /Revisión cruzada: antes de cada PR, pasa el cambio por la fábrica \(skill fabrica\) sin esperar a que te lo pidan, con las IA que tengan cuota/u);
  assert.doesNotMatch(plano, /solo cuando la persona lo pida|solo cuando la persona la pida/u);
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
