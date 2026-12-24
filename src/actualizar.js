// `nexakit actualizar`: pone la última versión publicada en ~/.nexakit y renueva lo que nexakit ya tenía puesto en las IA
// (skills base, mods, instrucciones, agentes de Codex, MCP). No toca proyectos ni memorias, y no añade nada a una IA
// que no lo tuviera. Con `--activar`, el mod nexakit-sesion la lanza al abrir una sesión: sale enseguida y el trabajo
// sigue en un proceso aparte, una vez al día como mucho.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCliInvocation } from './cli-executable.js';
import { staleTeamMarks, teamPlan, writeTeam } from './codex-team.js';
import { acquireLock, defaultIsAlive } from './install-lock.js';
import { applyLeccionesInstructions, planLeccionesInstructions } from './lecciones-instructions.js';
import { ACTIONABLE_LINK_STATES, READY_LINK_STATES } from './link-states.js';
import { MODS, applyMod, inspectMods } from './mods.js';
import { guardarPreferencias, leerPreferencias } from './preferencias-globales.js';
import { applyReviewInstructions, planReviewInstructions } from './review-instructions.js';
import { planStableCommand, writeStableCommand } from './stable-command.js';
import { actualRoot, compareVersions, ensureStableInstall, nexakitDir, readActualVersion } from './stable-install.js';
import { defaultRunner } from './superpowers.js';
import { applyFabricaMcp, executable, resolveNodeExecutable, setupToolkit } from './toolkit-setup.js';

const HORA = 60 * 60 * 1000;
const CADA_MS = 20 * HORA;
const BIN = fileURLToPath(new URL('../bin/nexakit.js', import.meta.url));
const NOMBRES = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
export const rutaEstado = (homeDirectory) => path.join(nexakitDir(homeDirectory), 'actualizacion.json');

const USO = `Uso: nexakit actualizar
     nexakit actualizar --activar|--desactivar
     nexakit actualizar --estado [--json]

Pone la última versión de nexakit en tu equipo y renueva sus skills, mods e instrucciones en tus IA. No toca tus
proyectos. Las sesiones abiertas siguen con la anterior: la nueva se usa al abrir la siguiente.
--activar lo hace solo al abrir Claude Code, una vez al día como mucho y nunca con un encargo o un director en marcha.
`;

const mensaje = (error) => String(error instanceof Error ? error.message : error).trim().split('\n')[0].slice(0, 300);

export async function leerEstado(homeDirectory) {
  try {
    const dato = JSON.parse(await fs.readFile(rutaEstado(homeDirectory), 'utf8'));
    return dato && typeof dato === 'object' && !Array.isArray(dato) ? dato : {};
  } catch {
    return {};
  }
}

async function guardarEstado(homeDirectory, cambios) {
  const ruta = rutaEstado(homeDirectory);
  const temporal = `${ruta}.${process.pid}.tmp`;
  await fs.writeFile(temporal, `${JSON.stringify({ ...(await leerEstado(homeDirectory)), ...cambios }, null, 2)}\n`, { mode: 0o600 });
  try {
    await fs.rename(temporal, ruta);
  } finally {
    await fs.rm(temporal, { force: true });
  }
}

// npm se busca en el PATH y se ejecuta con node, sin pasar por npm.cmd: aquí no hay un `npx` que diga dónde está.
async function npmDelEquipo(environment) {
  const { executable: programa, argsPrefix } = await resolveCliInvocation({ name: 'npm', environment })
    .catch(() => { throw new Error('No encontré npm en este equipo.'); });
  return (args) => {
    const r = spawnSync(programa, [...argsPrefix, ...args], { encoding: 'utf8', timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: environment });
    return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr || r.error?.message || '' };
  };
}

async function conCerrojo(homeDirectory, hacer) {
  const lock = await acquireLock(nexakitDir(homeDirectory));
  try {
    return await hacer(lock);
  } finally {
    await lock.release();
  }
}

