import { describe, expect, test } from 'claude-code/testing';
import { avisoFinal, compruebaAlgo, daPorHechoSinComprobar, pendientesDe } from '../hooks/cierre.js';
import {
  carpetasDelHilo, claveDeProyecto, comoQuedo, conArchivo, conPeticion, conRespuesta, hiloNuevo, leerHilo, peticionDe, preguntaFinal, resumenAlVolver,
  sobrantes, tocaEsteProyecto,
} from '../hooks/hilo.js';

const AHORA = new Date(2026, 11, 26, 18, 0).getTime();
const MIN = 60_000, DIA = 24 * 60 * MIN;
const PROYECTO = '/casa/web';
const guardadoDe = (sesion: string, extra: any = {}) => ({
  ...conRespuesta(conPeticion(hiloNuevo(sesion, PROYECTO, AHORA - 3 * 60 * MIN), 'añade el buscador'), 'El buscador ya funciona.'), rama: 'feat/buscador', ...extra,
});

/** Una sesión con disco en memoria. En Windows el motor completa la ruta con la unidad y barras invertidas. */
const montar = async ($: any, on: any, { previos = {}, preferencias, isInteractive = true, id = 's-nueva', canal = 'no-channel', windows = false }: any = {}) => {
  const clave = (ruta: string) => String(ruta).replaceAll('\\', '/').replace(/^[A-Za-z]:/u, '');
  const dir = `/casa/.nexakit/hilo/${claveDeProyecto(PROYECTO)}`;
  const archivos: Record<string, { texto: string; fecha: number }> = {};
  for (const [nombre, h] of Object.entries<any>(previos)) archivos[`${dir}/${nombre}`] = { texto: typeof h === 'string' ? h : JSON.stringify(h), fecha: h.fecha ?? AHORA };
  if (preferencias) archivos['/casa/.nexakit/preferencias.json'] = { texto: JSON.stringify(preferencias), fecha: 0 };
  const s: any = { archivos, dir, lineas: [], avisos: [], ordenes: [], notas: [], id, ahora: AHORA };
  s.hilo = () => (archivos[`${dir}/${s.id}.json`] ? JSON.parse(archivos[`${dir}/${s.id}.json`]!.texto) : null);
  const falta = () => { throw new Error('ENOENT'); };
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }));
  on('session.end', () => ({ sessionId: s.id }));
  on('session.id', () => ({ value: s.id }));
  on('session.cwd', () => ({ value: PROYECTO }));
  on('session.root', () => ({ value: PROYECTO }));
  on('session.repo', () => ({ value: { root: PROYECTO, remote: null, internal: false, name: null } }));
  on('session.redact', (_: any, e: any) => ({ value: e.text.replaceAll('sk-123456', '[REDACTED]') }));
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [] } }));
  on('clock.now', () => ({ value: s.ahora }));
  on('env.get', (_: any, e: any) => ({ value: (windows ? { USERPROFILE: '/casa' } : { HOME: '/casa' } as any)[e.name] }));
  on('fs.exists', (_: any, e: any) => ({ value: clave(e.path) in archivos }));
  on('fs.stat', (_: any, e: any) => { const a = archivos[clave(e.path)] ?? falta(); return { value: { kind: 'file', size: a.texto.length, mtimeMs: a.fecha, isLink: false, version: 1 } }; });
  on('fs.read', (_: any, e: any) => ({ value: (archivos[clave(e.path)] ?? falta()).texto }));
  on('fs.write', (_: any, e: any) => { archivos[clave(e.path)] = { texto: e.text ?? e.content ?? e.data, fecha: s.ahora }; return { value: undefined }; });
  on('fs.rename', (_: any, e: any) => { archivos[clave(e.to)] = archivos[clave(e.from)]!; delete archivos[clave(e.from)]; return { value: undefined }; });
  on('fs.remove', (_: any, e: any) => { delete archivos[clave(e.path)]; return { value: undefined }; });
  on('fs.list', (_: any, e: any) => ({
    value: Object.entries(archivos).filter(([r]) => r.startsWith(`${clave(e.path)}/`)).map(([r, a]) => ({ name: r.split('/').at(-1)!, kind: 'file', size: a.texto.length, mtimeMs: a.fecha, isLink: false })),
  }));
  on('ui.log', (_: any, e: any) => { s.lineas.push(e.text); return { value: undefined }; });
  on('ui.toast', () => ({ value: undefined }));
  on('ui.status', () => ({ value: undefined }));
  on('ui.notify', (_: any, e: any) => { s.avisos.push(e.text); return { value: canal === 'ghostty' ? { isSent: true, channel: canal } : { isSent: false, reason: canal } }; });
  on('process.run', (_: any, e: any) => { s.ordenes.push([...e.argv]); return { value: { exitCode: 0, stdout: 'feat/nueva\n', stderr: '' } }; });
  on('prompt.submit', (_: any, e: any) => { s.notas = [...(e.context ?? [])]; return { text: e.text }; });
  on('tool.call', (_: any, e: any) => (e.command === 'falla' ? { result: 'x', text: 'x', isError: true } : { result: 'ok', text: 'ok' }));
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }));
  on('classic.Stop', () => ({}));
  s.calma = () => new Promise((r) => setTimeout(r, 40));
  s.pide = async (text: string, mas: any = {}) => { await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, ...mas }); await s.calma(); };
  s.edita = async (file_path: string) => { await $.tool.call({ tool: 'Edit', file_path, old_string: 'a', new_string: 'b' }); await s.calma(); };
  s.para = (texto: string, mas: any = {}) => $.classic.Stop({ stop_hook_active: false, last_assistant_message: texto, background_tasks: [], ...mas });
  s.acaba = async (answer: string, reason = 'answer') => { await $.turn.complete({ reason, answer, durationMs: 5, isAborted: reason === 'aborted', turnId: 't' }); await s.calma(); };
  await $.session.start({ surface: 'terminal', isInteractive, cwd: PROYECTO });
  await s.calma();
  return s;
};

