import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { carpetasDeSkills, guionPowerShell, soloLee } from '../dist/fabrica/conectores/lecturas-powershell.js';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'nexakit-lecturas-')));
after(() => rmSync(base, { recursive: true, force: true }));
const raiz = join(base, 'repo');
const skills = join(base, 'casa', '.agents', 'skills');
for (const d of [join(raiz, 'src'), join(raiz, '.git'), join(skills, 'quality-gate'), join(base, 'otro')]) mkdirSync(d, { recursive: true });
for (const f of [join(raiz, 'CLAUDE.md'), join(raiz, 'src', 'a.ts'), join(raiz, 'src', '[id].tsx'), join(raiz, '.env'), join(raiz, '.git', 'config'),
  join(skills, 'quality-gate', 'SKILL.md'), join(base, 'otro', 'secreto.txt')]) writeFileSync(f, 'x');
const barra = (r) => r.replaceAll('\\', '/');
const lee = (guion, cwd = null) => soloLee(guion, { raiz, cwd, carpetasSkills: [skills] });

test('se aprueban las lecturas que Codex pide de verdad al revisar en Windows', () => {
  const skill = barra(join(skills, 'quality-gate', 'SKILL.md'));
  for (const guion of [
    'git status --short',
    'git status --short --branch',
    'Get-Location; git status --short; git rev-parse --show-toplevel',
    `Get-Content CLAUDE.md; Get-Content ${skill}`,
    `Get-Content '${skill}'`,
    `Get-ChildItem '${barra(skills)}'`,
    'Get-Content CLAUDE.md, src/a.ts -TotalCount 30',
    'Get-Content CLAUDE.md,src/a.ts',
    'get-content -Raw src/a.ts',
    "Get-Content -LiteralPath 'src/[id].tsx'",
    'Get-Content src/a.ts | Select-Object -Skip 10 -First 100',
    "Get-Content src/a.ts | Select-String -Pattern 'uno|dos'",
    'Get-Content todavia-no-existe.md',
    `Get-Content ${barra(join(raiz, 'src', 'a.ts'))}`,
    'Get-ChildItem src -Recurse -File -Filter *.ts',
    "Select-String -Path src/a.ts -Pattern 'x' -Context 2,3",
    'rg --files -g AGENTS.md -g \'*tick*\'',
    "rg -n 'def evaluate|settle\\(|../fuera' src . --glob '!*.lock'",
    'rg -n "función|última vela" src',
    "rg -ni -C 3 -e 'uno' -e 'dos' src",
    'git diff --stat',
    'git diff origin/main...HEAD -- src/a.ts',
    'git diff --unified=80 HEAD~1 HEAD -- src',
    'git show HEAD:src/a.ts',
    'git --no-pager log --oneline -5',
    'git blame -L 1,3 src/a.ts'.replace('1,3', "'1,3'"),
    'git branch --show-current',
    'git grep -n -e uno -e dos -- src', "git grep 'uno.*dos' src", "git diff HEAD -- 'src/*.ts'", 'git log --format=%h',
    'Get-Item src/a.ts', 'Get-Content src/a.ts -ErrorAction SilentlyContinue', 'rg -nC3 x src', "rg x -g '*.{ts,tsx}' src",
  ]) assert.equal(lee(guion), true, guion);
  assert.equal(lee('Get-Content a.ts', 'src'), true, 'las rutas parten de la carpeta de la orden');
  assert.equal(lee('Get-Content ../CLAUDE.md', join(raiz, 'src')), true);
});

