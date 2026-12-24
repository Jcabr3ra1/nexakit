// `nexakit subir`: sube una rama, abre su PR, espera las pruebas de GitHub y fusiona solo si pasan. La persona da el
// permiso una vez por proyecto (`--activar`) o para una sola subida (`--autorizado`). Nunca fuerza un push, nunca se
// salta una protección de GitHub y nunca fusiona sin al menos una prueba en verde.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveCliInvocation } from './cli-executable.js';
import { guardarPreferencias, leerPreferencias } from './preferencias-globales.js';
import { IS_WINDOWS } from './platform.js';

const BIEN = 0, FALLO = 1, USO = 2, AGOTADA = 3, SIN_PERMISO = 4;
const MINUTO = 60_000;
const ORDEN = `~/.nexakit/${IS_WINDOWS ? 'nexakit.cmd' : 'nexakit'} subir`;
// Lo que cuenta como prueba: un despliegue o un aviso de otra aplicación en verde no demuestra que el código funcione.
// `(?<!la)`: el «test» de «ubuntu-latest» no es una prueba.
const ES_PRUEBA = /(?<!la)test|prueba|spec|e2e|\bci\b/iu;
const RAMA = /^(?!-)[^\s~^:?*[\\\p{Cc}]{1,200}$/u;

export const AYUDA_SUBIR = `Uso: nexakit subir [--rama <rama>] [--titulo <texto>] [--cuerpo <archivo.md>] [--sin-fusionar] [--autorizado] [--tiempo <min>]
     nexakit subir --estado [--json]
     nexakit subir --activar|--desactivar

Sube la rama, abre su PR (o usa el que ya tenga), espera las pruebas de GitHub y lo fusiona solo si todas pasan.
Tarda lo que tarden las pruebas: lánzala en segundo plano.

--activar da permiso para siempre en este proyecto; solo lo decide la persona. Se guarda en ~/.nexakit, no en el repo.
--autorizado vale para esta subida: úsalo solo si la persona acaba de decir que sí.
Aunque esté activado, siguen pidiendo un sí: borrar archivos y cambiar los workflows de GitHub. Y nunca fusiona si una
prueba falla o si el proyecto no tiene pruebas en GitHub.
--project <ruta> elige el proyecto (por defecto, el de esta carpeta).
Códigos de salida: 0 bien, 1 no se pudo, 2 argumentos inválidos, 3 espera agotada, 4 falta el permiso de la persona.
`;

class Parada extends Error {
  constructor(mensaje, codigo = FALLO) {
    super(mensaje);
    this.codigo = codigo;
  }
}

const primeras = (texto, lineas = 6) => String(texto ?? '').trim().split('\n').slice(0, lineas).join('\n').slice(0, 1500);
const lista = (nombres, tope = 10) => [...nombres.slice(0, tope).map((n) => `  - ${n}`), ...(nombres.length > tope ? [`  … y ${nombres.length - tope} más`] : [])].join('\n');
const dormir = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// { status, stdout, stderr }: git y gh se buscan solo en el PATH, nunca en la carpeta del proyecto.
export function crearEjecutor(environment = process.env) {
  const rutas = new Map();
  return async (programa, args, cwd) => {
    if (!rutas.has(programa)) {
      const encontrado = await resolveCliInvocation({ name: programa, environment }).catch(() => null);
      if (!encontrado) throw new Parada(programa === 'gh' ? 'No encontré gh (GitHub CLI). Instálalo desde https://cli.github.com y entra con `gh auth login`.' : `No encontré ${programa}.`);
      rutas.set(programa, encontrado.executable);
    }
    return new Promise((resolve) => {
      execFile(rutas.get(programa), args, {
        cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 10 * MINUTO, windowsHide: true,
        env: { ...environment, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
      }, (error, stdout, stderr) => resolve({ status: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr: stderr || (error && typeof error.code !== 'number' ? error.message : '') }));
    });
  };
}

export function repoDeGitHub(url) {
  const m = /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/iu.exec(String(url ?? '').trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

// El proyecto es el repo principal (los worktrees comparten permiso) y el destino al que sube: si cualquiera de los dos
// cambia, el permiso ya no vale.
async function proyectoDe(correr, carpeta) {
  const git = (...args) => correr('git', args, carpeta);
  const comun = await git('rev-parse', '--path-format=absolute', '--git-common-dir');
  if (comun.status !== 0) throw new Parada('Esta carpeta no es un repositorio de Git.');
  const real = await fs.realpath(comun.stdout.trim());
  const urls = await git('remote', 'get-url', '--push', '--all', 'origin');
  const destinos = urls.status === 0 ? urls.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  const destino = destinos.length === 1 ? repoDeGitHub(destinos[0]) : null;
  if (!destino) throw new Parada('El proyecto necesita un único remoto `origin` en github.com.');
  return { repo: IS_WINDOWS ? real.toLowerCase() : real, destino: destino.toLowerCase(), slug: destino };
}

const mismo = (p) => (q) => q.repo === p.repo && q.destino === p.destino;
export const subidaActivada = (proyecto, homeDirectory) => (leerPreferencias({ homeDirectory }).subir ?? []).some(mismo(proyecto));

function leerArgumentos(argv) {
  const BANDERAS = { '--activar': 'activar', '--desactivar': 'desactivar', '--estado': 'estado', '--json': 'json', '--sin-fusionar': 'sinFusionar', '--autorizado': 'autorizado' };
  const VALORES = { '--rama': 'rama', '--titulo': 'titulo', '--cuerpo': 'cuerpo', '--tiempo': 'tiempo', '--project': 'proyecto' };
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const clave = BANDERAS[argv[i]] ?? VALORES[argv[i]];
    if (!clave || Object.hasOwn(o, clave)) return null;
    if (BANDERAS[argv[i]]) o[clave] = true;
    else if (argv[i + 1]?.trim()) o[clave] = argv[++i];
    else return null;
  }
  const modos = ['activar', 'desactivar', 'estado'].filter((m) => o[m]);
  const deSubir = ['rama', 'titulo', 'cuerpo', 'tiempo', 'sinFusionar', 'autorizado'].some((c) => Object.hasOwn(o, c));
  if (modos.length > 1 || (modos.length && deSubir) || (o.json && !o.estado)) return null;
  if (o.rama && !RAMA.test(o.rama)) return null;
  if (o.tiempo !== undefined) {
    o.tiempo = Number(o.tiempo);
    if (!Number.isInteger(o.tiempo) || o.tiempo < 1 || o.tiempo > 600) return null;
  }
  return o;
}

const json = (r, que) => {
  if (r.status !== 0) throw new Parada(`GitHub no respondió al ${que}: ${primeras(r.stderr) || 'sin detalle'}`);
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Parada(`GitHub dio una respuesta que no entiendo al ${que}.`);
  }
};

// Las comprobaciones del último commit del PR, ya sin repetidas. `gh` sale con error si alguna falla o sigue pendiente,
// pero imprime la lista igual; sin ninguna, no imprime nada.
async function pruebasDe(gh, pr) {
  const r = await gh('pr', 'checks', String(pr), '--json', 'bucket,name,workflow,link');
  if (!r.stdout.trim()) {
    if (/no checks? reported/iu.test(r.stderr)) return [];
    throw new Parada(`No pude leer las pruebas del PR: ${primeras(r.stderr) || 'sin detalle'}`);
  }
  return json({ ...r, status: 0 }, 'leer las pruebas');
}

const nombre = (c) => (c.workflow && c.workflow !== c.name ? `${c.workflow} / ${c.name}` : c.name);
const PORQUE = {
  BEHIND: 'la rama principal avanzó y GitHub exige ponerse al día: trae sus cambios a tu rama, vuelve a probar y repite la orden',
  BLOCKED: 'GitHub exige algo más antes de fusionar (por ejemplo, la revisión de una persona o una prueba que no se lanzó)',
  DRAFT: 'el PR está en borrador',
  UNSTABLE: 'GitHub no da por buenas todas las comprobaciones',
};

/** Espera a que las pruebas de `sha` terminen. Devuelve si el PR se puede fusionar; si no, lanza una Parada que dice por qué. */
async function esperarPruebas({ gh, pr, sha, tiempoMs, sondeoMs, graciaMs, ahora, esperar }) {
  const inicio = ahora();
  let enVerde = 0, errores = 0;
  for (;; await esperar(sondeoMs)) {
    if (ahora() - inicio > tiempoMs) throw new Parada(`Las pruebas no terminaron a tiempo. El PR sigue abierto; repite la orden para seguir esperando.`, AGOTADA);
    let vista, pruebas;
    try {
      vista = json(await gh('pr', 'view', String(pr), '--json', 'headRefOid,state,mergeable,mergeStateStatus'), 'mirar el PR');
      pruebas = await pruebasDe(gh, pr);
      errores = 0;
    } catch (error) {
      // Un corte de red no echa a perder una espera larga.
      if (++errores >= 5) throw error;
      continue;
    }
    if (vista.state === 'MERGED') return 'ya-fusionado';
    if (vista.state !== 'OPEN') throw new Parada('Alguien cerró el PR sin fusionarlo.');
    const reciente = ahora() - inicio <= graciaMs;
    if (vista.headRefOid !== sha) {
      if (reciente) continue;
      throw new Parada('El PR ya no apunta al commit que subí: alguien más subió cambios. Revísalos antes de seguir.');
    }
    if (vista.mergeable === 'CONFLICTING') throw new Parada('El PR tiene conflictos con la rama principal. Trae sus cambios a tu rama, resuélvelos, prueba y repite la orden.');
    const rotas = pruebas.filter((c) => c.bucket === 'fail' || c.bucket === 'cancel');
    if (rotas.length) throw new Parada(`No fusiono: hay pruebas que no pasan.\n${lista(rotas.map((c) => `${nombre(c)}${c.link ? ` (${c.link})` : ''}`))}\nCorrígelo en la rama, con commit, y repite la orden.`);
    if (pruebas.some((c) => c.bucket !== 'pass' && c.bucket !== 'skipping')) {
      enVerde = 0;
      continue;
    }
    if (!pruebas.some((c) => c.bucket === 'pass' && ES_PRUEBA.test(`${c.name} ${c.workflow}`))) {
      if (reciente) continue;
      throw new Parada(`No fusiono: este proyecto no tiene pruebas en GitHub${pruebas.length ? ` (solo encontré: ${pruebas.map(nombre).slice(0, 5).join(', ')})` : ''}. El PR queda abierto. Pregunta a la persona si lo fusiona así o si quiere que añadas pruebas automáticas.`, SIN_PERMISO);
    }
    // Dos miradas seguidas en verde: una prueba que arranca cuando termina otra no se queda fuera.
    enVerde++;
    if (enVerde >= 2 && ['CLEAN', 'HAS_HOOKS'].includes(vista.mergeStateStatus)) return 'listo';
    if (enVerde >= 8) throw new Parada(`Las pruebas pasan, pero no fusiono: ${PORQUE[vista.mergeStateStatus] ?? `GitHub dice ${vista.mergeStateStatus}`}. El PR queda abierto.`);
  }
}

async function subir(o, { correr, carpeta, homeDirectory, out, relojes }) {
  const proyecto = await proyectoDe(correr, carpeta);
  const git = (...args) => correr('git', args, carpeta);
  const gh = (...args) => correr('gh', [...args, '--repo', proyecto.slug], carpeta);
  const bien = async (r, que) => {
    const resultado = await r;
    if (resultado.status !== 0) throw new Parada(`No se pudo ${que}: ${primeras(resultado.stderr) || 'sin detalle'}`);
    return resultado.stdout;
  };
  if (!o.autorizado && !subidaActivada(proyecto, homeDirectory))
    throw new Parada(`Aún no tengo permiso para subir ${proyecto.slug}. Pregúntale a la persona si lo subes (push, PR y fusión con las pruebas en verde).
Si dice que sí a esta vez: repite la orden con --autorizado. Si lo quiere siempre en este proyecto: ${ORDEN} --activar`, SIN_PERMISO);

  const actual = (await git('symbolic-ref', '--quiet', '--short', 'HEAD')).stdout.trim();
  const rama = o.rama ?? actual;
  if (!rama) throw new Parada('No estás en ninguna rama. Crea una o indícala con --rama.');
  const sha = (await bien(git('rev-parse', '--verify', `refs/heads/${rama}^{commit}`), `encontrar la rama ${rama}`)).trim();

  const vistaRepo = json(await correr('gh', ['repo', 'view', proyecto.slug, '--json', 'defaultBranchRef,mergeCommitAllowed,squashMergeAllowed'], carpeta), 'mirar el repositorio');
  const base = vistaRepo.defaultBranchRef?.name;
  if (!base) throw new Parada('El repositorio de GitHub está vacío: no hay rama principal a la que fusionar.');
  if (rama === base) throw new Parada(`Estás en ${base}, la rama principal. Pasa el trabajo a una rama y sube esa.`);
  if (rama === actual) {
    const sucios = (await bien(git('status', '--porcelain', '--untracked-files=no'), 'mirar los cambios')).split('\n').filter(Boolean);
    if (sucios.length) throw new Parada(`Hay cambios sin commit que no se subirían:\n${lista(sucios.map((l) => l.slice(3)))}`);
    const nuevos = (await bien(git('ls-files', '--others', '--exclude-standard'), 'mirar los archivos nuevos')).split('\n').filter(Boolean);
    if (nuevos.length) await out(`Aviso: estos archivos nuevos no están en ningún commit y no se suben:\n${lista(nuevos)}\n`);
  }

  await bien(git('fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`), 'traer la rama principal');
  const desde = `refs/remotes/origin/${base}`;
  if (Number(await bien(git('rev-list', '--count', `${desde}..${sha}`), 'contar los commits')) === 0) throw new Parada(`La rama ${rama} no tiene nada que no esté ya en ${base}.`);
  if (!o.autorizado) {
    const entre = async (...extra) => (await bien(git('-c', 'core.quotepath=off', 'diff', '--name-only', '-M', ...extra, `${desde}...${sha}`), 'comparar con la rama principal')).split('\n').filter(Boolean);
    const borrados = await entre('--diff-filter=D');
    const workflows = (await entre()).filter((f) => f.startsWith('.github/workflows/'));
    const motivos = [
      ...(borrados.length ? [`Borra archivos:\n${lista(borrados)}`] : []),
      ...(workflows.length ? [`Cambia los workflows de GitHub, que deciden qué pruebas se pasan:\n${lista(workflows)}`] : []),
    ];
    if (motivos.length) throw new Parada(`No he subido nada: este cambio necesita el sí de la persona.\n${motivos.join('\n')}\nEnséñaselo y, si está de acuerdo, repite la orden con --autorizado.`, SIN_PERMISO);
  }

  const cuerpo = o.cuerpo === undefined ? null : path.resolve(carpeta, o.cuerpo);
  if (cuerpo && !(await fs.stat(cuerpo).catch(() => null))?.isFile()) throw new Parada(`No encuentro el archivo del cuerpo: ${cuerpo}`, USO);

  await bien(git('push', '--quiet', 'origin', `${sha}:refs/heads/${rama}`), `subir la rama ${rama}`);
  const abiertos = json(await gh('pr', 'list', '--head', rama, '--state', 'open', '--json', 'number,url,baseRefName,isCrossRepository'), 'buscar el PR').filter((p) => !p.isCrossRepository);
  let pr = abiertos.find((p) => p.baseRefName === base);
  if (!pr && abiertos.length) throw new Parada(`El PR abierto de esta rama va a ${abiertos[0].baseRefName}, no a ${base}: ${abiertos[0].url}`);
  if (!pr) {
    const asuntos = (await bien(git('log', '--reverse', '--no-merges', '--format=%s', `${desde}..${sha}`), 'leer los commits')).split('\n').filter(Boolean);
    const titulo = o.titulo ?? asuntos[0] ?? rama;
    const creado = await bien(gh('pr', 'create', '--base', base, '--head', rama, '--title', titulo, ...(cuerpo ? ['--body-file', cuerpo] : ['--body', asuntos.map((a) => `- ${a}`).join('\n')])), 'abrir el PR');
    const url = creado.trim().split('\n').at(-1);
    const numero = Number(/\/pull\/(\d+)$/u.exec(url)?.[1]);
    if (!numero) throw new Parada(`Abrí el PR, pero no entiendo la respuesta de GitHub: ${primeras(creado)}`);
    pr = { number: numero, url };
  }
  await out(`Rama ${rama} subida. PR: ${pr.url}\n`);
  if (o.sinFusionar) return;

  await out('Espero las pruebas de GitHub…\n');
  const estado = await esperarPruebas({ gh, pr: pr.number, sha, tiempoMs: (o.tiempo ?? 60) * MINUTO, ...relojes });
  if (estado === 'listo') {
    const modo = vistaRepo.mergeCommitAllowed ? '--merge' : vistaRepo.squashMergeAllowed ? '--squash' : '--rebase';
    const r = await gh('pr', 'merge', String(pr.number), modo, '--match-head-commit', sha);
    const final = json(await gh('pr', 'view', String(pr.number), '--json', 'state'), 'comprobar la fusión');
    if (final.state !== 'MERGED') throw new Parada(r.status === 0 ? `GitHub aceptó la fusión, pero la tiene en cola: ${pr.url}` : `No se pudo fusionar: ${primeras(r.stderr) || 'sin detalle'}`);
  }
  await git('fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`);
  await out(estado === 'listo' ? `Fusionado en ${base}, con las pruebas en verde.\n` : `El PR ya estaba fusionado en ${base}: lo fusionó otra persona o proceso.\n`);
}

export async function runSubirCommand(argv, { out, err }, options = {}) {
  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) {
    await out(AYUDA_SUBIR);
    return BIEN;
  }
  const o = leerArgumentos(argv);
  if (!o) {
    await err(AYUDA_SUBIR);
    return USO;
  }
  const homeDirectory = options.homeDirectory ?? os.homedir();
  const carpeta = path.resolve(o.proyecto ?? options.cwd ?? process.cwd());
  const correr = options.correr ?? crearEjecutor(options.environment);
  const relojes = {
    sondeoMs: options.sondeoMs ?? 15_000, graciaMs: options.graciaMs ?? 2 * MINUTO,
    ahora: options.ahora ?? Date.now, esperar: options.esperar ?? dormir,
  };
  try {
    if (!o.activar && !o.desactivar && !o.estado) {
      await subir(o, { correr, carpeta, homeDirectory, out, relojes });
      return BIEN;
    }
    const proyecto = await proyectoDe(correr, carpeta);
    if (!o.estado) {
      const otros = (leerPreferencias({ homeDirectory }).subir ?? []).filter((p) => p.repo !== proyecto.repo);
      guardarPreferencias({ subir: o.activar ? [...otros, { repo: proyecto.repo, destino: proyecto.destino }] : otros }, { homeDirectory });
    }
    const activo = subidaActivada(proyecto, homeDirectory);
    if (o.json) await out(`${JSON.stringify({ activo, destino: proyecto.slug })}\n`);
    else await out(activo
      ? `Subida automática activada en ${proyecto.slug}: al terminar un cambio se sube, se abre el PR y se fusiona solo si las pruebas pasan. Borrar archivos o cambiar los workflows sigue pidiendo tu sí.\n`
      : `Subida automática desactivada en ${proyecto.slug}: subir y fusionar necesita el sí de la persona cada vez.\n`);
    return BIEN;
  } catch (error) {
    await err(`${error instanceof Parada ? error.message : `No se pudo subir: ${error.message}`}\n`);
    return error instanceof Parada ? error.codigo : FALLO;
  }
}
