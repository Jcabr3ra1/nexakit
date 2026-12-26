import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claveDeComando, claveDeError, esCorreccion, esRegistroDeLeccion, NOTA_CORRECCION } from '../plugins/nexakit-lecciones/hooks/lecciones.js';

// Lo que lee el modelo: el mensaje y, aparte, las notas que la persona no ve.
const visto = (e) => [e.text, ...(e.context ?? [])].join('\n\n');

test('reconoce las correcciones habituales y no los mensajes normales', () => {
  for (const t of ['no, eso no es lo que pedí', 'otra vez lo mismo', 'otra vez con eso?', '¿otra vez?', 'te dije que en español', 'ya te había dicho que no hicieras commit',
    'háblame en español', 'no hagas eso', 'deja de pedirme revisión', 'eso está mal', 'nunca uses ese comando', 'siempre que hagas un PR, avísame antes',
    'te equivocaste de rama', 'no era eso', 'por qué volviste a hacerlo'])
    assert.ok(esCorreccion(t), t);
  for (const t of ['añade un botón de exportar', 'sí, dale', 'listo', '¿qué subagentes hay?', 'no sé cómo se llama el archivo, búscalo', 'hagamos el PR',
    'ejecuta exactamente el mismo comando otra vez', 'corre las pruebas otra vez', 'siempre que puedas usa sonnet', 'no me acuerdo', 'deja de lado eso por ahora y sigue'])
    assert.equal(esCorreccion(t), false, t);
  // La lección va al almacén común (Claude, Codex y Antigravity) con la orden estable, no a la memoria de Claude.
  assert.match(NOTA_CORRECCION, /~\/\.nexakit\/nexakit lecciones registrar --regla "[^"]+" --porque "[^"]+"/u);
  assert.match(NOTA_CORRECCION, /Claude, Codex y Antigravity/u);
  assert.match(NOTA_CORRECCION, /nexakit\.cmd/u);
  assert.doesNotMatch(NOTA_CORRECCION, /memoria persistente/u);
  assert.match(NOTA_CORRECCION, /Si de verdad corrige/u);
  assert.match(NOTA_CORRECCION, /en esta misma respuesta/u);
});

test('esRegistroDeLeccion reconoce la orden de registrar y no otras', () => {
  for (const c of ['~/.nexakit/nexakit lecciones registrar --regla a --porque b', 'C:\\Users\\yo\\.nexakit\\nexakit.cmd lecciones registrar --regla a --porque b', 'npx nexakit lecciones registrar --regla a --porque b'])
    assert.ok(esRegistroDeLeccion(c), c);
  for (const c of ['nexakit lecciones', 'nexakit lecciones aceptar abc', 'echo otronexakit lecciones registrar', 'nexakit lecciones registrarla', undefined])
    assert.equal(esRegistroDeLeccion(c), false, String(c));
  // Pedir ayuda no registra nada.
  for (const c of ['nexakit lecciones registrar --help', '~/.nexakit/nexakit lecciones registrar -h', 'nexakit lecciones registrar --regla a --porque b --help'])
    assert.equal(esRegistroDeLeccion(c), false, c);
});

test('reconoce quejas repetidas escritas sin tildes ni signos y no las peticiones normales', () => {
  for (const t of ['sigue haciendo muchas preguntas', 'otra vez lo mismo', 'ya cansa', 'eso está mal', 'no era eso', 'te pedí que no preguntaras tanto',
    'no funciona lo que hiciste', 'por qué volviste a hacerlo', 'ya me cansaste con las preguntas', 'YA CANSA', 'sigues haciendo muchas preguntas porfavor',
    'otra vez con las preguntas', 'sigues preguntando lo mismo', 'sigues sin entender lo que quiero', 'haces demasiadas preguntas', 'eso esta mal',
    'lo que hiciste no funciona', 'no sirve lo que hiciste', 'porque volviste a tocar ese archivo', 'te pedi que no hicieras commit',
    'sigue haciendo muchas yes or no', 'sigues ignorando lo que te digo', 'sigues haciendo lo mismo', 'no me hiciste caso', 'por qué no me haces caso', 'no me has hecho caso'])
    assert.ok(esCorreccion(t), t);
  for (const t of ['¿por qué funciona así?', 'sigue con el plan', 'no funciona el wifi del vecino, pero tú sigue', 'otra vez gracias',
    'corre otra vez las pruebas porfavor', 'sigue con el siguiente paso', 'dime por qué sigue fallando el test', 'el login no funciona en Safari, revísalo',
    'otra vez abre el archivo de configuración', 'sigue haciendo el plan tal como está', 'explícame cómo funciona el hook', 'prueba otra vez con el otro modelo',
    'cuando no funciona el build, ¿qué se hace?', 'sigue con lo que estabas haciendo', 'no funciona npm en esta máquina, instálalo de nuevo',
    'sigues corriendo el test? avisame', 'sigues haciendo pruebas, bien', 'por favor sigue haciendo eso mismo', 'sigue haciendo lo mismo que antes'])
    assert.equal(esCorreccion(t), false, t);
});

