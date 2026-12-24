import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyReviewInstructions, planReviewInstructions } from '../src/review-instructions.js';

const leer = (rel) => fs.readFile(new URL(`../${rel}`, import.meta.url), 'utf8');

test('el bloque global da la calidad por delante, reparte por contexto, subagentes opcionales y revisión cruzada antes del PR', async (t) => {
  const homeDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'orquesta-'));
  t.after(() => fs.rm(homeDirectory, { recursive: true, force: true }));
  await applyReviewInstructions(await planReviewInstructions({ homeDirectory }), { assertHeld: async () => {} });
  const block = (await fs.readFile(path.join(homeDirectory, '.claude', 'CLAUDE.md'), 'utf8'))
    .match(/<!-- nexakit:review:start -->[\s\S]*?<!-- nexakit:review:end -->/u)[0];
  const plano = block.replace(/\s+/gu, ' ');
  assert.doesNotMatch(block, /revision-cruzada/u);
  // Superpowers cuando hay algo que pensar; un cambio pequeño va directo y no se aprueba documento a documento (0.15.6).
  assert.match(plano, /Usa las skills de Superpowers cuando haya algo que diseñar, varios pasos o un fallo difícil; un cambio pequeño y claro se hace directamente, con sus pruebas/u);
  assert.match(plano, /Está terminado cuando cumple lo pedido y lo has comprobado ejecutándolo/u);
  assert.match(plano, /Encargarte una tarea ya aprueba su diseño y su plan/u);
  // Los límites no se mueven: qué va sin permiso, qué con autorización y qué con acuerdo.
  assert.match(plano, /Sin permiso: commits locales en ramas de trabajo y notas en la memoria del proyecto/u);
  assert.match(plano, /Con autorización: push, PR y fusión, porque salen de la máquina\. Al terminar usa `nexakit subir`: si la persona lo activó en este proyecto, sube y fusiona con las pruebas en verde sin preguntar; si no, te dirá que se lo pidas, una sola vez y para toda la cadena\. Activarlo lo decide la persona, nunca tú/u);
  assert.match(plano, /Con acuerdo: borrar código existente, aunque el TDD lo pida/u);
  assert.match(plano, /antes de algo irreversible o que salga de la máquina/u);
  assert.match(plano, /Modo tutor[^.]*solo si lo pide/u);
  // La calidad antes que ahorrar tokens; el modelo y el esfuerzo de la sesión son de la persona.
  assert.match(plano, /La calidad del resultado va antes que ahorrar tokens/u);
  assert.match(plano, /El modelo y el esfuerzo de la sesión los elige la persona: no los cambies/u);
  // Delegar cuando compensa, con el mismo criterio para las otras IA y los subagentes; el detalle está en las skills.
  assert.match(plano, /Compensa encargarles una pieza independiente, con diseño claro y lo bastante grande[^.]*; el resto hazlo tú/u);
  assert.match(plano, /Para una tarea de varias piezas, skill director; para un encargo suelto, skill fabrica/u);
  assert.match(plano, /Los subagentes siguen el mismo criterio/u);
  for (const nivel of ['ligero', 'normal', 'exigente', 'alto']) assert.match(block, new RegExp(nivel, 'u'));
  assert.match(block, /niveles:nivel-<nivel>/u);
  assert.match(plano, /nivel_<nivel>/u);
  // Una sola comprobación final antes del PR, y nunca con órdenes ajenas sin aprobación.
  assert.match(plano, /Antes de un PR, una comprobación final, no una por paso: quality-gate y la fábrica \(skill fabrica\) con las IA que tengan cuota, sin esperar a que te lo pidan/u);
  assert.doesNotMatch(plano, /solo cuando la persona lo pida|solo cuando la persona la pida/u);
  // Se elimina: delegar todo, encargar primero, vetos, lanzar la fábrica por su cuenta y el ahorro por delante.
  assert.doesNotMatch(plano, /PRIMERO|se encargan primero|\[sin encargo\]|la lanzas tú, sin pedir permiso|Trabaja tú solo lo que se hace en uno o dos pasos|ahorra tokens|de uno en uno|\(obligatorio\)|plena capacidad|Reparte tú, sin pedir permiso/u);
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