describe('nexakit-sesion · el hilo', () => {
  test('guarda lo que pide la persona, lo que se toca y cómo acaba, sin claves', async ($, on) => {
    const s = await montar($, on);
    await s.pide('conecta la api con sk-123456 y la contraseña es hunter2, porfa');
    expect(s.hilo().fin).toBe('marcha');
    await s.edita(`${PROYECTO}/src/api.js`);
    await s.acaba('Conectada. ¿La publico?');
    const h = s.hilo();
    expect(h.peticiones).toEqual(['conecta la api con [REDACTED] y la contraseña es ***, porfa']);
    expect(h.archivos).toEqual(['src/api.js']);
    expect(h.respuesta).toBe('Conectada. ¿La publico?');
    expect(h.fin).toBe('respuesta');
    expect(h.rama).toBe('feat/nueva');
    expect(Object.keys(s.archivos)).toEqual([`${s.dir}/s-nueva.json`]);
  });

  test('una clave dicha una vez se tapa en todo lo que se guarda después', async ($, on) => {
    on('session.compact', () => ({ messages: [{ role: 'user', text: 'Resumen: usa «perrito99» para entrar.', toolUses: [] }] }));
    const s = await montar($, on);
    await s.pide('mi contraseña es perrito99. entra con ella');
    await s.acaba('Entré con `perrito99`.');
    expect(s.hilo().respuesta).toBe('Entré con `***`.');
    await $.session.compact({ trigger: 'auto', messages: [] });
    await s.calma();
    expect(JSON.stringify(s.hilo())).not.toContain('perrito99');
  });

  test('no guarda avisos automáticos ni nada de una ejecución sin persona', async ($, on) => {
    const s = await montar($, on);
    await s.pide('una tarea en segundo plano terminó', { origin: { kind: 'task-notification' } });
    await s.acaba('Visto.');
    expect(s.hilo()).toBe(null);
  });

  test('sin persona delante no guarda ni enseña nada', async ($, on) => {
    const s = await montar($, on, { isInteractive: false, previos: { 's-vieja.json': guardadoDe('s-vieja') } });
    await s.pide('revisa esto');
    expect(s.hilo()).toBe(null);
    expect(s.lineas).toHaveLength(0);
    expect(s.notas).toHaveLength(0);
  });

  test('al volver enseña tres líneas y le pasa el hilo a Claude una sola vez', async ($, on) => {
    const s = await montar($, on, { previos: { 's-vieja.json': guardadoDe('s-vieja') } });
    expect(s.lineas).toEqual(['Última sesión aquí: hoy 15:00 · rama feat/buscador', 'Pediste: «añade el buscador»', 'Lo último que te dijo: El buscador ya funciona.']);
    await s.pide('sigue');
    expect(s.notas).toHaveLength(1);
    expect(s.notas[0]).toContain('«añade el buscador»');
    expect(s.notas[0]).toContain('no autorizan nada nuevo');
    expect(s.notas[0]).toContain('s-vieja.json');
    await s.pide('y ahora esto');
    expect(s.notas).toHaveLength(0);
    expect(s.hilo().peticiones).toEqual(['sigue', 'y ahora esto']);
  });

  test('una sesión retomada sigue con su propio hilo', async ($, on) => {
    const s = await montar($, on, { id: 's-vieja', previos: { 's-vieja.json': guardadoDe('s-vieja'), 'otra.json': guardadoDe('otra') } });
    expect(s.lineas).toHaveLength(0);
    await s.pide('sigue');
    expect(s.notas).toHaveLength(0);
    expect(s.hilo().peticiones).toEqual(['añade el buscador', 'sigue']);
  });

  test('tras /clear empieza de cero y no arrastra la nota', async ($, on) => {
    const s = await montar($, on, { previos: { 's-vieja.json': guardadoDe('s-vieja') } });
    await $.session.end({ reason: 'clear' });
    s.id = 's-limpia';
    await s.pide('otra cosa');
    expect(s.notas).toHaveLength(0);
    expect(s.hilo().peticiones).toEqual(['otra cosa']);
  });

  test('apagado no guarda, ni enseña, ni le pasa nada', async ($, on) => {
    const s = await montar($, on, { preferencias: { hilo: false }, previos: { 's-vieja.json': guardadoDe('s-vieja') } });
    await s.pide('sigue');
    expect([s.lineas.length, s.notas.length, s.hilo()]).toEqual([0, 0, null]);
  });

  test('un archivo roto o de otra versión no molesta, y lo de hace más de un mes se borra', async ($, on) => {
    const s = await montar($, on, { previos: { 'roto.json': '{', 'raro.json': { version: 9 }, 'viejo.json': guardadoDe('viejo', { fecha: AHORA - 31 * DIA }) } });
    expect(s.lineas).toHaveLength(0);
    expect(Object.keys(s.archivos).map((r) => r.split('/').at(-1)).sort()).toEqual(['raro.json', 'roto.json']);
  });

  const RESUMEN = [{ role: 'user', text: 'Resumen: se conectó la api.', toolUses: [] }, { role: 'assistant', text: 'sigo', toolUses: [] }];
  test('al compactar, Claude recupera las peticiones literales justo después del resumen', async ($, on) => {
    const instrucciones: string[] = [];
    let devuelve: any = RESUMEN;
    on('session.compact', (_: any, e: any) => { instrucciones.push(e.instructions ?? ''); return { messages: devuelve }; });
    const s = await montar($, on);
    await s.pide('conecta la api');
    await s.pide('y no toques el diseño');
    const previa = await $.session.compact({ trigger: 'precompute', messages: RESUMEN });
    expect(previa.messages).toHaveLength(3);
    expect(s.hilo().resumen).toBe('');
    // El resumen preparado vuelve con su nota vieja: se cambia por la nueva, no se repite.
    devuelve = previa.messages;
    await s.pide('y sube el cambio');
    const r = await $.session.compact({ trigger: 'auto', messages: RESUMEN });
    await s.calma();
    expect(r.messages.map((m: any) => m.role)).toEqual(['user', 'user', 'assistant']);
    expect(r.messages[1].text).toContain('- «conecta la api»\n- «y no toques el diseño»\n- «y sube el cambio»');
    expect(s.hilo().resumen).toBe('Resumen: se conectó la api.');
    expect(instrucciones.every((i) => i.length > 0)).toBe(true);
  });
});