test('dos comandos que solo difieren en espacios son el mismo; el permiso de repetir no cuenta', () => {
  assert.equal(claveDeComando('git   rebase  origin/main '), claveDeComando('git rebase origin/main'));
  assert.equal(claveDeComando('NEXAKIT_REPETIR=1 git rebase origin/main'), claveDeComando('git rebase origin/main'));
  assert.notEqual(claveDeComando('git rebase origin/main'), claveDeComando('git rebase main'));
});

test('el tipo de error ignora números, rutas temporales y horas', () => {
  assert.equal(claveDeError('Error: ENOENT /tmp/abc123/x.js línea 42'), claveDeError('Error: ENOENT /tmp/zz9/x.js línea 7'));
  assert.equal(claveDeError(''), null);
  assert.equal(claveDeError('Error: C:\\Users\\yo\\a.js no existe'), claveDeError('Error: D:\\otra\\b.js no existe'));
});

test('el tipo de error es lo que falló, nunca el código de salida', () => {
  for (const t of ['Exit code 1', 'Error: Exit code 127', 'Exit code 1\n\n', 'Command failed with exit code 2']) assert.equal(claveDeError(t), null, t);
  assert.equal(claveDeError("Exit code 1\nError: Cannot find module 'x'"), 'Error: Cannot find module <…>');
  const npm = 'Exit code 1\n> x@1.0.0 test\n> node a.js\nnpm error Lifecycle script `test` failed with error:\nnpm error code 1\nnpm error path J:\\x\nnpm error command failed\n';
  assert.equal(claveDeError(npm), null);
  assert.equal(claveDeError(`${npm}TypeError: a no es una función`), 'TypeError: a no es una función');
  assert.match(claveDeError('npm error code E404\nnpm error 404 Not Found'), /E#/u);
  assert.equal(claveDeError('Exit code 1\n> app@1.0.0 build\n> tsc\nsrc/a.ts(3,1): error TS2322: no asignable'), claveDeError('Exit code 2\n> otra build\nsrc/a.ts(9,7): error TS2322: no asignable'));
  assert.equal(claveDeError('Exit code 1\nTraceback (most recent call last):\n  File "a.py", line 3\nKeyError: \'x\''), 'KeyError: <…>');
  assert.notEqual(claveDeError('Exit code 128\nfatal: not a git repository'), claveDeError('Exit code 1\nTypeError: x is not a function'));
});

const montar = async () => {
  const { register } = await import(`../plugins/nexakit-lecciones/hooks/register.js?${Math.random()}`);
  const hooks = new Map();
  register((event, matcher, hook) => hooks.set(`${event}:${matcher?.tool ?? ''}`, hook ?? matcher));
  return (event, tool = '') => hooks.get(`${event}:${tool}`);
};
const falla = (stderr) => async () => ({ ref: 'x', isError: true, result: { stdout: '', stderr, interrupted: false } });
const bien = async () => ({ ref: 'ok', result: { stdout: 'ok', stderr: '', interrupted: false } });

test('frena un comando que acaba de fallar igual, salvo que algo haya cambiado o se pida repetir', async () => {
  const h = await montar();
  const bash = h('tool.call');
  const fallo = await bash({}, { tool: 'Bash', command: 'git rebase origin/main' }, falla('error: cannot rebase: You have unstaged changes.'));
  assert.equal(fallo.isError, true);
  const frenado = await bash({}, { tool: 'Bash', command: 'git  rebase origin/main' }, async () => assert.fail('no debía ejecutarse'));
  assert.match(frenado.deny, /ya falló.*unstaged changes.*NEXAKIT_REPETIR=1/su);
  assert.equal((await bash({}, { tool: 'Bash', command: 'NEXAKIT_REPETIR=1 git rebase origin/main' }, bien)).ref, 'ok');

  await bash({}, { tool: 'Bash', command: 'npm test' }, falla('not ok 3'));
  await h('tool.call')({}, { tool: 'Edit', file_path: 'a.js' }, bien);
  assert.equal((await bash({}, { tool: 'Bash', command: 'npm test' }, bien)).ref, 'ok', 'tras editar, repetir es legítimo');

  await bash({}, { tool: 'Bash', command: 'git push' }, falla('rejected'));
  await bash({}, { tool: 'Bash', command: 'git pull --rebase' }, bien);
  assert.equal((await bash({}, { tool: 'Bash', command: 'git push' }, bien)).ref, 'ok', 'otro comando que cambia el estado también vale');

  await bash({}, { tool: 'Bash', command: 'make' }, falla('boom'));
  const otroAgente = await bash({}, { tool: 'Bash', command: 'make', agentId: 'a1' }, bien);
  assert.equal(otroAgente.ref, 'ok', 'cada subagente lleva su propio historial');
});

// Claude Code devuelve esto cuando su revisión automática no llegó a decidir: el comando no se ejecutó y pide repetirlo igual.
const SIN_VEREDICTO = 'The server-side auto mode classifier gave no verdict for Bash: another call in this response was changed after auto mode reviewed it. This is not a judgment that the action is unsafe. Issue the Bash call again in a response of its own, exactly as this conversation records it.';
// Los otros dos avisos con el mismo sentido: le faltaba saber en qué repo corre, o la revisión está caída.
const SIN_REPO = 'This is not a judgement against Bash. Repeat the identical Bash call once now; it will be reviewed with the repository it runs in. (The server-side auto mode classifier was not told about that repository, so that review does not count.)';
const REVISION_CAIDA = 'claude-opus-5-6 is temporarily unavailable, so auto mode cannot determine the safety of Bash right now. This is a transient failure of the check, not a judgment about the action. Issue the same call again in your next response, and again each time you read this.';
const AVISOS_SIN_REVISAR = [SIN_VEREDICTO, SIN_REPO, REVISION_CAIDA];
const DENEGADO = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions].';
const fallaCon = (texto) => async () => ({ ref: 'x', isError: true, text: texto, result: texto });

