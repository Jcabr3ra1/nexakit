import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseTOML, getStaticTOMLValue } from 'toml-eslint-parser';
const setup = async (...args) => (await import('../src/codex-setup.js')).prepareCodex(...args);
async function temporary(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'codex-setup-')));
  // Windows keeps a just-run node.exe copy locked for a moment (EBUSY); retry instead of failing the test.
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return root;
}
// Codex usa cmd.exe o PowerShell según la sesión: la orden tiene que valer en los dos.
const SHELLS = process.platform === 'win32' ? ['cmd.exe', 'powershell.exe'] : [true];
test('preview is immutable and apply requires explicit new directory', async t => {
  const root = await temporary(t);
  const outputDirectory = path.join(root, 'package with spaces');
  const preview = await setup({ outputDirectory });
  assert.equal(preview.applied, false);
  await assert.rejects(fs.stat(outputDirectory), { code: 'ENOENT' });
  await assert.rejects(setup({ apply: true }));
  const result = await setup({ outputDirectory, apply: true });
  assert.equal(result.applied, true);
  assert.deepEqual((await fs.readdir(outputDirectory)).sort(), ['README.md', 'config.toml', 'hooks.json']);
  const config = await fs.readFile(path.join(outputDirectory, 'config.toml'), 'utf8');
  assert.doesNotMatch(config, /tool_output_token_limit/, 'sin tope de salida');
  assert.doesNotMatch(config, /max_concurrent_threads_per_session|\[agents\]/, 'sin tope de subagentes');
  const settings = getStaticTOMLValue(parseTOML(config));
  assert.equal(Object.hasOwn(settings, 'skills'), false);
  assert.equal(Object.hasOwn(settings, 'model'), false);
  assert.equal(Object.hasOwn(settings, 'model_reasoning_effort'), false);
  assert.deepEqual(settings.tui.status_line, ['model-with-reasoning', 'context-remaining',
    'five-hour-limit', 'weekly-limit', 'total-input-tokens', 'total-output-tokens', 'git-branch']);
  const hooks = JSON.parse(await fs.readFile(path.join(outputDirectory, 'hooks.json'), 'utf8'));
  assert.deepEqual(Object.keys(hooks.hooks).sort(), ['PostCompact', 'PostModelRequest', 'PreCompact', 'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop'].sort());
  assert.match(await fs.readFile(path.join(outputDirectory, 'README.md'), 'utf8'), /manual/i);
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(outputDirectory)).mode & 0o777, 0o700);
    assert.equal((await fs.stat(path.join(outputDirectory, 'hooks.json'))).mode & 0o777, 0o600);
  }
  await assert.rejects(setup({ outputDirectory, apply: true }));
  assert.equal(await fs.readFile(path.join(outputDirectory, 'config.toml'), 'utf8'), config);
});
test('rejects symlinks and personal Codex destinations without modifying them', async t => {
  const root = await temporary(t);
  const actual = path.join(root, 'actual');
  await fs.mkdir(actual);
  try { await fs.symlink(actual, path.join(root, 'link'), 'dir'); }
  catch (error) { if (process.platform === 'win32' && error.code === 'EPERM') { t.skip('Symlink permission unavailable'); return; } throw error; }
  await assert.rejects(setup({ outputDirectory: path.join(root, 'link', 'new'), apply: true }));
  await assert.rejects(setup({ outputDirectory: path.join(root, 'link'), apply: true }));
  await assert.rejects(setup({ outputDirectory: path.join(root, '.codex', 'new'), homeDirectory: root, apply: true }));
  assert.deepEqual(await fs.readdir(actual), []);
});
test('hook command quotes absolute paths with spaces and shell metacharacters', async t => {
  const { buildCodexHookCommand } = await import('../src/codex-setup.js');
  const root = await temporary(t);
  // En Windows un `$` se rechaza: PowerShell lo expandiría dentro de las comillas.
  const script = path.join(root, process.platform === 'win32' ? "entry & ' (touch injected).js" : "entry & ' $(touch injected).js");
  await fs.writeFile(script, 'console.log(JSON.stringify(process.argv.slice(2)))');
  let executable = process.execPath;
  if (process.platform === 'win32') {
    // Las dos rutas con caracteres raros, en cmd.exe y PowerShell de verdad.
    executable = path.join(root, 'node & tools', 'node.exe');
    await fs.mkdir(path.dirname(executable));
    await fs.copyFile(process.execPath, executable);
  }
  const command = buildCodexHookCommand({ executable, entrypoint: script });
  for (const shell of SHELLS) {
    const result = spawnSync(command, { shell, cwd: root, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${shell}: ${result.stderr}`);
    assert.deepEqual(JSON.parse(result.stdout), ['codex', 'hook']);
    assert.equal(result.stderr, '');
  }
  await assert.rejects(fs.stat(path.join(root, 'injected')), { code: 'ENOENT' });
});

test('en Windows la orden no empieza por comillas y llama a PowerShell por su ruta', async () => {
  const { buildCodexHookCommand } = await import('../src/codex-setup.js');
  const windows = buildCodexHookCommand({ executable: 'C:\\Program Files\\node.exe', entrypoint: 'C:\\app & tools\\bin\\nexakit.js', platform: 'win32', systemRoot: 'C:\\Windows' });
  assert.equal(windows, `C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -Command "& 'C:\\Program Files\\node.exe' 'C:\\app & tools\\bin\\nexakit.js' codex hook"`);
});

test('con la copia instalada en Windows se usa la orden estable, sin comillas', async () => {
  const { buildCodexHookCommand } = await import('../src/codex-setup.js');
  const orden = (casa, existe = true) => buildCodexHookCommand({ existeOrden: () => existe, executable: 'C:\\Program Files\\nodejs\\node.exe', entrypoint: `${casa}\\.nexakit\\actual\\bin\\nexakit.js`, platform: 'win32' });
  assert.equal(orden('C:\\Users\\ana_'), 'C:\\Users\\ana_\\.nexakit\\nexakit.cmd codex hook');
  // Con espacios, con letras que cmd.exe no lee bien o sin la orden de nexakit en su sitio, se llama a node directamente.
  for (const directa of [orden('C:\\Users\\Ana Ruiz'), orden('C:\\Users\\iñaki'), orden('C:\\Users\\ana_', false)]) {
    assert.match(directa, /powershell\.exe -NoProfile -Command "& 'C:\\Program Files\\nodejs\\node\.exe' '.*\\\.nexakit\\actual\\bin\\nexakit\.js' codex hook"$/u);
  }
});

test('en Windows el hook frena lanzado como lo hace Codex', { skip: process.platform !== 'win32' }, async t => {
  const { buildCodexHookCommand } = await import('../src/codex-setup.js');
  const { planStableCommand } = await import('../src/stable-command.js');
  const root = await temporary(t);
  const { fileURLToPath } = await import('node:url');
  const real = fileURLToPath(new URL('../bin/nexakit.js', import.meta.url));
  // Una casa como la instalada: `actual` es un enlace a la carpeta de nexakit y la orden es la que escribe nexakit.
  const casa = async nombre => {
    const homeDirectory = path.join(root, nombre);
    const actual = path.join(homeDirectory, '.nexakit', 'actual');
    await fs.mkdir(path.dirname(actual), { recursive: true });
    await fs.symlink(path.dirname(path.dirname(real)), actual, 'junction');
    t.after(() => fs.unlink(actual).catch(() => {}));
    const plan = await planStableCommand({ homeDirectory, nodePath: process.execPath, toolkitRoot: actual });
    await fs.writeFile(plan.path, plan.content);
    return buildCodexHookCommand({ entrypoint: path.join(actual, 'bin', 'nexakit.js') });
  };
  const ordenes = [await casa('ana'), await casa('iñaki'), await casa("Ana O'Brien (pc)"), buildCodexHookCommand({ entrypoint: real })];
  // El atajo solo se usa si la carpeta temporal del equipo no lleva espacios ni tildes.
  if (/^[A-Za-z0-9\\:._~-]+$/u.test(root)) assert.match(ordenes[0], /nexakit\.cmd codex hook$/u);
  const input = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '.', tool_name: 'Bash', tool_input: { command: 'git reset --hard' } });
  for (const command of ordenes) {
    for (const [programa, args] of [['cmd.exe', ['/C', `"${command}"`]], ['powershell.exe', ['-Command', command]]]) {
      const r = spawnSync(programa, args, { input, windowsVerbatimArguments: programa === 'cmd.exe' });
      assert.equal(r.status, 0, `${programa}: ${command}: ${r.error ?? r.stderr}`);
      const texto = new TextDecoder('utf-8', { fatal: true }).decode(r.stdout);
      assert.equal(JSON.parse(texto).hookSpecificOutput.permissionDecision, 'deny', `${programa}: ${command}`);
      assert.match(texto, /descartaría/u);
    }
  }
});

test('Windows hook rejects variable expansion in either absolute path', async () => {
  const { buildCodexHookCommand } = await import('../src/codex-setup.js');
  for (const character of ['%BAD%', '!BAD!', '$BAD', '`BAD', 'O’Brien', 'a“b']) {
    for (const key of ['executable', 'entrypoint']) {
      assert.throws(() => buildCodexHookCommand({
        executable: 'C:\\Program Files\\node.exe', entrypoint: 'C:\\app\\nexakit.js',
        [key]: `C:\\${character}\\file`, platform: 'win32',
      }), /Ruta incompatible con quoting seguro en Windows/);
    }
  }
});

test('generated hook runs the real absolute CLI in an isolated environment', async t => {
  const root = await temporary(t);
  const packagePath = path.join(root, 'manual package');
  await setup({ outputDirectory: packagePath, apply: true, homeDirectory: root });
  const hooks = JSON.parse(await fs.readFile(path.join(packagePath, 'hooks.json'), 'utf8'));
  const command = hooks.hooks.SessionStart[0].hooks[0].command;
  const result = spawnSync(command, {
    shell: true, cwd: root, input: JSON.stringify({ hook_event_name: 'SessionStart' }), encoding: 'utf8',
    env: { ...process.env, HOME: root, USERPROFILE: root, CODEX_HOME: path.join(root, 'personal-codex') },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.hookEventName, 'SessionStart');
  assert.equal(result.stderr, '');
  // PowerShell crea su propia carpeta AppData en una carpeta personal vacía.
  assert.deepEqual((await fs.readdir(root)).filter(name => process.platform !== 'win32' || name !== 'AppData'), ['manual package']);
});