describe('nexakit-sesion · freno al «ya está»', () => {
  test('pide comprobar una vez si se da por hecho código que nadie ejecutó', async ($, on) => {
    const s = await montar($, on);
    await s.pide('arregla el total');
    await s.edita(`${PROYECTO}/src/total.js`);
    expect((await s.para('Listo, el total ya funciona.')).block).toContain('total.js');
    expect((await s.para('Listo, el total ya funciona.')).block).toBe(undefined);
  });

  test('calla si se ejecutó algo después, si se reconoce, si hay trabajo en marcha o si solo cambió texto', async ($, on) => {
    const s = await montar($, on);
    const caso = async (previo: () => Promise<any>, texto: string, mas: any = {}) => {
      await s.pide('arregla el total');
      await previo();
      return (await s.para(texto, mas)).block;
    };
    const codigo = () => s.edita(`${PROYECTO}/src/total.js`);
    expect(await caso(async () => { await codigo(); await $.tool.call({ tool: 'Bash', command: 'npm test' }); }, 'Listo.')).toBe(undefined);
    expect(await caso(codigo, 'Listo, pero no lo he probado.')).toBe(undefined);
    expect(await caso(codigo, 'Listo.', { stop_hook_active: true })).toBe(undefined);
    expect(await caso(codigo, 'Listo.', { background_tasks: [{ id: '1', type: 'shell', status: 'running', description: '', command: 'npm test' }] })).toBe(undefined);
    expect(await caso(() => s.edita(`${PROYECTO}/README.md`), 'Listo.')).toBe(undefined);
    expect(await caso(async () => { await $.tool.call({ tool: 'Bash', command: 'npm test' }); await codigo(); }, 'Listo.')).toContain('total.js');
  });

  test('apagado no dice nada', async ($, on) => {
    const s = await montar($, on, { preferencias: { freno: false } });
    await s.pide('arregla el total');
    await s.edita(`${PROYECTO}/src/total.js`);
    expect((await s.para('Listo.')).block).toBe(undefined);
  });
});

