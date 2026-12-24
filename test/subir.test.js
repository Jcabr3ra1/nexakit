import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { leerPreferencias } from '../src/preferencias-globales.js';
import { crearEjecutor, repoDeGitHub, runSubirCommand } from '../src/subir.js';

const VERDE = [{ bucket: 'pass', name: 'test (ubuntu-latest)', workflow: 'CI', link: 'https://x/1' }];
const real = crearEjecutor();

// Un repo de verdad con su remoto de verdad; lo único simulado es GitHub: la dirección del remoto y `gh`.
async function montar(t, { pruebas = [VERDE], vista = {}, abiertos = [], url = 'https://github.com/ana/citas.git', alFusionar } = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'subir-')));
  t.after(() => fs.rm(base, { recursive: true, force: true, maxRetries: 5 }));
  const repo = path.join(base, 'repo'), remoto = path.join(base, 'remoto.git'), home = path.join(base, 'home');
  await fs.mkdir(home);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Ana', '-c', 'user.email=ana@ejemplo.test', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remoto]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const escribir = async (archivo, texto) => {
    await fs.mkdir(path.dirname(path.join(repo, archivo)), { recursive: true });
    await fs.writeFile(path.join(repo, archivo), texto);
  };
  await escribir('a.txt', 'uno\n');
  await escribir('viejo.txt', 'algo que ya existía\n');
  git('add', '-A');
  git('commit', '-qm', 'feat: inicio');
  git('remote', 'add', 'origin', remoto);
  git('push', '-q', 'origin', 'main');
  git('switch', '-qc', 'feat/x');
  await escribir('a.txt', 'dos\n');
  git('commit', '-qam', 'feat: cambia a');

  const estado = { gh: [], fusionado: false, mirada: 0, url };
  const enRemoto = (rama) => execFileSync('git', ['--git-dir', remoto, 'rev-parse', '--verify', '-q', `refs/heads/${rama}`], { encoding: 'utf8' }).trim();
  const ok = (dato) => ({ status: 0, stdout: typeof dato === 'string' ? dato : JSON.stringify(dato), stderr: '' });
  const correr = async (programa, args, cwd) => {
    if (programa === 'git') return args[0] === 'remote' ? ok(`${args.includes('--push') ? estado.url : (estado.lectura ?? estado.url)}\n`) : real(programa, args, cwd);
    estado.gh.push(args.join(' '));
    const orden = args.slice(0, 2).join(' ');
    if (orden === 'repo view') return ok({ defaultBranchRef: { name: 'main' }, mergeCommitAllowed: true, squashMergeAllowed: true });
    if (orden === 'pr list') return ok(abiertos);
    if (orden === 'pr create') return ok('https://github.com/ana/citas/pull/7\n');
    if (orden === 'pr checks') {
      const lista = pruebas[Math.min(estado.mirada++, pruebas.length - 1)];
      if (lista === 'corte') return { status: 1, stdout: '', stderr: 'error connecting to api.github.com' };
      return lista.length ? { status: lista.every((c) => c.bucket === 'pass') ? 0 : 8, stdout: JSON.stringify(lista), stderr: '' } : { status: 1, stdout: '', stderr: "no checks reported on the 'feat/x' branch" };
    }
    if (orden === 'pr view') return ok({ headRefOid: enRemoto('feat/x'), state: estado.fusionado ? 'MERGED' : 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', ...vista });
    if (orden === 'pr merge') {
      if (alFusionar) return alFusionar;
      estado.fusionado = true;
      return ok('');
    }
    throw new Error(`gh inesperado: ${args.join(' ')}`);
  };
  let reloj = 0;
  const lanzar = async (...argv) => {
    let salida = '', error = '';
    const codigo = await runSubirCommand(argv, { out: (m) => { salida += m; }, err: (m) => { error += m; } }, {
      homeDirectory: home, cwd: repo, correr, ahora: () => reloj, esperar: async (ms) => { reloj += ms; },
    });
    return { codigo, salida, error };
  };
  const subida = () => { try { return enRemoto('feat/x'); } catch { return null; } };
  return { repo, home, git, escribir, estado, lanzar, subida, fusiones: () => estado.gh.filter((o) => o.startsWith('pr merge')) };
}

test('sin permiso no sube nada y dice cómo pedirlo', async (t) => {
  const m = await montar(t);
  const r = await m.lanzar();
  assert.equal(r.codigo, 4);
  assert.match(r.error, /Pregúntale a la persona/u);
  assert.match(r.error, /--autorizado/u);
  assert.match(r.error, /--activar/u);
  assert.equal(m.subida(), null);
  assert.ok(m.estado.gh.every((o) => /^(?:repo view|pr list)/u.test(o)), 'solo mira');
});

test('activado una vez, sube, abre el PR y fusiona con las pruebas en verde', async (t) => {
  const m = await montar(t, { pruebas: [[], [{ ...VERDE[0], bucket: 'pending' }], VERDE] });
  assert.equal((await m.lanzar('--activar')).codigo, 0);
  const r = await m.lanzar('--titulo', 'feat: citas');
  assert.equal(r.codigo, 0, r.error);
  assert.equal(m.subida(), m.git('rev-parse', 'HEAD'));
  assert.ok(m.estado.gh.some((o) => o.startsWith('pr create --base main --head feat/x --title feat: citas') && o.endsWith('--repo github.com/ana/citas')));
  assert.deepEqual(m.fusiones(), [`pr merge 7 --merge --match-head-commit ${m.git('rev-parse', 'HEAD')} --repo github.com/ana/citas`]);
  assert.match(r.salida, /Fusionado en main/u);
  assert.equal(m.git('branch', '--show-current'), 'feat/x', 'no cambia la rama de la persona');
});

test('el permiso se guarda fuera del repo, vale en sus worktrees y solo para ese destino', async (t) => {
  const m = await montar(t);
  await m.lanzar('--activar');
  assert.equal(leerPreferencias({ homeDirectory: m.home }).subir.length, 1);
  assert.equal(m.git('status', '--porcelain'), '');
  const otro = path.join(path.dirname(m.repo), 'otro');
  m.git('worktree', 'add', '-q', otro, 'main');
  assert.equal(JSON.parse((await m.lanzar('--estado', '--json', '--project', otro)).salida).activo, true);
  m.estado.url = 'https://github.com/otra/cuenta.git';
  assert.equal(JSON.parse((await m.lanzar('--estado', '--json')).salida).activo, false);
  assert.equal((await m.lanzar()).codigo, 4);
  m.estado.url = 'git@github.com:Ana/Citas.git';
  assert.equal(JSON.parse((await m.lanzar('--estado', '--json')).salida).activo, true);
  await m.lanzar('--desactivar');
  assert.equal(leerPreferencias({ homeDirectory: m.home }).subir, undefined);
  assert.equal((await m.lanzar()).codigo, 4);
});

test('activar un proyecto conserva los demás permisos y las otras preferencias', async (t) => {
  const m = await montar(t);
  await fs.mkdir(path.join(m.home, '.nexakit'));
  await fs.writeFile(path.join(m.home, '.nexakit', 'preferencias.json'), JSON.stringify({ ahorro: true, actualizar: true, subir: [{ repo: '/otro', destino: 'ana/otro' }, { repo: 3 }] }));
  await m.lanzar('--activar');
  const p = leerPreferencias({ homeDirectory: m.home });
  assert.equal(p.ahorro, true);
  assert.equal(p.actualizar, true);
  assert.deepEqual(p.subir.map((x) => x.destino), ['ana/otro', 'ana/citas']);
});

test('no fusiona si una prueba falla, y dice cuál', async (t) => {
  const m = await montar(t, { pruebas: [[...VERDE, { bucket: 'fail', name: 'test (windows-latest)', workflow: 'CI', link: 'https://x/2' }]] });
  const r = await m.lanzar('--autorizado');
  assert.equal(r.codigo, 1);
  assert.match(r.error, /CI \/ test \(windows-latest\) \(https:\/\/x\/2\)/u);
  assert.deepEqual(m.fusiones(), []);
});

test('sin pruebas en GitHub no fusiona, ni aunque pase algo que no es una prueba', async (t) => {
  for (const pruebas of [[[]], [[{ bucket: 'pass', name: 'Vercel', workflow: '', link: '' }]], [[{ bucket: 'pass', name: 'publicar (ubuntu-latest)', workflow: 'Release', link: '' }]], [[{ ...VERDE[0], bucket: 'skipping' }]], [[{ ...VERDE[0], bucket: 'skipping' }, { bucket: 'pass', name: 'build', workflow: 'CI', link: '' }]],
    ...['Deploy to test', 'Vercel – mi-test-app', 'attest-build', 'inspect', 'latest'].map((name) => [[{ bucket: 'pass', name, workflow: '', link: '' }]]), [[{ bucket: 'pass', name: 'deploy-preview', workflow: 'CI/CD', link: '' }]], [[{ bucket: 'pass', name: 'lint', workflow: 'CI', link: '' }]]]) {
    const m = await montar(t, { pruebas });
    await m.lanzar('--activar');
    const r = await m.lanzar();
    assert.equal(r.codigo, 1, JSON.stringify(pruebas));
    assert.match(r.error, /no pasó ninguna prueba/u);
    assert.deepEqual(m.fusiones(), []);
  }
});

test('espera un rato antes de fusionar: una prueba de otro servicio puede tardar en aparecer', async (t) => {
  const m = await montar(t, { pruebas: [VERDE, VERDE, VERDE, [...VERDE, { bucket: 'fail', name: 'e2e', workflow: '', link: '' }]] });
  assert.equal((await m.lanzar('--autorizado')).codigo, 1);
  assert.deepEqual(m.fusiones(), []);
});

test('una prueba que arranca cuando termina otra también cuenta', async (t) => {
  const m = await montar(t, { pruebas: [VERDE, [...VERDE, { bucket: 'pending', name: 'e2e', workflow: 'Lento', link: '' }], [...VERDE, { bucket: 'fail', name: 'e2e', workflow: 'Lento', link: '' }]] });
  const r = await m.lanzar('--autorizado');
  assert.equal(r.codigo, 1);
  assert.match(r.error, /Lento \/ e2e/u);
  assert.deepEqual(m.fusiones(), []);
});

test('borrar archivos y cambiar los workflows piden el sí aunque esté activado', async (t) => {
  const m = await montar(t);
  await m.lanzar('--activar');
  m.git('rm', '-q', 'viejo.txt');
  await m.escribir('.github/workflows/ci.yml', 'name: CI\n');
  m.git('add', '-A');
  m.git('commit', '-qm', 'chore: quita viejo');
  const r = await m.lanzar();
  assert.equal(r.codigo, 4);
  assert.match(r.error, /viejo\.txt/u);
  assert.match(r.error, /\.github\/workflows\/ci\.yml/u);
  assert.equal(m.subida(), null, 'se para antes de subir');
  const huella = /--visto ([0-9a-f]{10})/u.exec(r.error)[1];
  assert.equal((await m.lanzar('--autorizado')).codigo, 4, 'el sí a subir no es el sí a borrar');
  assert.equal((await m.lanzar('--visto', '0123456789')).codigo, 4);
  // Un arreglo posterior no obliga a preguntar otra vez lo mismo; borrar algo más, sí.
  await m.escribir('a.txt', 'arreglo\n');
  m.git('commit', '-qam', 'fix: arreglo');
  assert.equal((await m.lanzar('--visto', huella, '--sin-fusionar')).codigo, 0);
  m.git('rm', '-q', 'a.txt');
  m.git('commit', '-qm', 'chore: quita a');
  assert.equal((await m.lanzar('--visto', huella)).codigo, 4);
});

test('sin permiso, la primera pregunta ya enseña los borrados', async (t) => {
  const m = await montar(t);
  m.git('rm', '-q', 'viejo.txt');
  m.git('commit', '-qm', 'chore: quita viejo');
  const r = await m.lanzar();
  assert.equal(r.codigo, 4);
  assert.match(r.error, /Pregúntale a la persona[\s\S]*viejo\.txt[\s\S]*--autorizado --visto [0-9a-f]{10}/u);
});

test('sacar un workflow de su carpeta o darle un nombre raro también pide el sí', async (t) => {
  const m = await montar(t);
  await m.lanzar('--activar');
  m.git('switch', '-q', 'main');
  await m.escribir('.github/workflows/tests.yml', 'name: Pruebas\non: push\njobs: {}\n');
  m.git('add', '-A');
  m.git('commit', '-qm', 'ci: pruebas');
  m.git('push', '-q', 'origin', 'main');
  m.git('switch', '-qc', 'feat/x2');
  m.git('mv', '.github/workflows/tests.yml', '.github/tests.yml.off');
  m.git('commit', '-qm', 'refactor: mueve');
  const r = await m.lanzar();
  assert.equal(r.codigo, 4);
  assert.match(r.error, /\.github\/workflows\/tests\.yml/u);
  m.git('switch', '-qc', 'feat/x3', 'main');
  await m.escribir('.github/workflows/ñandú.yml', 'x\n');
  m.git('add', '-A');
  m.git('commit', '-qm', 'ci: otra');
  assert.match((await m.lanzar()).error, /ñandú\.yml/u);
});

test('una rama compartida pide el sí aunque esté activado', async (t) => {
  const m = await montar(t);
  await m.lanzar('--activar');
  m.git('switch', '-qc', 'production');
  assert.match((await m.lanzar()).error, /rama production/u);
  // Con otro nombre, pero ya en GitHub, sin PR y con trabajo que no está en la principal.
  m.git('push', '-q', 'origin', 'production:equipo');
  m.git('switch', '-qc', 'equipo');
  await m.escribir('a.txt', 'más\n');
  m.git('commit', '-qam', 'feat: más');
  const r = await m.lanzar();
  assert.equal(r.codigo, 4);
  assert.match(r.error, /ya existe en GitHub sin un PR/u);
});

test('no sube etiquetas aunque Git esté configurado para eso', async (t) => {
  const m = await montar(t);
  m.git('config', 'push.followTags', 'true');
  m.git('tag', '-a', 'v9.9.9', '-m', 'x');
  assert.equal((await m.lanzar('--autorizado', '--sin-fusionar')).codigo, 0);
  assert.equal(execFileSync('git', ['--git-dir', path.join(path.dirname(m.repo), 'remoto.git'), 'tag'], { encoding: 'utf8' }), '');
});

test('mover un archivo no es borrarlo', async (t) => {
  const m = await montar(t);
  await m.lanzar('--activar');
  m.git('mv', 'viejo.txt', 'nuevo.txt');
  m.git('commit', '-qm', 'refactor: renombra');
  assert.equal((await m.lanzar()).codigo, 0);
});

test('se niega en la rama principal, con cambios sin commit o sin nada nuevo', async (t) => {
  const m = await montar(t);
  await m.escribir('a.txt', 'tres\n');
  const sucio = await m.lanzar('--autorizado');
  assert.equal(sucio.codigo, 1);
  assert.match(sucio.error, /a\.txt/u);
  m.git('checkout', '-q', '--', 'a.txt');
  m.git('switch', '-q', 'main');
  assert.match((await m.lanzar('--autorizado')).error, /rama principal/u);
  m.git('branch', 'vacia');
  assert.match((await m.lanzar('--autorizado', '--rama', 'vacia')).error, /no tiene nada/u);
  assert.equal(m.subida(), null);
});

test('--rama sube otra rama sin tocar en la que está la persona ni sus cambios', async (t) => {
  const m = await montar(t);
  m.git('switch', '-q', 'main');
  await m.escribir('a.txt', 'a medias\n');
  const r = await m.lanzar('--autorizado', '--rama', 'feat/x');
  assert.equal(r.codigo, 0, r.error);
  assert.equal(m.git('branch', '--show-current'), 'main');
  assert.equal(await fs.readFile(path.join(m.repo, 'a.txt'), 'utf8'), 'a medias\n');
});

test('avisa de los archivos nuevos que se quedarían fuera', async (t) => {
  const m = await montar(t);
  await m.escribir('olvidado.js', 'x\n');
  const r = await m.lanzar('--autorizado', '--sin-fusionar');
  assert.equal(r.codigo, 0);
  assert.match(r.salida, /olvidado\.js/u);
  assert.deepEqual(m.fusiones(), []);
});

test('reutiliza el PR abierto y rechaza el que va a otra rama', async (t) => {
  const pr = { number: 9, url: 'https://github.com/ana/citas/pull/9', baseRefName: 'main', isCrossRepository: false };
  const m = await montar(t, { abiertos: [pr] });
  assert.equal((await m.lanzar('--autorizado')).codigo, 0);
  assert.ok(!m.estado.gh.some((o) => o.startsWith('pr create')));
  assert.match(m.fusiones()[0], /^pr merge 9 /u);
  const n = await montar(t, { abiertos: [{ ...pr, baseRefName: 'otra' }] });
  assert.match((await n.lanzar('--autorizado')).error, /va a otra, no a main/u);
});

test('para con conflictos, si alguien más subió algo o si GitHub exige una revisión', async (t) => {
  const conflicto = await montar(t, { vista: { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }, pruebas: [[]] });
  assert.match((await conflicto.lanzar('--autorizado')).error, /conflictos/u);
  const ajeno = await montar(t, { vista: { headRefOid: 'f'.repeat(40) } });
  assert.match((await ajeno.lanzar('--autorizado')).error, /alguien más subió/u);
  const revision = await montar(t, { vista: { mergeStateStatus: 'BLOCKED' } });
  assert.match((await revision.lanzar('--autorizado')).error, /revisión de una persona/u);
  for (const m of [conflicto, ajeno, revision]) assert.deepEqual(m.fusiones(), []);
});

test('nunca pisa lo que haya en la rama remota', async (t) => {
  const m = await montar(t, { abiertos: [{ number: 9, url: 'https://x/9', baseRefName: 'main', isCrossRepository: false }] });
  m.git('push', '-q', 'origin', 'feat/x');
  const antes = m.subida();
  m.git('commit', '-q', '--amend', '-m', 'feat: reescrito');
  const r = await m.lanzar('--autorizado');
  assert.equal(r.codigo, 1);
  assert.match(r.error, /No se pudo subir la rama/u);
  assert.equal(m.subida(), antes);
});

test('aguanta un corte de red corto y se rinde con el tiempo agotado', async (t) => {
  const m = await montar(t, { pruebas: ['corte', 'corte', VERDE] });
  assert.equal((await m.lanzar('--autorizado')).codigo, 0);
  const lenta = await montar(t, { pruebas: [[{ ...VERDE[0], bucket: 'pending' }]] });
  const r = await lenta.lanzar('--autorizado', '--tiempo', '1');
  assert.equal(r.codigo, 3);
  assert.deepEqual(lenta.fusiones(), []);
});

test('si GitHub rechaza la fusión, no dice que se fusionó', async (t) => {
  const m = await montar(t, { alFusionar: { status: 1, stdout: '', stderr: 'Head branch was modified' } });
  const r = await m.lanzar('--autorizado');
  assert.equal(r.codigo, 1);
  assert.match(r.error, /Head branch was modified/u);
  assert.doesNotMatch(r.salida, /Fusionado/u);
});

test('argumentos inválidos y remotos que no son de GitHub', async (t) => {
  const m = await montar(t);
  for (const argv of [['--activar', '--desactivar'], ['--activar', '--autorizado'], ['--rama'], ['--rama', '--force'], ['--rama', 'a:b'], ['--tiempo', '0'], ['--json'], ['--otra'], ['algo']])
    assert.equal((await m.lanzar(...argv)).codigo, 2, argv.join(' '));
  assert.equal((await m.lanzar('--help')).codigo, 0);
  m.estado.url = 'https://gitlab.com/ana/citas.git';
  assert.match((await m.lanzar('--activar')).error, /github\.com/u);
  m.estado.url = 'https://github.com/ana/citas.git\nhttps://github.com/otra/copia.git';
  assert.match((await m.lanzar('--activar')).error, /único remoto/u);
  m.estado.url = 'https://github.com/ana/citas.git';
  m.estado.lectura = 'https://github.com/otra/citas.git';
  assert.match((await m.lanzar('--activar')).error, /el mismo para leer y para subir/u);
  assert.equal(repoDeGitHub('https://token@github.com/a/b.c.git'), 'a/b.c');
  assert.equal(repoDeGitHub('ssh://git@github.com/a/b'), 'a/b');
  for (const mala of ['https://github.com.malo.com/a/b', 'https://malo.com/github.com/a/b', '', undefined]) assert.equal(repoDeGitHub(mala), null);
});
