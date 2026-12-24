// `nexakit subir`: sube una rama, abre su PR, espera las pruebas de GitHub y fusiona solo si pasan. La persona da el
// permiso una vez por proyecto (`--activar`) o para una sola subida (`--autorizado`). Nunca fuerza un push, nunca se
// salta una protección de GitHub y nunca fusiona sin al menos una prueba en verde.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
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
const PRUEBA = /(?<!\p{L})(?:(?:py|vi|unit)?tests?|testing|jest|pruebas?|specs?|e2e)(?!\p{L})/iu;
const CI = /(?<!\p{L})ci(?!\p{L})/iu;
const OTRA_COSA = /deploy|desplieg|preview|vercel|netlify|publi[cs]|release|lint|format/iu;
// Con pruebas que se llaman así, tiene que haber pasado alguna de ellas; si no las hay, vale lo que pase en un workflow
// de CI, porque muchos proyectos prueban dentro de «build».
function algunaPruebaPaso(checks) {
  const utiles = checks.filter((c) => !OTRA_COSA.test(c.name));
  const claras = utiles.filter((c) => PRUEBA.test(`${c.name} ${c.workflow}`));
  return (claras.length ? claras : utiles.filter((c) => CI.test(`${c.name} ${c.workflow}`))).some((c) => c.bucket === 'pass');
}
// Ramas que suelen ser de todos o disparar un despliegue.
const COMPARTIDA = /^(?:main|master|trunk|develop|development|dev|staging|stage|production|prod|gh-pages|release(?:[/-].*)?)$/iu;
const RAMA = /^(?!-)[^\s~^:?*[\\\p{Cc}]{1,200}$/u;

export const AYUDA_SUBIR = `Uso: nexakit subir [--rama <rama>] [--titulo <texto>] [--cuerpo <archivo.md>] [--sin-fusionar] [--autorizado] [--visto <huella>] [--tiempo <min>]
     nexakit subir --estado [--json]
     nexakit subir --activar|--desactivar

Sube la rama, abre su PR (o usa el que ya tenga), espera las pruebas de GitHub y lo fusiona solo si todas pasan.
Tarda lo que tarden las pruebas: lánzala en segundo plano.

--activar da permiso para siempre en este proyecto; solo lo decide la persona. Se guarda en ~/.nexakit, no en el repo.
--autorizado vale para esta subida: úsalo solo si la persona acaba de decir que sí.
Aunque haya permiso, siguen pidiendo un sí: borrar archivos, cambiar los workflows de GitHub y subir a una rama
compartida. La orden enseña la lista y una huella; --visto <huella> dice que la persona vio esa lista y está de acuerdo.
Nunca fusiona si una prueba falla o si el proyecto no tiene pruebas en GitHub.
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
  const direcciones = async (...extra) => {
    const r = await git('remote', 'get-url', ...extra, '--all', 'origin');
    return r.status === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
  };
  // De donde lee y a donde sube tienen que ser el mismo repo: se compara con uno y se escribe en el otro.
  const [subir, leer] = [await direcciones('--push'), await direcciones()];
  const destino = subir.length === 1 && leer.length === 1 ? repoDeGitHub(subir[0]) : null;
  if (!destino || repoDeGitHub(leer[0])?.toLowerCase() !== destino.toLowerCase()) throw new Parada('El proyecto necesita un único remoto `origin` en github.com, el mismo para leer y para subir.');
  return { repo: IS_WINDOWS ? real.toLowerCase() : real, destino: destino.toLowerCase(), slug: destino };
}

const mismo = (p) => (q) => q.repo === p.repo && q.destino === p.destino;
export const subidaActivada = (proyecto, homeDirectory) => (leerPreferencias({ homeDirectory }).subir ?? []).some(mismo(proyecto));

function leerArgumentos(argv) {
  const BANDERAS = { '--activar': 'activar', '--desactivar': 'desactivar', '--estado': 'estado', '--json': 'json', '--sin-fusionar': 'sinFusionar', '--autorizado': 'autorizado' };
  const VALORES = { '--rama': 'rama', '--titulo': 'titulo', '--cuerpo': 'cuerpo', '--tiempo': 'tiempo', '--visto': 'visto', '--project': 'proyecto' };
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const clave = BANDERAS[argv[i]] ?? VALORES[argv[i]];
    if (!clave || Object.hasOwn(o, clave)) return null;
    if (BANDERAS[argv[i]]) o[clave] = true;
    else if (argv[i + 1]?.trim()) o[clave] = argv[++i];
    else return null;
  }
  const modos = ['activar', 'desactivar', 'estado'].filter((m) => o[m]);
  const deSubir = ['rama', 'titulo', 'cuerpo', 'tiempo', 'sinFusionar', 'autorizado', 'visto'].some((c) => Object.hasOwn(o, c));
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

/** Borrados, workflows y ramas compartidas: [{ texto, huella }]. */
async function loDelicado({ git, bien, rama, base, sha, desde, conPR }) {
  const cambios = async (...extra) => (await bien(git('diff', '--name-only', '-z', ...extra, `${desde}...${sha}`), 'comparar con la rama principal')).split('\0').filter(Boolean);
  const motivos = [];
  const borrados = await cambios('-M', '--diff-filter=D');
  if (borrados.length) motivos.push({ texto: `Borra archivos:\n${lista(borrados, 50)}`, huella: `borra\0${borrados.join('\0')}` });
  // Sin detectar cambios de nombre: sacar un workflow de su carpeta también lo desactiva.
  const workflows = (await cambios('--no-renames')).filter((f) => f.toLowerCase().startsWith('.github/workflows/'));
  if (workflows.length) {
    const contenido = await bien(git('ls-tree', '-r', '-z', sha, '--', '.github/workflows'), 'leer los workflows');
    motivos.push({ texto: `Cambia los workflows de GitHub, que deciden qué pruebas se pasan:\n${lista(workflows, 50)}`, huella: `workflows\0${contenido}` });
  }
  const remota = (await bien(git('ls-remote', 'origin', `refs/heads/${rama}`), 'mirar la rama en GitHub')).split(/\s/u)[0];
  let ajena = COMPARTIDA.test(rama);
  if (remota && !conPR && !ajena) {
    // Lo que hay allí y no está ni en la principal ni en lo que subo como parte de un PR puede ser de otra persona.
    ajena = (await git('merge-base', '--is-ancestor', remota, desde)).status !== 0;
  }
  if (ajena) motivos.push({ texto: `Sube directo a la rama ${rama}, que ${remota ? 'ya existe en GitHub sin un PR abierto' : 'suele ser compartida'}: cambia antes de que pasen las pruebas (el PR a ${base} viene después).`, huella: `rama\0${rama}` });
  return motivos;
}

const nombre = (c) => (c.workflow && c.workflow !== c.name ? `${c.workflow} / ${c.name}` : c.name);
const PORQUE = {
  BEHIND: 'la rama principal avanzó y GitHub exige ponerse al día: trae sus cambios a tu rama, vuelve a probar y repite la orden',
  BLOCKED: 'GitHub exige algo más antes de fusionar (por ejemplo, la revisión de una persona o una prueba que no se lanzó)',
  DRAFT: 'el PR está en borrador',
  UNSTABLE: 'GitHub no da por buenas todas las comprobaciones',
};

/** Espera a que las pruebas de `sha` terminen. Devuelve si el PR se puede fusionar; si no, lanza una Parada que dice por qué. */
async function esperarPruebas({ gh, pr, url, sha, tiempoMs, sondeoMs, graciaMs, ahora, esperar }) {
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
    // Hasta que pasa la gracia no se decide nada: puede faltar por aparecer una prueba lenta o de otro servicio.
    if (reciente) continue;
    if (!algunaPruebaPaso(pruebas)) {
      throw new Parada(`No fusiono: en GitHub no pasó ninguna prueba de este proyecto${pruebas.length ? ` (solo encontré: ${pruebas.map(nombre).slice(0, 5).join(', ')})` : ''}. El PR queda abierto: ${url}\nPropón a la persona añadir pruebas automáticas. Si lo quiere sin ellas, lo fusiona ella misma en GitHub; repetir esta orden no cambia nada.`);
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
  const enGitHub = `github.com/${proyecto.slug}`;
  const gh = (...args) => correr('gh', [...args, '--repo', enGitHub], carpeta);
  const bien = async (r, que) => {
    const resultado = await r;
    if (resultado.status !== 0) throw new Parada(`No se pudo ${que}: ${primeras(resultado.stderr) || 'sin detalle'}`);
    return resultado.stdout;
  };
  const actual = (await git('symbolic-ref', '--quiet', '--short', 'HEAD')).stdout.trim();
  const rama = o.rama ?? actual;
  if (!rama) throw new Parada('No estás en ninguna rama. Crea una o indícala con --rama.');
  const sha = (await bien(git('rev-parse', '--verify', `refs/heads/${rama}^{commit}`), `encontrar la rama ${rama}`)).trim();

  const vistaRepo = json(await correr('gh', ['repo', 'view', enGitHub, '--json', 'defaultBranchRef,mergeCommitAllowed,squashMergeAllowed'], carpeta), 'mirar el repositorio');
  const base = vistaRepo.defaultBranchRef?.name;
  if (!base) throw new Parada('El repositorio de GitHub está vacío: no hay rama principal a la que fusionar.');
  if (rama === base) throw new Parada(`Estás en ${base}, la rama principal. Pasa el trabajo a una rama y sube esa.`);
  if (rama === actual) {
    const sucios = (await bien(git('status', '--porcelain', '--untracked-files=no'), 'mirar los cambios')).split('\n').filter(Boolean);
    if (sucios.length) throw new Parada(`Hay cambios sin commit que no se subirían:\n${lista(sucios.map((l) => l.slice(3)))}`);
    const nuevos = (await bien(git('ls-files', '--others', '--exclude-standard'), 'mirar los archivos nuevos')).split('\n').filter(Boolean);
    if (nuevos.length) await out(`Aviso: estos archivos nuevos no están en ningún commit y no se suben:\n${lista(nuevos)}\n`);
  }

  if (rama !== actual) {
    const copias = (await git('worktree', 'list', '--porcelain')).stdout.split('\n\n');
    const copia = /^worktree (.+)$/mu.exec(copias.find((c) => c.split('\n').includes(`branch refs/heads/${rama}`)) ?? '')?.[1];
    if (copia && (await correr('git', ['status', '--porcelain'], copia)).stdout.trim()) await out(`Aviso: hay cambios sin commit de esa rama en ${copia} y no se suben.\n`);
  }

  await bien(git('fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`), 'traer la rama principal');
  const desde = `refs/remotes/origin/${base}`;
  if (Number(await bien(git('rev-list', '--count', `${desde}..${sha}`), 'contar los commits')) === 0) throw new Parada(`La rama ${rama} no tiene nada que no esté ya en ${base}.`);
  const abiertos = json(await gh('pr', 'list', '--head', rama, '--state', 'open', '--json', 'number,url,baseRefName,isCrossRepository'), 'buscar el PR').filter((p) => !p.isCrossRepository);
  let pr = abiertos.find((p) => p.baseRefName === base);
  if (!pr && abiertos.length) throw new Parada(`El PR abierto de esta rama va a ${abiertos[0].baseRefName}, no a ${base}: ${abiertos[0].url}`);

  // Lo que la persona tiene que ver aunque ya haya dado permiso para subir. Se enseña siempre antes de pedirle el sí, y
  // su sí vale para esto exactamente: si la lista cambia, la huella también.
  const motivos = await loDelicado({ git, bien, rama, base, sha, desde, conPR: Boolean(pr) });
  const huella = motivos.length ? createHash('sha256').update(motivos.map((m) => m.huella).join('\n')).digest('hex').slice(0, 10) : null;
  const permiso = o.autorizado || subidaActivada(proyecto, homeDirectory);
  if (!permiso || (huella && o.visto !== huella)) {
    const repetir = [...(permiso && !o.autorizado ? [] : ['--autorizado']), ...(huella ? [`--visto ${huella}`] : [])].join(' ');
    throw new Parada([
      permiso ? 'No he subido nada: este cambio necesita el sí de la persona.' : `No he subido nada: aún no tengo permiso para subir ${proyecto.slug}. Pregúntale a la persona si lo subes (push, PR y fusión con las pruebas en verde).`,
      ...(motivos.length ? ['Enséñale también esto:', ...motivos.map((m) => m.texto)] : []),
      `Si dice que sí, repite la orden añadiendo: ${repetir}`,
      ...(permiso ? [] : [`Si lo quiere siempre en este proyecto: ${ORDEN} --activar`]),
    ].join('\n'), SIN_PERMISO);
  }

  const cuerpo = o.cuerpo === undefined ? null : path.resolve(carpeta, o.cuerpo);
  if (cuerpo && !(await fs.stat(cuerpo).catch(() => null))?.isFile()) throw new Parada(`No encuentro el archivo del cuerpo: ${cuerpo}`, USO);

  await bien(git('push', '--quiet', '--no-follow-tags', '--recurse-submodules=no', 'origin', `${sha}:refs/heads/${rama}`), `subir la rama ${rama}`);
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
  const estado = await esperarPruebas({ gh, pr: pr.number, url: pr.url, sha, tiempoMs: (o.tiempo ?? 60) * MINUTO, ...relojes });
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
      ? `Subida automática activada en ${proyecto.slug}: al terminar un cambio se sube, se abre el PR y se fusiona solo si las pruebas pasan. Borrar archivos, cambiar los workflows o subir a una rama compartida sigue pidiendo tu sí.\n`
      : `Subida automática desactivada en ${proyecto.slug}: subir y fusionar necesita el sí de la persona cada vez.\n`);
    return BIEN;
  } catch (error) {
    await err(`${error instanceof Parada ? error.message : `No se pudo subir: ${error.message}`}\n`);
    return error instanceof Parada ? error.codigo : FALLO;
  }
}