describe('nexakit-sesion · aviso al terminar', () => {
  test('avisa solo si la persona lleva rato esperando, y una vez', async ($, on) => {
    const s = await montar($, on, { canal: 'ghostty', windows: true });
    await s.pide('haz algo corto');
    await s.acaba('Hecho.');
    expect(s.avisos).toHaveLength(0);
    await s.pide('haz algo largo');
    s.ahora += 5 * MIN;
    await s.acaba('El informe está listo.');
    await s.acaba('El informe está listo.');
    expect(s.avisos).toEqual(['Ha terminado: El informe está listo.']);
    expect(s.ordenes.some((o: string[]) => o[0] === 'powershell')).toBe(false);
  });

  test('en Windows sin canal de avisos suena; si la persona los apagó, no', async ($, on) => {
    const s = await montar($, on, { windows: true });
    await s.pide('haz algo largo');
    s.ahora += 5 * MIN;
    await s.acaba('El informe está listo.');
    expect(s.ordenes.filter((o: string[]) => o[0] === 'powershell')).toHaveLength(1);
  });

  test('con los avisos apagados en Claude Code no suena nada', async ($, on) => {
    const s = await montar($, on, { windows: true, canal: 'disabled' });
    await s.pide('haz algo largo');
    s.ahora += 5 * MIN;
    await s.acaba('El informe está listo.');
    expect(s.ordenes.filter((o: string[]) => o[0] === 'powershell')).toHaveLength(0);
  });
});