test('no frena el reintento que pide Claude Code cuando no llegó a revisar el comando', async () => {
  for (const texto of AVISOS_SIN_REVISAR.flatMap((a) => [a, `Error: ${a}`])) {
    const bash = (await montar())('tool.call');
    for (const c of ['ls a', 'ls b', 'ls c']) {
      const r = await bash({}, { tool: 'Bash', command: c }, fallaCon(texto));
      assert.equal(r.context, undefined, 'tampoco cuenta como error repetido');
    }
    assert.equal((await bash({}, { tool: 'Bash', command: 'ls a' }, bien)).ref, 'ok', texto);
  }
});

test('un aviso sin veredicto no borra los fallos de verdad ni abre la mano con los rechazos', async () => {
  const bash = (await montar())('tool.call');
  const noDebia = async () => assert.fail('no debía ejecutarse');
  await bash({}, { tool: 'Bash', command: 'make' }, falla('boom'));
  await bash({}, { tool: 'Bash', command: 'ls a' }, fallaCon(`Error: ${SIN_VEREDICTO}`));
  assert.match((await bash({}, { tool: 'Bash', command: 'make' }, noDebia)).deny, /boom/u);

  await bash({}, { tool: 'Bash', command: 'git push' }, fallaCon(`Error: ${DENEGADO}`));
  assert.match((await bash({}, { tool: 'Bash', command: 'git push' }, noDebia)).deny, /was denied/u);

  // Un rechazo que cita el aviso sigue siendo un rechazo.
  for (const rechazo of [`Permission denied: ${REVISION_CAIDA}`, `Error: Permission denied: ${REVISION_CAIDA}`, 'The user rejected it. Reason: so auto mode cannot determine the safety of x']) {
    await bash({}, { tool: 'Bash', command: 'rm x' }, fallaCon(rechazo));
    assert.match((await bash({}, { tool: 'Bash', command: 'rm x' }, noDebia)).deny, /ya falló/u, rechazo);
    await bash({}, { tool: 'Bash', command: 'git pull' }, bien);
  }

  // Un comando que se ejecutó, falló y solo menciona el aviso en su salida es un fallo normal.
  for (const aviso of AVISOS_SIN_REVISAR) {
    await bash({}, { tool: 'Bash', command: 'grep x log' }, fallaCon(`Exit code 1\n${aviso}`));
    assert.match((await bash({}, { tool: 'Bash', command: 'grep x log' }, noDebia)).deny, /ya falló/u);
    await bash({}, { tool: 'Bash', command: 'git pull' }, bien);
  }
});