/** Renueva lo que ya había en cada IA con la versión de `~/.nexakit/actual`. Un paso que falla no impide los demás. */
export async function renovarIA({ homeDirectory, environment = process.env, codexHome = environment.CODEX_HOME ?? path.join(homeDirectory, '.codex'), runCommand } = {}) {
  const toolkitRoot = actualRoot(homeDirectory);
  const hecho = [], fallos = [];
  const paso = async (nombre, hacer) => {
    try {
      if (await hacer()) hecho.push(nombre);
    } catch (error) {
      fallos.push(`${nombre}: ${mensaje(error)}`);
    }
  };
  const comunes = { homeDirectory, environment, codexHome };

  await paso('orden nexakit', async () => {
    const plan = await planStableCommand({ homeDirectory, nodePath: await resolveNodeExecutable(environment), toolkitRoot });
    return plan.state === 'distinto' && conCerrojo(homeDirectory, (lock) => writeStableCommand(plan, lock));
  });

  const estado = await setupToolkit({ ...comunes, toolkitRoot }).catch((error) => {
    fallos.push(`skills base: ${mensaje(error)}`);
    return null;
  });
  for (const agente of estado?.clients ?? []) {
    const suyas = estado.skills.filter((s) => s.client === agente);
    const retiradas = estado.retiredSkills.some((s) => s.client === agente && s.owned);
    // Sin ningún enlace de nexakit, la persona no lo usa en esa IA: no se le añade.
    if (!retiradas && !suyas.some((s) => READY_LINK_STATES.includes(s.state))) continue;
    if (retiradas || suyas.some((s) => ACTIONABLE_LINK_STATES.includes(s.state)))
      await paso(`skills base de ${NOMBRES[agente]}`, async () => (await setupToolkit({ ...comunes, toolkitRoot, agent: agente, apply: true })).applied);
    const mcp = estado.mcp.fabrica[agente];
    if (mcp && !mcp.bloqueado && (mcp.reparar || mcp.retirar))
      await paso(`fábrica en ${NOMBRES[agente]}`, () => applyFabricaMcp(agente, { ...comunes, toolkitRoot, ...(runCommand && { runCommand }) }));
  }

  for (const [nombre, planear, aplicar] of [
    ['reglas de trabajo', planReviewInstructions, applyReviewInstructions],
    ['lecciones', planLeccionesInstructions, applyLeccionesInstructions],
  ])
    await paso(nombre, () => conCerrojo(homeDirectory, async (lock) => {
      const plan = await planear(comunes);
      // Solo los bloques que nexakit ya había escrito y nadie editó.
      const items = plan.items.filter((item) => item.state === 'pending' && item.update);
      if (items.length) await aplicar({ ...plan, items }, lock);
      return items.length > 0;
    }));

  await paso('agentes de Codex', async () => {
    const plan = await teamPlan({ codexHome });
    const { migrable } = await staleTeamMarks(plan);
    if (migrable.length) await writeTeam(plan, { update: true, names: migrable });
    return migrable.length > 0;
  });

  if (runCommand || (await executable('claude', environment))) {
    const run = runCommand ?? (await defaultRunner('claude', environment));
    const mods = await inspectMods({ agentsFound: { claude: true }, runCommand: run, toolkitRoot });
    const viejos = MODS.filter((mod) => mods[mod.name] === 'actualizable');
    // El catálogo de mods se refresca antes: con una copia vieja, actualizar no encontraría la versión nueva.
    if (viejos.length) await run('claude', ['plugin', 'marketplace', 'update', 'agent-toolkit']);
    for (const mod of viejos) await paso(`mod ${mod.name}`, () => applyMod(mod.name, 'actualizable', { runCommand: run }));
  }
  return { hecho, fallos };
}

// El trabajo en marcha se queda con la versión con la que empezó: no se cambia nada debajo de él. Un director olvidado
// a medias no frena las actualizaciones para siempre.
const OLVIDADO_MS = 7 * 24 * HORA;
async function trabajoEnMarcha(homeDirectory, ahora) {
  const { leerActivo } = await import('../dist/fabrica/rastro.js');
  const { listar } = await import('../dist/fabrica/director/estado.js');
  const activo = leerActivo(homeDirectory);
  if (activo && defaultIsAlive(activo.pid)) return true;
  return (await listar(homeDirectory)).some((e) => e.fase === 'en-curso' && !(ahora - Date.parse(e.inicio) > OLVIDADO_MS));
}

const lanzarAparte = (homeDirectory) => {
  const hijo = spawn(process.execPath, [BIN, 'actualizar', '--en-segundo-plano'], { cwd: nexakitDir(homeDirectory), detached: true, windowsHide: true, stdio: 'ignore' });
  hijo.on('error', () => {});
  hijo.unref();
};

// La versión nueva renueva las IA con su propio código: es la que sabe qué trae.
function renovarConLaNueva(homeDirectory, environment) {
  const r = spawnSync(process.execPath, [path.join(actualRoot(homeDirectory), 'bin', 'nexakit.js'), 'actualizar', '--renovar'], {
    cwd: nexakitDir(homeDirectory), encoding: 'utf8', timeout: 10 * 60_000, windowsHide: true, env: environment,
  });
  try {
    const { hecho, fallos } = JSON.parse(r.stdout);
    return { hecho, fallos };
  } catch {
    return { hecho: [], fallos: [`renovar tus IA: ${mensaje(r.stderr || r.error?.message || 'sin respuesta')}`] };
  }
}

