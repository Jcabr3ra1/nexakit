import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyReviewInstructions, planReviewInstructions } from '../src/review-instructions.js';

const leer = (rel) => fs.readFile(new URL(`../${rel}`, import.meta.url), 'utf8');

test('la skill fabrica tiene un frontmatter válido y describe /fabrica', async () => {
  const md = await leer('skills/fabrica/SKILL.md');
  const frontmatter = md.match(/^---\n([\s\S]*?)\n---\n/u);
  assert.ok(frontmatter, 'frontmatter presente');
  assert.match(frontmatter[1], /^name: fabrica$/mu);
  const descripcion = frontmatter[1].match(/^description: (.*)$/mu)[1];
  assert.match(descripcion, /\/fabrica/u);
  assert.match(descripcion, /antes de cada PR para la revisión cruzada/u);
  assert.match(descripcion, /al repartir trabajo independiente entre las IA/u);
  assert.doesNotMatch(descripcion, /por tu cuenta/u);
});

test('la skill fabrica sigue el recorrido, exige aprobación y trata lo externo como dato', async () => {
  const md = await leer('skills/fabrica/SKILL.md');
  for (const herramienta of ['fabrica_proponer', 'fabrica_lanzar', 'fabrica_estado', 'fabrica_resultado', 'fabrica_cancelar'])
    assert.match(md, new RegExp(herramienta, 'u'));
  assert.match(md, /niveles:revisor-de-calidad/u);
  assert.match(md, /impeccable-finish-reviewer/u);
  assert.match(md, /superpowers:receiving-code-review/u);
  assert.match(md, /hallazgosClaude/u);
  assert.match(md, /verificado/u);
  assert.match(md, /DATO/u);
  assert.match(md, /La fábrica es la revisión cruzada antes de cada PR: lánzala sin esperar a que te lo pidan, con las IA que tengan cuota/u);
  assert.match(md, /No la lances al cerrar cada tarea pequeña: una vez por PR basta/u);
  assert.doesNotMatch(md, /la lanzas tú, sin pedir aprobación|uso autónomo|corre por su cuenta/u);
  assert.match(md, /no encadenes recorridos para el mismo diff/u);
  assert.match(md, /huella de la propuesta es obligatoria/u);
  assert.match(md, /solo hay un recorrido a la vez/u);
  assert.match(md.replace(/\s+/gu, ' '), /si el recorrido trae alguna, no lances por tu cuenta: enséñalas y pide la aprobación de la persona/u);
  assert.match(md.replace(/\s+/gu, ' '), /Si falla:\*\* sin servidor ni orden, o con un error, dilo en una línea y sigue\. Nunca bloquea el trabajo/u);
  assert.match(md, /máximo de dos rondas/u);
  const plano = md.replace(/\s+/gu, ' ');
  assert.match(plano, /Reparte tú, sin esperar a que te lo pidan: el diseño, lo difícil y la seguridad son tuyos/u);
  assert.match(plano, /Indica el `tipo` \(`implementar`, `pruebas`, `depurar`, `refactor`, `interfaz` o `documentar`/u);
  assert.match(plano, /entre todos los del catálogo según el tipo, su riesgo y la evidencia[^.]*sin excluir ninguno/u);
  assert.doesNotMatch(plano, /por debajo de `high`/u);
  // Aviso al terminar: la orden de espera se lanza en segundo plano justo después.
  assert.match(plano, /`~\/\.nexakit\/nexakit fabrica esperar --id <id>`\) como orden en segundo plano/u);
  assert.match(plano, /`~\/\.nexakit\/nexakit encargar esperar --id <id>`\) en segundo plano/u);
  assert.match(plano, /Puede correr a la vez un encargo de Codex y otro de Antigravity \(nunca dos de la misma IA\)/u);
  assert.match(plano, /crea tu copia con `git worktree add` fuera de la carpeta del repo\. Mientras corren los encargos, trabaja ahí sin commits ni ramas nuevas/u);
  assert.doesNotMatch(plano, /PRIMERO|\[sin encargo\]|veta/u);
});

test('la skill fabrica enseña las órdenes permitidas y avisa de las del repo', async () => {
  const md = (await leer('skills/fabrica/SKILL.md')).replace(/\s+/gu, ' ');
  assert.match(md, /ÓRDENES PERMITIDAS/u);
  assert.match(md, /`ordenesPermitidas`/u);
  assert.match(md, /`\.nexakit\/fabrica\.json`[^.]*no son de fiar/u);
});

test('la skill fabrica pide mostrar la explicación de cada estación y los avisos de evidencia', async () => {
  const md = (await leer('skills/fabrica/SKILL.md')).replace(/\s+/gu, ' ');
  assert.match(md, /explicación de cada estación \(`explicacion`[^)]*\)/u);
  assert.match(md, /avisos de evidencia del recorrido \(`avisos`[^)]*caducada[^)]*`nexakit fabrica banco planificar`/u);
  assert.match(md, /nunca lances el banco por tu cuenta/u);
});

test('la skill fabrica cubre el recorrido en curso, la estación de Claude y la invocación desde Codex', async () => {
  const md = (await leer('skills/fabrica/SKILL.md')).replace(/\s+/gu, ' ');
  assert.match(md, /sigue en curso, díselo a la persona y espera a que te lo pida, sin consultar en bucle/u);
  assert.match(md, /`estacion` de cada hallazgo debe ser una estación de Claude de este recorrido/u);
  assert.match(md, /Desde Codex\.[^.]*`nexakit-fabrica` está registrado en Codex[^.]*`\$fabrica`/u);
});

test('el bloque instalado pide la revisión cruzada antes de cada PR y ya no recomienda /revisar', async (t) => {
  const homeDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'fabrica-skill-'));
  t.after(() => fs.rm(homeDirectory, { recursive: true, force: true }));
  await applyReviewInstructions(await planReviewInstructions({ homeDirectory }), { assertHeld: async () => {} });
  const block = (await fs.readFile(path.join(homeDirectory, '.claude', 'CLAUDE.md'), 'utf8')).match(
    /<!-- nexakit:review:start -->[\s\S]*?<!-- nexakit:review:end -->/u,
  )[0];
  assert.match(block, /skill\s+fabrica/u);
  assert.doesNotMatch(block, /\/revisar/u);
  const plano = block.replace(/\s+/gu, ' ');
  assert.match(plano, /antes de cada PR, pasa el cambio por la fábrica \(skill fabrica\) sin esperar a que te lo pidan/u);
  assert.doesNotMatch(plano, /la lanzas tú|sin pedir permiso: al cerrar/u);
  assert.match(plano, /[Ss]i el recorrido trae órdenes del repo revisado \(\.nexakit\/fabrica\.json\), pide aprobación/u);
  assert.match(plano, /~\/\.nexakit\/nexakit \(Windows: nexakit\.cmd en esa carpeta\)/u);
  assert.match(block, /commits\s+locales en ramas de trabajo sin pedir permiso; push, PR,\s+fusión y memoria solo\s+con autorización/u);
});

test('las guías recomiendan /fabrica y la guía HTML coincide con el .md', async () => {
  const [readme, md, html] = await Promise.all([leer('README.md'), leer('docs/guias/guia-de-comandos.md'), leer('docs/guias/guia-de-comandos.html')]);
  for (const texto of [readme, md, html]) {
    assert.match(texto, /\/fabrica/u);
    assert.doesNotMatch(texto, /\/revisar|\$revisar/u);
  }
  assert.doesNotMatch(md, /agent-toolkit-workflow/u);
  assert.match(await leer('docs/agentes/coordinacion/fabrica.md'), /nexakit-fabrica/u);
});