test('no se aprueba nada que escriba, ejecute otra cosa o no se entienda del todo', () => {
  for (const guion of [
    '', ';', ' ', 'npm test', 'Remove-Item src', 'Set-Content a.txt x', 'Get-Content CLAUDE.md > x', 'Get-Content CLAUDE.md; rm -r src',
    'Get-Content CLAUDE.md | Set-Content x', 'Get-Content CLAUDE.md | Out-File x', 'Get-Content CLAUDE.md | iex', 'Get-Content CLAUDE.md | rg x',
    'Get-Content CLAUDE.md && rm x', 'Get-Content CLAUDE.md & rm x', 'Get-Content $env:USERPROFILE', 'Get-Content "$HOME/x"', 'Get-Content (rm x)',
    'Get-Content `rm', 'Get-Content CLAUDE.md\nrm x', "Get-Content 'a", 'Get-Content "a', "Get-Content 'a'b", "Get-Content a'b'",
    'Get-Content CLAUDE.md -Wait', 'Get-Content CLAUDE.md -Stream x', 'Get-Content CLAUDE.md -TotalCount', 'Get-Content CLAUDE.md -TotalCount x',
    'Get-Content', 'Get-Content CLAUDE.md |', "'git' status", '& git status', '.\\git status', 'src/git status',
    // PowerShell trata las comillas tipográficas como comillas: cerrarían el texto y lo de después sería otra orden.
    "Get-Content 'a\u2019; rm x; \u2018b'", 'Get-Content \u201ca\u201d', 'Get-Content CLAUDE.md \u2013Wait',
    // Windows PowerShell no protege las comillas dobles al llamar a un programa: colarían opciones que aquí no se ven.
    "rg 'x\" --pre=calc \"y' src", 'rg "x"" --pre=calc ""y" src', "rg 'x\\' src", "rg '' src",
    'rg --pre calc x src', 'rg --pre=calc x src', 'rg -z x src', 'rg -L x src', 'rg --hidden x', 'rg -uuu x', 'rg -f src/a.ts x', 'rg x --% src', 'rg a,b src', 'rg -g',
    'git push', 'git checkout src', 'git diff --output=x', 'git diff --outpu=x', 'git diff --ext-diff', 'git diff --no-index a b', 'git -C .. status', 'git -c a=b status',
    // `'--%'` también vale entre comillas: lo que sigue le llegaría a rg como `--pre=node.exe`.
    "rg -e '--%' '. --pre=node.exe src/a.ts'", "rg -m '--%' '1 . --pre=node.exe src/a.ts'", 'rg x -- "--%" src', "Get-Content '--%'",
    // `%G?` hace que git lance el programa de firmas.
    'git log --format=%G?', 'git log --format=%+G?', "git log '--format=% GS'", "git log '--pretty=%h %GS'",
    'git grep -Ocalc x', 'git branch nueva', 'git branch -D x', 'git', 'git diff --% x',
    'Get-ChildItem src | Select-String x', 'Select-Object x',
  ]) assert.equal(lee(guion), false, JSON.stringify(guion));
});

test('solo se lee dentro del repo revisado y de las carpetas de skills, y nunca sus secretos', () => {
  const fuera = barra(join(base, 'otro', 'secreto.txt'));
  for (const ruta of ['../otro/secreto.txt', fuera, 'src/../../otro/secreto.txt', '~/.ssh/id_rsa', 'env:PATH', 'Env:/PATH', 'HKCU:/x', 'C:x', '//servidor/x', '\\\\servidor\\x',
    'Microsoft.PowerShell.Core/FileSystem::C:/x', 'src/*.ts', '*', 'src./a.ts', 'src/a.ts:flujo', '.env', '.env.local', '.git/config', '.npmrc', 'clave.pem', 'clave.pem.bak', '.env~', '.env-copia', 'GIT~1/config', 'ENV~1',
    `${barra(skills)}/../../.ssh/id_rsa`]) {
    assert.equal(lee(`Get-Content '${ruta}'`), false, ruta);
    assert.equal(lee(`Get-Content CLAUDE.md, '${ruta}'`), false, ruta);
    assert.equal(lee(`Select-String -Pattern x -Path '${ruta}'`), false, ruta);
  }
  assert.equal(lee("Get-Content '.env.example'"), true);
  // Un filtro de `rg` que incluye también abre los archivos ocultos: `-g '*'` buscaría dentro de `.env`.
  for (const guion of ["rg x -g '*'", "rg x -g .env", "rg x --glob='.e*'", "rg x -g '**/*.pem'", "rg x -g 'src/**'", "rg x -g '.{env,x}'", "rg x -g '[.]env'", "rg x -g '\\.env'", "rg x -g '{.env,a/b}'", "rg x -g '{a/b,.env}'", "rg x -g '?git' -g '?git/config'", "rg x --iglob '.ENV'",
    // Un `--files` que en realidad es un patrón o una ruta no convierte la búsqueda en un listado.
    "rg x -g '*' -- --files .", "rg -e --files -g '*' .", 'rg x -t all', 'rg x -tall', 'rg x -t dotenv', 'rg x --type=dotenv', "rg x -g '!*.lock' -g '*'"]) assert.equal(lee(guion), false, guion);
  for (const guion of ["rg x -g '*test*'", 'rg x -g .env.production', "rg x -g '*.production'", 'rg x -g server.key', 'rg x -g id_ed25519', 'rg x -t sh', "rg x -g '*.{ts,env}'"]) assert.equal(lee(guion), false, guion);
  for (const guion of ["rg x -g '*.ts'", "rg x -g '!.env'", "rg x -g '*test*.ts' -t ts", "rg x -tjs", "rg --files -g '*'", 'rg x -g AGENTS.md']) assert.equal(lee(guion), true, guion);
  for (const guion of [`rg x '${fuera}'`, `rg --files '${fuera}'`, `rg -e x '${fuera}'`, 'rg x ..', 'rg x -- ..', 'rg x .env', `git diff a '${fuera}'`, 'git diff src ../otro',
    'Get-ChildItem ..', `Get-ChildItem '${fuera}'`, 'Get-ChildItem src -Filter ../x']) assert.equal(lee(guion), false, guion);
  const skill = barra(join(skills, 'quality-gate', 'SKILL.md'));
  // Con una ruta de fuera, `git diff` compara archivos sueltos: enseñaría la otra, sea la que sea.
  for (const guion of [`git diff .git/config '${skill}'`, `git diff src/a.ts '${skill}'`, `git diff -- src/a.ts '${skill}'`, 'git show HEAD:.env', 'git grep x -- .env', 'git blame .env',
    // Con dos puntos, git admite rutas que no lo parecen y que lo sacan del repo.
    "git diff . ':/../../otro'", "git diff src 'HEAD:../../../otro'", "git diff src '../otro::$INDEX_ALLOCATION'", "git grep x ':(top).env'", "git grep x -- ':(literal).env'", "git diff ':/x'",
    "git diff -- '*.pem'", 'git grep -e x .env', 'Get-Content sub/.git/config', 'rg x sub/.git', `Get-Content '${barra(skills)}/quality-gate/.git/config'`]) assert.equal(lee(guion), false, guion);
  for (const guion of ['rg x', 'Get-ChildItem', 'git status', 'Get-Content config']) assert.equal(lee(guion, '.git'), false, `${guion} dentro de .git`);
  // Una carpeta del repo puede fingir ser un repo de git con su propia configuración, que ejecuta programas.
  assert.equal(lee('git status', 'src'), false);
  assert.equal(lee('Get-Content CLAUDE.md', join(base, 'otro')), false, 'la carpeta de la orden también debe estar dentro');
});

