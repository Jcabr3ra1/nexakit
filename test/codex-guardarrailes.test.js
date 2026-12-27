import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runCodexHook } from '../src/codex-hook.js';
import { prepareCodex } from '../src/codex-setup.js';
import { rutaEstable } from '../src/stable-install.js';

const pedir = (tool_name, command, options = {}) => runCodexHook({
  hook_event_name: 'PreToolUse', session_id: 's', cwd: '/p', tool_name, tool_input: { command },
}, { environment: {}, ahorro: false, ...options });
const parche = (...lineas) => ['*** Begin Patch', ...lineas, '*** End Patch'].join('\n');
const motivo = (r) => {
  assert.equal(r.hookSpecificOutput?.hookEventName, 'PreToolUse');
  assert.equal(r.hookSpecificOutput.permissionDecision, 'deny');
  return r.hookSpecificOutput.permissionDecisionReason;
};

test('Codex frena las mismas órdenes que Claude y Antigravity', async () => {
  for (const command of ['git reset --hard', 'docker exec db dropdb tienda', 'git push --force']) {
    for (const platform of ['win32', 'linux']) assert.match(motivo(await pedir('Bash', command, { platform })), /comando peligroso/iu);
  }
  assert.match(motivo(await pedir('Bash', 'git commit -m "Arreglado todo."', { platform: 'linux' })), /formato del commit/iu);
});

test('en Windows lee PowerShell y explica cómo permitirlo ahí', async () => {
  const windows = { platform: 'win32' };
  assert.match(motivo(await pedir('Bash', 'Remove-Item -Recurse -Force D:\\', windows)), /\$env:NEXAKIT_PELIGRO='1'/u);
  assert.deepEqual(await pedir('Bash', "$env:NEXAKIT_PELIGRO='1'; git reset --hard", windows), {});
  assert.deepEqual(await pedir('Bash', 'NEXAKIT_PELIGRO=1 git reset --hard', { platform: 'linux' }), {});
});

test('lo normal pasa sin tocarlo', async () => {
  for (const command of ['npm test', 'git status --short', 'git push --force-with-lease']) assert.deepEqual(await pedir('Bash', command), {});
  assert.deepEqual(await pedir('apply_patch', parche('*** Update File: src/a.js', '@@', '-viejo', '+nuevo')), {});
  assert.deepEqual(await pedir('mcp__fs__read', 'git reset --hard'), {});
  for (const raro of [undefined, null, 7, ['git', 'reset']]) assert.deepEqual(await pedir('Bash', raro), {});
});

test('un parche no puede escribir secretos ni archivos sensibles', async () => {
  const clave = ['sk', 'a1B2c3D4e5F6g7H8i9J0k1L2'].join('-');
  for (const p of [
    parche('*** Add File: .env', '+MODO=produccion'),
    parche('*** Update File: src/a.js', '@@', '+const x = 1;', '*** Add File: config/.env.local', '+A=b'),
    parche('*** Update File: nota.txt', '*** Move to: claves/servidor.pem', '@@', ' igual'),
    parche('*** Update File: src/a.js', '@@', `+const clave = "${clave}";`).replaceAll('\n', '\r\n'),
  ]) {
    const texto = motivo(await pedir('apply_patch', p));
    assert.match(texto, /protección de secretos/iu);
    assert.ok(!texto.includes(clave));
  }
});

test('quitar un secreto o borrar un archivo sensible sí se puede', async () => {
  const clave = ['sk', 'a1B2c3D4e5F6g7H8i9J0k1L2'].join('-');
  assert.deepEqual(await pedir('apply_patch', parche('*** Update File: src/a.js', '@@', `-const clave = "${clave}";`, '+const clave = process.env.CLAVE;')), {});
  assert.deepEqual(await pedir('apply_patch', parche('*** Delete File: .env')), {});
});

test('la orden instalada responde por su salida como espera Codex', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/nexakit.js', import.meta.url)), 'codex', 'hook'], {
    encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '.', tool_name: 'Bash', tool_input: { command: 'git reset --hard' } }),
  });
  assert.equal(r.status, 0);
  assert.match(motivo(JSON.parse(r.stdout)), /comando peligroso/iu);
});

test('el paquete vigila también los parches y no espera diez minutos a un gancho colgado', async () => {
  const [grupo] = JSON.parse((await prepareCodex()).files['hooks.json']).hooks.PreToolUse;
  for (const nombre of ['Bash', 'apply_patch']) assert.match(nombre, new RegExp(grupo.matcher, 'u'));
  assert.doesNotMatch('mcp__x__Bash', new RegExp(grupo.matcher, 'u'));
  assert.equal(grupo.hooks[0].timeout, 10);
});

test('los ganchos apuntan a la versión en uso, no a la carpeta de una versión', () => {
  assert.equal(rutaEstable('C:\\Users\\ana\\.nexakit\\versiones\\0.24.0\\node_modules\\nexakit\\bin\\nexakit.js'), 'C:\\Users\\ana\\.nexakit\\actual\\bin\\nexakit.js');
  assert.equal(rutaEstable('/home/ana/.nexakit/versiones/0.24.0/node_modules/nexakit/bin/nexakit.js'), '/home/ana/.nexakit/actual/bin/nexakit.js');
  assert.equal(rutaEstable('/repos/nexakit/bin/nexakit.js'), '/repos/nexakit/bin/nexakit.js');
});