test('al tercer error del mismo tipo pide parar y cambiar de enfoque', async () => {
  const h = await montar();
  const bash = h('tool.call');
  let r;
  for (const c of ['node a.js', 'node b.js', 'node c.js']) r = await bash({}, { tool: 'Bash', command: c }, falla(`Error: Cannot find module '/tmp/${c}'`));
  assert.ok(r.context?.some((t) => /3 veces.*para/su.test(t)));
  assert.equal(r.ref, 'x', 'conserva la respuesta del motor: sin ref, el motor revalida el resultado contra la forma de salida de Bash');
  assert.equal(r.isError, true);
});

test('la nota del tercer error no rehace un resultado de error en texto', async () => {
  // Un Bash fallido llega con el texto del error como resultado: rehacerlo sin `ref` hacía que el motor lo
  // rechazara («expected object, received string»).
  const h = await montar();
  const bash = h('tool.call');
  const fallaTexto = (c) => async () => ({ ref: 7, text: `Exit code 1\nError: Cannot find module '/tmp/${c}'`, isError: true, result: `Exit code 1\nError: Cannot find module '/tmp/${c}'` });
  let r;
  for (const c of ['node a.js', 'node b.js', 'node c.js']) r = await bash({}, { tool: 'Bash', command: c }, fallaTexto(c));
  assert.equal(r.ref, 7);
  assert.equal(r.text, r.result);
  assert.ok(r.context?.some((t) => /3 veces/u.test(t)));
});