async function actualizar({ homeDirectory, environment, runNpm, renovar }) {
  const de = await readActualVersion(homeDirectory);
  if (!de) throw new Error('No encontré nexakit instalado en ~/.nexakit. Ejecuta `npx nexakit`.');
  const npm = runNpm ?? (await npmDelEquipo(environment));
  const consulta = await npm(['view', 'nexakit', 'version', '--prefer-online']);
  const ultima = String(consulta.stdout ?? '').trim();
  if (consulta.status !== 0 || !/^\d+\.\d+\.\d+$/u.test(ultima)) throw new Error(`npm no dijo cuál es la última versión: ${mensaje(consulta.stderr || 'sin detalle')}`);
  const nueva = compareVersions(ultima, de) > 0;
  if (nueva) await conCerrojo(homeDirectory, (lock) => ensureStableInstall({ homeDirectory, version: ultima, lock, runNpm: npm }));
  return { de, version: nueva ? ultima : de, nueva, ...(await renovar(homeDirectory, environment)) };
}

export async function runActualizarCommand(argv, { out, err }, options = {}) {
  const homeDirectory = options.homeDirectory ?? os.homedir();
  const environment = options.environment ?? process.env;
  const ahora = options.now ?? Date.now();
  const [modo, extra] = argv;
  if (argv.length === 1 && ['--help', '-h'].includes(modo)) {
    await out(USO);
    return 0;
  }
  const modos = [undefined, '--activar', '--desactivar', '--estado', '--auto', '--en-segundo-plano', '--renovar'];
  if (!modos.includes(modo) || argv.length > 2 || (extra !== undefined && !(modo === '--estado' && extra === '--json'))) {
    await err(USO);
    return 2;
  }
  // Interna: la llama la versión recién instalada.
  if (modo === '--renovar') {
    await out(`${JSON.stringify(await renovarIA({ homeDirectory, environment, ...(options.runCommand && { runCommand: options.runCommand }) }))}\n`);
    return 0;
  }
  if (modo === '--activar' || modo === '--desactivar') {
    try {
      guardarPreferencias({ actualizar: modo === '--activar' }, { homeDirectory });
    } catch (error) {
      await err(`No se pudo guardar la preferencia: ${mensaje(error)}\n`);
      return 1;
    }
  }
  const activa = leerPreferencias({ homeDirectory }).actualizar === true;
  if (['--activar', '--desactivar', '--estado'].includes(modo)) {
    const estado = await leerEstado(homeDirectory);
    const version = await readActualVersion(homeDirectory);
    if (extra === '--json') await out(`${JSON.stringify({ activa, version, ...estado })}\n`);
    else {
      await out(activa ? 'Actualización automática activada: nexakit se pone al día al abrir Claude Code, una vez al día como mucho.\n' : 'Actualización automática desactivada. Actualiza cuando quieras con nexakit actualizar.\n');
      await out(`Versión instalada: ${version ?? 'ninguna'}\n${estado.fallo ? `El último intento falló: ${estado.fallo}\n` : ''}`);
    }
    return 0;
  }

  // La lanza el mod al abrir sesión: decide deprisa y no espera a que termine.
  if (modo === '--auto') {
    const ultimo = Date.parse((await leerEstado(homeDirectory)).intento ?? '');
    if (!activa || (ultimo <= ahora && ahora - ultimo < CADA_MS)) return 0;
    if (await (options.trabajoEnMarcha ?? trabajoEnMarcha)(homeDirectory, ahora)) return 0;
    await guardarEstado(homeDirectory, { intento: new Date(ahora).toISOString() });
    (options.lanzarAparte ?? lanzarAparte)(homeDirectory);
    return 0;
  }

  const fecha = new Date(ahora).toISOString();
  try {
    const r = await actualizar({ homeDirectory, environment, runNpm: options.runNpm, renovar: options.renovar ?? renovarConLaNueva });
    const fallo = r.fallos.length ? r.fallos.join('; ') : null;
    await guardarEstado(homeDirectory, { intento: fecha, fallo, ...(r.nueva && { de: r.de, version: r.version, actualizado: fecha }) });
    await out(r.nueva ? `nexakit pasó de la ${r.de} a la ${r.version}. Se usa desde la próxima sesión de cada IA.\n` : `Ya tienes la última versión de nexakit (${r.version}).\n`);
    if (r.hecho.length) await out(`Renovado: ${r.hecho.join(', ')}.\n`);
    if (fallo) await err(`Quedó pendiente:\n${r.fallos.map((f) => `  - ${f}`).join('\n')}\n`);
    return fallo ? 1 : 0;
  } catch (error) {
    await guardarEstado(homeDirectory, { intento: fecha, fallo: mensaje(error) }).catch(() => {});
    await err(`No se pudo actualizar: ${mensaje(error)}\n`);
    return 1;
  }
}