test('un enlace del repo que apunta fuera no abre la lectura de fuera', () => {
  // Una unión de carpetas: en Windows se puede crear sin permisos especiales.
  symlinkSync(join(base, 'otro'), join(raiz, 'enlace'), 'junction');
  assert.equal(lee('Get-Content enlace/secreto.txt'), false);
  assert.equal(lee('Get-Content enlace/no-existe.txt'), false);
  assert.equal(lee('rg x enlace'), false);
  const s = barra(skills);
  symlinkSync(join(base, 'otro'), join(skills, 'quality-gate', 'fuera'), 'junction');
  assert.equal(lee(`Get-Content '${s}/quality-gate/fuera/secreto.txt'`), false);
  // Una skill entera sí puede ser un enlace: así las instalan algunas herramientas.
  mkdirSync(join(base, 'instalada'));
  writeFileSync(join(base, 'instalada', 'SKILL.md'), 'x');
  symlinkSync(join(base, 'instalada'), join(skills, 'enlazada'), 'junction');
  assert.equal(lee(`Get-Content '${s}/enlazada/SKILL.md'`), true);
});

test('solo se reconoce el PowerShell del sistema, con -Command y nada más', () => {
  const entorno = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' };
  const ps = 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const guion = (argv, plataforma = 'win32', env = entorno) => guionPowerShell(argv, plataforma, env);
  assert.equal(guion([ps, '-Command', 'git status']), 'git status');
  assert.equal(guion([ps, '-NoProfile', '-Command', 'git status']), 'git status');
  assert.equal(guion(['C:\\Program Files\\PowerShell\\7\\pwsh.exe', '-Command', 'git status']), 'git status');
  assert.equal(guion([ps, '-Command', 'git', 'status']), null);
  assert.equal(guion([ps, '-EncodedCommand', 'x']), null);
  assert.equal(guion([ps, '-File', 'x']), null);
  assert.equal(guion(['powershell.exe', '-Command', 'x']), null);
  assert.equal(guion(['C:\\repo\\powershell.exe', '-Command', 'x']), null);
  assert.equal(guion([ps, '-Command', 'x'], 'linux'), null);
  assert.equal(guion([ps, '-Command', 'x'], 'win32', {}), null);
});

test('las carpetas de skills son las de Codex y las comunes de la persona', () => {
  assert.deepEqual(carpetasDeSkills('/casa', {}), [join('/casa', '.agents', 'skills'), join('/casa', '.codex', 'skills'), join('/casa', '.codex', 'plugins', 'cache')]);
  assert.equal(carpetasDeSkills('/casa', { CODEX_HOME: '/codex' })[1], join('/codex', 'skills'));
});