describe('nexakit-sesion · piezas del hilo', () => {
  test('una petición son las palabras de la persona', () => {
    expect(peticionDe('mira esto:\n```\nlog\n```\ny arréglalo')).toBe('mira esto: y arréglalo');
    expect(peticionDe('<pasted_content id="a">x</pasted_content id="a"> resume eso')).toBe('resume eso');
    expect(peticionDe('/model opus')).toBe('');
    expect(peticionDe('/director añade un buscador con filtros')).toBe('/director añade un buscador con filtros');
    expect(peticionDe('a'.repeat(900))).toHaveLength(600);
  });

  test('al pasar del tope conserva la primera petición', () => {
    let h = hiloNuevo('s', PROYECTO, 0);
    for (let i = 0; i < 60; i += 1) h = conPeticion(h, `p${i}`);
    expect(h.peticiones).toHaveLength(40);
    expect([h.peticiones[0], h.peticiones[1], h.peticiones.at(-1)]).toEqual(['p0', 'p21', 'p59']);
  });

  test('un archivo guardado se lee igual y uno manipulado se rechaza', () => {
    const h = guardadoDe('s1');
    expect(leerHilo(JSON.stringify(h))).toEqual(h);
    for (const malo of ['', '[]', JSON.stringify({ ...h, sesion: '../x' }), JSON.stringify({ ...h, fecha: 'ayer' })]) expect(leerHilo(malo)).toBe(null);
  });

  test('la misma carpeta da la misma clave en Windows aunque cambien las barras o las mayúsculas', () => {
    expect(claveDeProyecto('C:\\Web\\Tienda\\')).toBe(claveDeProyecto('c:/web/tienda'));
    expect(claveDeProyecto('/a/Web')).not.toBe(claveDeProyecto('/a/web'));
  });

  test('busca hasta dos carpetas más arriba, sin llegar a la personal', () => {
    expect(carpetasDelHilo('J:\\trabajo\\nexa\\kit', 'C:\\Users\\ana')).toEqual(['J:/trabajo/nexa/kit', 'J:/trabajo/nexa', 'J:/trabajo']);
    expect(carpetasDelHilo('/home/ana/web', '/home/ana')).toEqual(['/home/ana/web']);
    const arriba = conArchivo(hiloNuevo('s', 'J:/trabajo/nexa', 0), 'J:\\trabajo\\nexa\\kit\\src\\a.js');
    expect(tocaEsteProyecto(arriba, 'J:\\trabajo\\nexa\\kit')).toBe(true);
    expect(tocaEsteProyecto(arriba, 'J:\\trabajo\\nexa\\otro')).toBe(false);
  });

  test('cómo quedó: a medias, abierta en otra ventana, parada, con error o con una pregunta', () => {
    const h = guardadoDe('s');
    expect(comoQuedo({ ...h, fin: 'marcha' }, AHORA)).toContain('a medias');
    expect(comoQuedo({ ...h, fin: 'marcha', fecha: AHORA - MIN }, AHORA)).toContain('otra ventana');
    expect(comoQuedo({ ...h, fin: 'parado' }, AHORA)).toContain('Paraste');
    expect(comoQuedo({ ...h, fin: 'error' }, AHORA)).toContain('error');
    expect(comoQuedo(conRespuesta(h, 'Hecho todo.\n\n¿Lo **publico** ya?'), AHORA)).toBe('Espera tu respuesta: ¿Lo publico ya?');
    expect(resumenAlVolver({ ...h, rama: null, fecha: AHORA - DIA }, AHORA)[0]).toBe('Última sesión aquí: ayer 18:00');
    expect(preguntaFinal('Quedó así. Do you want me to push it?')).toBe('Do you want me to push it?');
  });

  test('se quitan los de más de un mes y los que pasan de veinte', () => {
    const lista = Array.from({ length: 25 }, (_, i) => ({ nombre: `${i}`, fecha: AHORA - i * 2 * DIA }));
    expect(sobrantes(lista, AHORA)).toEqual(lista.slice(16).map((a) => a.nombre));
    expect(sobrantes(Array.from({ length: 22 }, (_, i) => ({ nombre: `${i}`, fecha: AHORA })), AHORA)).toEqual(['20', '21']);
  });

  test('qué cuenta como comprobar y como darlo por hecho', () => {
    for (const command of ['npm test', 'node a.js', 'cd x && pytest -q', 'cargo build', 'curl localhost:3000']) expect(compruebaAlgo({ tool: 'Bash', command })).toBe(true);
    for (const command of ['git status', 'ls src', 'cat package.json', 'grep -n x node.js']) expect(compruebaAlgo({ tool: 'Bash', command })).toBe(false);
    for (const t of ['Listo.', 'Ya está corregido.', 'Fixed the bug.']) expect(daPorHechoSinComprobar(t)).toBe(true);
    for (const t of ['Voy por la mitad.', 'Listo, sin comprobar.', 'Listo. ¿Lo pruebo?', 'Done, but I have not run the tests.', 'Falta probarlo; lo demás está listo.']) expect(daPorHechoSinComprobar(t)).toBe(false);
  });

  test('un servidor de desarrollo no cuenta como trabajo pendiente', () => {
    expect(pendientesDe([{ type: 'shell', command: 'npm run dev' }, { type: 'monitor' }] as any)).toBe(0);
    expect(pendientesDe([{ type: 'shell', command: 'npm test' }, { type: 'subagent' }] as any)).toBe(2);
    expect(avisoFinal({ reason: 'answer', answer: 'Lanzado.', esperaMs: 9e6, enSegundoPlano: 1 })).toBe(null);
  });
});
