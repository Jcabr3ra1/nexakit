// Modo completo (0.14.0): los agentes que genera nexakit trabajan con su modelo y esfuerzo completos, sin tope de
// turnos, sin pedir brevedad y sin la regla de «una orden por llamada al shell», en Claude, Codex y Antigravity.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { getStaticTOMLValue, parseTOML } from 'toml-eslint-parser';
import { renderAntigravityAgents } from '../src/antigravity-agents.js';
import { teamPlan } from '../src/codex-team.js';
import { levelAgentPlan } from '../src/level-agents.js';

const RECORTES = /maxTurns|maxSteps|omitClaudeMd|Una orden por llamada|máximo \d+ palabras|menos de \d+ palabras|Responde breve|tope de \d+ pasos|Presupuesto orientativo|Cuida el gasto/u;
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentes-completos-'));
after(() => fs.rm(root, { recursive: true, force: true }));

async function codexHome(efforts = ['low', 'medium', 'high', 'xhigh']) {
  const dir = await fs.mkdtemp(path.join(root, 'home-'));
  const models = ['Fast and affordable model', 'Latest workhorse model', 'Frontier intelligence'].map((description, i) => ({
    slug: ['rapido', 'diario', 'frontera'][i], description,
    supported_reasoning_levels: efforts.map((effort) => ({ effort })),
  }));
  await fs.writeFile(path.join(dir, 'models_cache.json'), JSON.stringify({ models }));
  return dir;
}

const frontmatter = (md) => Object.fromEntries(md.match(/^---\n([\s\S]*?)\n---/u)[1].split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));

test('los niveles de Claude usan sonnet u opus con esfuerzo medio o más, sin tope de turnos ni brevedad', async () => {
  const esperado = { ligero: ['sonnet', 'medium'], normal: ['sonnet', 'high'], exigente: ['opus', 'high'], alto: ['opus', 'xhigh'] };
  for (const [nivel, [model, effort]] of Object.entries(esperado)) {
    const md = await fs.readFile(new URL(`../plugins/niveles/agents/nivel-${nivel}.md`, import.meta.url), 'utf8');
    const campos = frontmatter(md);
    assert.deepEqual([campos.model, campos.effort], [model, effort], nivel);
    assert.match(campos.description, new RegExp(`\\(${model}, ${effort}\\)`, 'u'), nivel);
    assert.doesNotMatch(md, RECORTES, nivel);
  }
});

test('los especialistas de Claude usan opus o sonnet con esfuerzo alto y sin tope de turnos', async () => {
  const dir = new URL('../plugins/niveles/agents/', import.meta.url);
  const especialistas = (await fs.readdir(dir)).filter((n) => n.endsWith('.md') && !n.startsWith('nivel-'));
  assert.equal(especialistas.length, 6);
  for (const nombre of especialistas) {
    const md = await fs.readFile(new URL(nombre, dir), 'utf8');
    const campos = frontmatter(md);
    assert.ok(['opus', 'sonnet'].includes(campos.model), nombre);
    assert.equal(campos.effort, 'high', nombre);
    assert.doesNotMatch(md, RECORTES, nombre);
  }
  for (const nombre of ['revisor-de-calidad.md', 'investigador.md'])
    assert.equal(frontmatter(await fs.readFile(new URL(nombre, dir), 'utf8')).model, 'opus', nombre);
});

test('los agentes de Antigravity no bajan a flash_lite ni a esfuerzo bajo y no llevan tope de pasos', async () => {
  const agentes = await renderAntigravityAgents();
  assert.equal(agentes.length, 10);
  for (const agente of agentes) {
    assert.doesNotMatch(agente.content, RECORTES, agente.name);
    assert.doesNotMatch(agente.content, /flash_lite|^effort: low$/mu, agente.name);
  }
  const porNombre = Object.fromEntries(agentes.map((a) => [a.name, a.content]));
  assert.match(porNombre['nivel-ligero'], /^model: flash\neffort: medium$/mu);
  assert.match(porNombre['nivel-normal'], /^model: flash\neffort: high$/mu);
  assert.match(porNombre['nivel-exigente'], /^model: pro\neffort: high$/mu);
  assert.match(porNombre['nivel-alto'], /^model: pro\neffort: max$/mu);
  assert.match(porNombre['nivel-alto'], /\(pro, max\)/u);
});

test('los niveles de Codex usan el modelo de uso diario o el más capaz con medium, high y xhigh', async () => {
  const plan = await levelAgentPlan({ codexHome: await codexHome() });
  assert.deepEqual(plan.files.map((f) => [f.level, f.model, f.effort]), [
    ['ligero', 'diario', 'medium'], ['normal', 'diario', 'high'], ['exigente', 'frontera', 'high'], ['alto', 'frontera', 'xhigh'],
  ]);
  for (const archivo of plan.files)
    assert.doesNotMatch(getStaticTOMLValue(parseTOML(archivo.content)).developer_instructions, RECORTES, archivo.name);
});

test('sin xhigh en el catálogo, el nivel alto usa el esfuerzo más alto que sí ofrece el modelo', async () => {
  const plan = await levelAgentPlan({ codexHome: await codexHome(['low', 'medium', 'high']) });
  assert.deepEqual(plan.files.find((f) => f.level === 'alto').effort, 'high');
});

test('el equipo de Codex no lleva tope de pasos, brevedad ni la regla de órdenes', async () => {
  const plan = await teamPlan({ codexHome: await codexHome() });
  assert.equal(plan.files.length, 10);
  for (const archivo of plan.files) {
    assert.ok(archivo.content, archivo.name);
    assert.doesNotMatch(getStaticTOMLValue(parseTOML(archivo.content)).developer_instructions, RECORTES, archivo.name);
  }
  const porNombre = Object.fromEntries(plan.files.map((f) => [f.name, f]));
  assert.deepEqual([porNombre.revisor_de_calidad.model, porNombre.revisor_de_calidad.effort], ['frontera', 'high']);
  assert.deepEqual([porNombre.investigador.model, porNombre.investigador.effort], ['frontera', 'high']);
  assert.deepEqual([porNombre.subir_al_repo.model, porNombre.subir_al_repo.effort], ['diario', 'high']);
  assert.doesNotMatch(plan.limitations.join(' '), /presupuestos de pasos/u);
});