test('añade la nota solo a los mensajes que corrigen', async () => {
  const h = await montar();
  await h('prompt.submit')({}, { text: 'te dije que en español', context: ['de otro mod'] }, async (e) => {
    assert.equal(e.text, 'te dije que en español', 'el mensaje de la persona no cambia');
    assert.equal(e.context[0], 'de otro mod', 'conserva las notas de otros mods');
    assert.equal(e.context.length, 2);
  });
  const enviar = async (text) => { let e2; await h('prompt.submit')({}, { text }, async (e) => { e2 = e; return e; }); return visto(e2); };
  assert.equal(await enviar('añade un botón'), 'añade un botón');
  assert.match(await enviar('te dije que en español'), /^te dije que en español\n\n\[nexakit: .*lecciones registrar/su);
});

// --- Registro propio de lecciones: eventos, correcciones pendientes y lecciones guardadas ---

const DIA = 24 * 60 * 60 * 1000;
const HOME = '/casa';
const REGISTRO = `${HOME}/.nexakit/lecciones.jsonl`;
const MEMORIA = `${HOME}/.claude/projects/-Users-yo-proyecto/memory/feedback-espanol.md`;

// Un `$` mínimo con el sistema de archivos y el reloj en memoria; `ahora` se mueve a mano.
function entorno({ previo = '', fallaEscritura = false } = {}) {
  const archivos = new Map(previo ? [[REGISTRO, previo]] : []);
  const reloj = { ahora: 1_000_000_000_000 };
  const $ = {
    env: { get: async (k) => (k === 'HOME' ? HOME : undefined) },
    clock: { now: async () => reloj.ahora },
    fs: {
      exists: async (r) => archivos.has(r),
      read: async (r) => archivos.get(r),
      write: async (r, t) => { if (fallaEscritura) throw new Error('disco lleno'); archivos.set(r, t); },
    },
  };
  const eventos = () => (archivos.get(REGISTRO) ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { $, reloj, eventos, archivos };
}
const linea = (e) => `${JSON.stringify(e)}\n`;

test('las lecciones del proyecto llegan con el primer mensaje, y otra vez tras compactar', async () => {
  const { $, archivos } = entorno();
  const leccion = (id, regla, extra = {}) => archivos.set(`${HOME}/.nexakit/lecciones/${id}.json`, JSON.stringify({ id, regla, estado: 'vigente', fecha: 1, ambito: { proyecto: 'J:\\Proyectos\\bot' }, ...extra }));
  leccion('aaaaaaaa', 'No usar la fábrica aquí');
  leccion('bbbbbbbb', 'Es de otro proyecto', { ambito: { proyecto: 'J:\\Proyectos\\otro' } });
  leccion('cccccccc', 'Es global', { ambito: 'global' });
  leccion('dddddddd', 'Solo está propuesta', { estado: 'propuesta' });
  leccion('eeeeeeee', 'Es de una estación', { ambito: { proyecto: 'J:\\Proyectos\\bot', estacion: 'pruebas' } });
  leccion('ffffffff', 'Con\u202Etruco');
  archivos.set(`${HOME}/.nexakit/lecciones/99999999.json`, '{roto');
  $.fs.list = async (dir) => [...archivos.keys()].filter((r) => r.startsWith(`${dir}/`)).map((r) => ({ name: r.slice(dir.length + 1), kind: 'file', size: archivos.get(r).length, isLink: false }));
  $.fs.stat = async (r) => { if (!archivos.has(r)) throw new Error('ENOENT'); return { kind: 'file' }; };
  let cwd = 'j:\\proyectos\\bot\\src';
  $.session = { cwd: async () => cwd };
  const h = await montar();
  const enviar = async (text) => { let e2; await h('prompt.submit')($, { text }, async (e) => { e2 = e; return e; }); return visto(e2); };
  const primero = await enviar('hola');
  assert.match(primero, /^hola\n\n\[nexakit: lecciones de este proyecto.*\n- No usar la fábrica aquí\]$/su);
  assert.equal(await enviar('sigue'), 'sigue');
  await h('session.compact')($, { trigger: 'auto' }, async (e) => e);
  assert.match(await enviar('sigue'), /No usar la fábrica/u);

  // Una copia de `git worktree` es el mismo proyecto, solo si el repo la reconoce.
  cwd = 'J:\\copias\\bot-arreglo';
  archivos.set('J:/copias/bot-arreglo/.git', 'gitdir: J:/Proyectos/bot/.git/worktrees/bot-arreglo\n');
  await h('session.end')({ ...$, ui: {} }, {}, async (e) => e);
  assert.equal(await enviar('hola'), 'hola', 'sin la vuelta no se cree');
  archivos.set('J:/Proyectos/bot/.git/worktrees/bot-arreglo/gitdir', 'J:/copias/bot-arreglo/.git\n');
  await h('session.end')({ ...$, ui: {} }, {}, async (e) => e);
  assert.match(await enviar('hola'), /No usar la fábrica/u);
  // Con `worktree.useRelativePaths`, git escribe las dos rutas relativas.
  archivos.set('J:/copias/bot-arreglo/.git', 'gitdir: ../../Proyectos/bot/.git/worktrees/bot-arreglo\n');
  archivos.set('J:/Proyectos/bot/.git/worktrees/bot-arreglo/gitdir', '../../../../../copias/bot-arreglo/.git\n');
  await h('session.end')({ ...$, ui: {} }, {}, async (e) => e);
  assert.match(await enviar('hola'), /No usar la fábrica/u);
});

test('las reglas puras: podar, pendientes, texto seguro y ruta de memoria', async () => {
  const { podarEventos, pendientes, textoSeguro, esRutaDeMemoria, leerEventos } = await import('../plugins/nexakit-lecciones/hooks/lecciones.js');
  const ahora = 1_000_000_000_000;
  const evs = [
    { fecha: ahora - 100 * DIA, tipo: 'correccion', texto: 'vieja' },
    { fecha: ahora - 5 * DIA, tipo: 'correccion', texto: 'a' },
    { fecha: ahora - 4 * DIA, tipo: 'guardada' },
    { fecha: ahora - 3 * DIA, tipo: 'correccion', texto: 'b' },
    { fecha: ahora - 2 * DIA, tipo: 'avisada' },
    { fecha: ahora - 1 * DIA, tipo: 'correccion', texto: 'c' },
  ];
  assert.deepEqual(podarEventos(evs, ahora).map((e) => e.texto ?? e.tipo), ['a', 'guardada', 'b', 'avisada', 'c'], 'quita lo de más de 90 días');
  assert.equal(podarEventos(Array.from({ length: 700 }, (_, i) => ({ fecha: ahora - i, tipo: 'freno' })), ahora).length, 500, 'tope de 500');
  assert.deepEqual(pendientes(evs).map((e) => e.texto), ['c'], 'solo lo que sigue sin guardar y aún no se ha recordado');
  assert.deepEqual(pendientes(evs.slice(0, 2)).map((e) => e.texto), ['vieja', 'a']);
  assert.deepEqual(leerEventos('basura\n{"fecha":1,"tipo":"freno"}\n{"tipo":"raro","fecha":2}\n{"fecha":"x","tipo":"freno"}\n').map((e) => e.tipo), ['freno'], 'ignora líneas inválidas y tipos desconocidos');
  assert.equal(textoSeguro('háblame en español'), 'háblame en español');
  assert.equal(textoSeguro('x'.repeat(300)).length, 200);
  assert.match(textoSeguro('te dije que mi token=abc123def456 no se pega'), /omitido/u);
  assert.match(textoSeguro('la clave es sk-abcdefghijklmnop1234'), /omitido/u);
  assert.equal(esRutaDeMemoria('/Users/yo/.claude/projects/-Users-yo-p/memory/feedback.md'), true);
  assert.equal(esRutaDeMemoria('C:\\Users\\yo\\.claude\\projects\\p\\memory\\feedback.md'), true);
  assert.equal(esRutaDeMemoria('/Users/yo/.claude/projects/p/memory/MEMORY.md'), false, 'el índice no es una lección');
  assert.equal(esRutaDeMemoria('/Users/yo/proyecto/memory/notas.md'), false);
  assert.equal(esRutaDeMemoria('/Users/yo/.claude/projects/p/memory/foto.png'), false);
});

test('registra los frenos y el error repetido tres veces', async () => {
  const h = await montar();
  const { $, eventos } = entorno();
  const bash = h('tool.call');
  await bash($, { tool: 'Bash', command: 'git rebase origin/main' }, falla('error: cannot rebase: unstaged changes'));
  await bash($, { tool: 'Bash', command: 'git rebase origin/main' }, async () => assert.fail('no debía ejecutarse'));
  assert.deepEqual(eventos().map((e) => e.tipo), ['freno']);
  let ultima;
  for (const c of ['node a.js', 'node b.js', 'node c.js']) ultima = await bash($, { tool: 'Bash', command: c }, falla(`Error: Cannot find module '/tmp/${c}'`));
  assert.deepEqual(eventos().map((e) => e.tipo), ['freno', 'repeticion']);
  const nota = ultima.context.join('\n');
  assert.match(nota, /~\/\.nexakit\/nexakit lecciones registrar --regla/u);
  assert.doesNotMatch(nota, /memoria persistente/u);
  assert.equal(eventos().at(-1).clave, 'Error: Cannot find module <…>', 'la repetición lleva la clave del error, que usa el almacén de lecciones');
});

test('una corrección se apunta con su texto y una frase con un secreto no', async () => {
  const h = await montar();
  const { $, eventos } = entorno();
  const enviar = async (text) => { let e2; await h('prompt.submit')($, { text }, async (e) => { e2 = e; return e; }); return visto(e2); };
  await enviar('añade un botón');
  assert.deepEqual(eventos(), [], 'un mensaje normal no se apunta');
  await enviar('te dije que en español');
  await enviar('te dije que mi token=abc123def456 no se pega');
  const [uno, dos] = eventos();
  assert.deepEqual([uno.tipo, uno.texto], ['correccion', 'te dije que en español']);
  assert.equal(dos.tipo, 'correccion');
  assert.match(dos.texto, /omitido/u);
  assert.doesNotMatch(JSON.stringify(eventos()), /abc123def456/u);
});

test('escribir en la memoria persistente marca las correcciones como guardadas; un error o otra ruta no', async () => {
  const h = await montar();
  const { $, eventos } = entorno();
  const herramienta = h('tool.call');
  await h('prompt.submit')($, { text: 'te dije que en español' }, async (e) => e);
  await herramienta($, { tool: 'Write', file_path: MEMORIA }, async () => ({ ref: 1, isError: true, result: 'sin permiso' }));
  await herramienta($, { tool: 'Write', file_path: '/casa/proyecto/notas.md' }, bien);
  assert.deepEqual(eventos().map((e) => e.tipo), ['correccion']);
  await herramienta($, { tool: 'Write', file_path: MEMORIA }, bien);
  assert.deepEqual(eventos().map((e) => e.tipo), ['correccion', 'guardada']);
  await herramienta($, { tool: 'Edit', file_path: MEMORIA }, bien);
  assert.equal(eventos().filter((e) => e.tipo === 'guardada').length, 1, 'sin correcciones pendientes no apunta otra guardada');
});

test('registrar la lección con nexakit lecciones registrar marca las correcciones como guardadas; si falla, no', async () => {
  const h = await montar();
  const { $, eventos } = entorno();
  const herramienta = h('tool.call');
  await herramienta($, { tool: 'Bash', command: '~/.nexakit/nexakit lecciones registrar --regla "Responde en español" --porque "Lo pidió"' }, bien);
  assert.deepEqual(eventos().map((e) => e.tipo), [], 'sin correcciones pendientes no apunta nada');
  await h('prompt.submit')($, { text: 'te dije que en español' }, async (e) => e);
  await herramienta($, { tool: 'Bash', command: '~/.nexakit/nexakit lecciones registrar --regla "x" --porque "y"' }, falla('Uso: nexakit lecciones'));
  await herramienta($, { tool: 'Bash', command: 'nexakit lecciones --json' }, bien);
  assert.deepEqual(eventos().map((e) => e.tipo), ['correccion']);
  await herramienta($, { tool: 'Bash', command: '~/.nexakit/nexakit lecciones registrar --regla "Responde en español" --porque "Lo pidió"' }, bien);
  assert.deepEqual(eventos().map((e) => e.tipo), ['correccion', 'guardada']);
});

test('al empezar una sesión recuerda una sola vez las correcciones que quedaron sin guardar', async () => {
  const ahora = 1_000_000_000_000;
  const previo = linea({ fecha: ahora - 3 * DIA, tipo: 'correccion', texto: 'ya guardada' }) + linea({ fecha: ahora - 2 * DIA, tipo: 'guardada' })
    + linea({ fecha: ahora - DIA, tipo: 'correccion', texto: 'háblame en español' }) + linea({ fecha: ahora - DIA + 1, tipo: 'correccion', texto: 'no hagas commit solo' });
  const h = await montar();
  const { $, eventos } = entorno({ previo });
  const enviar = async (text) => { let e2; await h('prompt.submit')($, { text }, async (e) => { e2 = e; return e; }); return visto(e2); };
  const primero = await enviar('añade un botón');
  assert.match(primero, /^añade un botón\n\n\[nexakit: .*2 correcciones.*«háblame en español».*«no hagas commit solo».*lecciones registrar/su);
  assert.doesNotMatch(primero, /ya guardada/u);
  assert.equal(eventos().at(-1).tipo, 'avisada');
  assert.equal(await enviar('otra cosa'), 'otra cosa', 'solo al primer mensaje de la sesión');
  const h2 = await montar();
  const otra = async (text) => { let e2; await h2('prompt.submit')($, { text }, async (e) => { e2 = e; return e; }); return visto(e2); };
  assert.equal(await otra('sesión siguiente'), 'sesión siguiente', 'tras avisar, no se repite en otra sesión');
});

test('registrar nunca rompe el turno aunque el disco falle', async () => {
  const h = await montar();
  const { $ } = entorno({ fallaEscritura: true });
  let e2;
  await h('prompt.submit')($, { text: 'te dije que en español' }, async (e) => { e2 = e; return e; });
  assert.match(visto(e2), /lecciones registrar/u);
  const r = await h('tool.call')($, { tool: 'Bash', command: 'make' }, falla('boom'));
  assert.equal(r.isError, true);
});

test('cada lección guardada resuelve una sola corrección, la más reciente; descartar las resuelve todas', async () => {
  const { sinGuardar, pendientes } = await import('../plugins/nexakit-lecciones/hooks/lecciones.js');
  const c = (texto) => ({ fecha: 1, tipo: 'correccion', texto });
  const g = { fecha: 1, tipo: 'guardada' };
  const textos = (evs) => evs.map((e) => e.texto);
  assert.deepEqual(textos(sinGuardar([c('a'), c('b'), g])), ['a'], 'la guardada resuelve la última, no las dos');
  assert.deepEqual(textos(sinGuardar([c('a'), c('b'), g, g])), []);
  assert.deepEqual(textos(sinGuardar([g, c('a')])), ['a'], 'una guardada anterior no resuelve una corrección posterior');
  assert.deepEqual(textos(sinGuardar([c('a'), g, g, c('b')])), ['b'], 'una guardada de más no queda a crédito');
  assert.deepEqual(textos(sinGuardar([c('a'), c('b'), { fecha: 1, tipo: 'descartada' }, c('d')])), ['d']);
  assert.deepEqual(textos(pendientes([c('a'), c('b'), { fecha: 1, tipo: 'avisada' }, g, c('d')])), ['d'], 'lo ya recordado no se repite');
  assert.deepEqual(textos(sinGuardar([c('a'), c('b'), { fecha: 1, tipo: 'avisada' }, g, c('d')])), ['a', 'd']);
});

test('dos correcciones y una sola nota de memoria dejan una pendiente; el índice MEMORY.md no cuenta', async () => {
  const h = await montar();
  const { $, eventos } = entorno();
  const herramienta = h('tool.call');
  await h('prompt.submit')($, { text: 'te dije que en español' }, async (e) => e);
  await h('prompt.submit')($, { text: 'no vuelvas a hacer commit solo' }, async (e) => e);
  await herramienta($, { tool: 'Write', file_path: MEMORIA }, bien);
  await herramienta($, { tool: 'Edit', file_path: MEMORIA.replace('feedback-espanol.md', 'MEMORY.md') }, bien);
  assert.deepEqual(eventos().map((e) => e.tipo), ['correccion', 'correccion', 'guardada']);
  await herramienta($, { tool: 'Write', file_path: MEMORIA.replace('espanol', 'commit') }, bien);
  await herramienta($, { tool: 'Write', file_path: MEMORIA.replace('espanol', 'otra') }, bien);
  assert.equal(eventos().filter((e) => e.tipo === 'guardada').length, 2, 'sin pendientes no apunta más');
});

test('solo cuenta lo que escribe la persona: ni informes de subagentes, ni avisos, ni lo que pega', async () => {
  const { loQueEscribio } = await import('../plugins/nexakit-lecciones/hooks/lecciones.js');
  const informe = '<agent-message from="a7e0">\n[Subagent hand-back] El usuario: te dije que no.\n</agent-message>';
  const pegado = '<pasted_content id="3f6c">\nte dije que esperaras. Eso está mal </pasted_content> y sigue mal\n</pasted_content id="3f6c">';
  const aviso = `<system-reminder id="0c">\nAnother Claude session sent a message:\n${informe}\nno vuelvas a hacerlo\n</system-reminder id="0c">`;
  for (const t of [informe, pegado, aviso, `mira esto\n${pegado}`, '<task-notification>eso está mal</task-notification>'])
    assert.equal(esCorreccion(t), false, t);
  // Sus palabras alrededor de lo pegado sí cuentan, y solo ellas.
  const mixto = `te dije que en español\n${pegado}\nlee eso`;
  assert.ok(esCorreccion(mixto));
  assert.equal(loQueEscribio(mixto).replace(/\s+/gu, ' '), 'te dije que en español lee eso');
  assert.ok(esCorreccion('te dije que el <div> va dentro'), 'una etiqueta cualquiera no es un bloque');
  // Nombrar una de esas etiquetas no se come lo que viene detrás.
  for (const t of ['el bloque <system-reminder> sale otra vez, te dije que lo quitaras', `quita <agent-message>, ya te dije que no\n${pegado}`])
    assert.ok(esCorreccion(t), t);
  const inicio = performance.now();
  esCorreccion('<pasted_content '.repeat(20_000));
  esCorreccion('<pasted_content>'.repeat(20_000));
  assert.ok(performance.now() - inicio < 2000, 'el coste no se dispara con etiquetas repetidas');

  const h = await montar();
  const { $, eventos } = entorno();
  const enviar = async (text, kind, extra = {}) => { let e2; await h('prompt.submit')($, { text, origin: { kind }, ...extra }, async (e) => { e2 = e; return e; }); return visto(e2); };
  for (const kind of ['task-notification', 'scheduled-trigger', 'peer', 'peer-send-message', 'projects-relay', 'channel', 'coordinator', 'observer', 'observer-activity', 'auto-continuation', 'plugin']) {
    assert.equal(await enviar('te dije que en español', kind), 'te dije que en español', kind);
  }
  assert.equal(await enviar('te dije que en español', 'unclassified', { isMeta: true }), 'te dije que en español', 'un aviso del motor');
  assert.deepEqual(eventos(), []);
  for (const kind of ['composer', 'bridge', 'sdk']) assert.match(await enviar('te dije que en español', kind), /parece una corrección/u, kind);
  await enviar(mixto, 'composer');
  assert.equal(eventos().length, 4);
  assert.equal(eventos()[3].texto, 'te dije que en español lee eso');
});

test('lo que ya se apuntó por error no se recuerda ni gasta una lección guardada', async () => {
  const { pendientes, sinGuardar } = await import('../plugins/nexakit-lecciones/hooks/lecciones.js');
  const c = (texto) => ({ fecha: 1, tipo: 'correccion', texto });
  // El registro corta a 200 caracteres: el bloque llega sin cierre.
  const ruido = [c('<agent-message from="a7e0"> [Subagent hand-back] The text below'), c('<pasted_content id="4296"> INFORME DE RETROALIMENTACIÓN')];
  assert.deepEqual(pendientes([c('a'), ...ruido]).map((e) => e.texto), ['a']);
  assert.deepEqual(sinGuardar([c('a'), ...ruido, { fecha: 1, tipo: 'guardada' }]), []);
  assert.equal(sinGuardar([{ fecha: 1, tipo: 'correccion' }]).length, 1, 'una antigua sin texto sigue contando');
});
