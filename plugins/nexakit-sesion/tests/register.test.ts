import { describe, expect, test } from 'claude-code/testing';
import { avisoDeContexto, mensajeDeAviso } from '../hooks/aviso.js';
import { pareceTareaGrande } from '../hooks/tarea.js';

describe('nexakit-sesion · lógica', () => {
  test('los umbrales avisan al 60 % y al 80 %, y nunca sin dato', () => {
    expect(avisoDeContexto(0)).toBe(0);
    expect(avisoDeContexto(59.9)).toBe(0);
    expect(avisoDeContexto(60)).toBe(1);
    expect(avisoDeContexto(79.9)).toBe(1);
    expect(avisoDeContexto(80)).toBe(2);
    expect(avisoDeContexto(100)).toBe(2);
    expect(avisoDeContexto(undefined)).toBe(0);
    expect(avisoDeContexto(Number.NaN)).toBe(0);
  });


  test('cada aviso dice el porcentaje, propone el traspaso y no promete cerrar nada', () => {
    const uno = mensajeDeAviso(1, 62.2);
    const dos = mensajeDeAviso(2, 83.7);
    expect(uno).toContain('62 %');
    expect(dos).toContain('84 %');
    for (const texto of [uno, dos]) {
      expect(texto).toContain('traspaso');
      expect(texto).toContain('sesión nueva');
    }
    expect(mensajeDeAviso(0, 10)).toBeUndefined();
  });
});

describe('nexakit-sesion · en la sesión', () => {
  const montar = async ($: any, on: any, porcentajes: number[]) => {
    const estados: (string | undefined)[] = [];
    const avisos: string[] = [];
    let turno = 0;
    on('session.start', (_: any, e: any) => ({ cwd: e.cwd }));
    on('turn.complete', () => ({ text: 'listo' }));
    on('session.end', () => ({ sessionId: 's1' }));
    on('clock.now', () => ({ value: 0 }));
    on('fs.write', () => ({ value: undefined }));
    on('session.usage', () => ({
      value: { startedAt: 0, context: { window: 1000000, percent: porcentajes[Math.min(turno, porcentajes.length - 1)] }, rateLimits: [] },
    }));
    on('ui.status', (_: any, e: any) => {
      estados.push(e.text);
      return { value: undefined };
    });
    on('ui.toast', (_: any, e: any) => {
      avisos.push(e.text);
      return { value: undefined };
    });
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/prueba' });
    const terminar = async () => {
      await $.turn.complete({ reason: 'answer', answer: 'ok', durationMs: 5, isAborted: false, turnId: `t${turno}` });
      turno += 1;
    };
    return { estados, avisos, terminar };
  };

  test('avisa una sola vez por umbral y vuelve a avisar si el contexto baja y vuelve a subir', async ($, on) => {
    const { estados, avisos, terminar } = await montar($, on, [30, 61, 65, 82, 85, 20, 70]);
    await terminar(); // 30
    expect(avisos).toHaveLength(0);
    await terminar(); // 61 -> primer aviso
    expect(avisos).toHaveLength(1);
    await terminar(); // 65 -> sin repetir
    expect(avisos).toHaveLength(1);
    await terminar(); // 82 -> aviso urgente
    expect(avisos).toHaveLength(2);
    expect(avisos[1]).toContain('82 %');
    await terminar(); // 85 -> sin repetir
    expect(avisos).toHaveLength(2);
    await terminar(); // 20 -> tras compactar o limpiar
    await terminar(); // 70 -> vuelve a avisar
    expect(avisos).toHaveLength(3);
    expect(estados.filter((texto) => texto !== undefined)).toHaveLength(0);
  });

  test('al terminar la sesión limpia la línea de estado de versiones anteriores', async ($, on) => {
    const { estados } = await montar($, on, [10]);
    await $.session.end({ reason: 'exit' });
    expect(estados.at(-1)).toBeUndefined();
  });
});

describe('nexakit-sesion · encargos de varias piezas', () => {
  const GRANDE = 'crea un módulo de citas con calendario, recordatorios por correo y exportación a CSV, y añade sus pruebas';

  test('reconoce los encargos con varias partes', () => {
    for (const texto of [
      GRANDE,
      'necesito que agregues esto a la app:\n1. login con google\n2. pantalla de perfil\n3. cerrar sesión en todos los equipos',
      'hazlo todo entonces porque voy de salida, déjalo terminado y luego lo miramos en la noche',
      'quiero que implementes la búsqueda, crees los filtros por fecha, conectes el buscador y agregues las pruebas de todo',
    ]) expect(pareceTareaGrande(texto)).toBe(true);
  });

  test('calla con preguntas, cambios pequeños, confirmaciones, órdenes y lo pegado', () => {
    for (const texto of [
      '', 'hazlo', 'sí, dale', 'arregla el botón de guardar',
      '¿cómo harías para crear un sistema de citas con calendario, recordatorios, correo y pruebas?',
      `/director ${GRANDE}`,
      `oye, ¿qué harías tú si ${GRANDE}? explícame las opciones antes`,
      `cómo puedo hacer que ${GRANDE}, gracias`,
      `me salió esto en el log\n\`\`\`\n${GRANDE}\n\`\`\``,
      `me escribieron «${GRANDE}» y no entiendo nada`,
      `solo dime cómo quedaría si ${GRANDE}`,
      `${GRANDE}, pero sin subagentes`,
      `mira este mensaje que me llegó y dime qué te parece: <pasted_content id="a1">${GRANDE}</pasted_content id="a1">`,
      'el sistema falla al guardar, sale un error, la pantalla queda en blanco y no sé por qué pasa',
      `sube los cambios a la rama y abre el pr cuando termines las pruebas\n\n[nexakit: nota. ${GRANDE}]`,
    ]) expect(pareceTareaGrande(texto)).toBe(false);
  });

  const enviar = async ($: any, on: any, entrada: any, percent = 10) => {
    const visto = { texto: '', notas: '' };
    on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [{ kind: 'five_hour', percentUsed: percent }] } }));
    on('prompt.submit', (_: any, e: any) => { visto.texto = e.text; visto.notas = (e.context ?? []).join('\n'); return { text: e.text }; });
    await $.prompt.submit({ origin: { kind: 'composer' }, ...entrada });
    return visto;
  };

  test('la nota del director le llega a Claude sin cambiar el mensaje que ve la persona', async ($, on) => {
    const visto = await enviar($, on, { text: GRANDE });
    expect(visto.texto).toBe(GRANDE);
    expect(visto.notas).toContain('skill director');
  });

  test('no la añade a un aviso automático', async ($, on) => {
    expect(await enviar($, on, { text: GRANDE, origin: { kind: 'task-notification' } })).toEqual({ texto: GRANDE, notas: '' });
  });

  test('convive con la nota de cuota', async ($, on) => {
    const visto = await enviar($, on, { text: GRANDE }, 91);
    expect(visto.notas).toContain('skill director');
    expect(visto.notas).toContain('cuota de 5 h al 91 %');
  });
});

describe('nexakit-sesion · actualización al abrir', () => {
  const abrir = async ($: any, on: any, { preferencias, isInteractive = true, windows = false }: any) => {
    const ordenes: string[][] = [], avisos: string[] = [], guardado: any = {};
    const archivos: any = {
      '/casa/.nexakit/preferencias.json': JSON.stringify(preferencias),
      '/casa/.nexakit/actualizacion.json': JSON.stringify({ version: '0.17.0' }),
    };
    // En Windows el motor completa la ruta con la unidad y barras invertidas.
    const clave = (ruta: string) => String(ruta).replaceAll('\\', '/').replace(/^[A-Za-z]:/u, '');
    on('session.start', (_: any, e: any) => ({ cwd: e.cwd }));
    on('env.get', (_: any, e: any) => ({ value: (windows ? { USERPROFILE: '/casa' } : { HOME: '/casa' } as any)[e.name] }));
    on('fs.exists', (_: any, e: any) => ({ value: clave(e.path) in archivos }));
    on('fs.read', (_: any, e: any) => ({ value: archivos[clave(e.path)] }));
    on('store.get', (_: any, e: any) => ({ value: guardado[e.key] }));
    on('store.set', (_: any, e: any) => { guardado[e.key] = e.value; return { value: undefined }; });
    on('ui.toast', (_: any, e: any) => { avisos.push(e.text); return { value: undefined }; });
    on('process.run', (_: any, e: any) => { ordenes.push([...e.argv]); return { value: { exitCode: 0, stdout: '', stderr: '' } }; });
    const una = async () => {
      await $.session.start({ surface: 'terminal', isInteractive, cwd: '/prueba' });
      await new Promise((r) => setTimeout(r, 50));
    };
    await una();
    return { ordenes, avisos, una };
  };

  test('activada, lanza la orden y avisa una sola vez de la versión nueva', async ($, on) => {
    const { ordenes, avisos, una } = await abrir($, on, { preferencias: { actualizar: true } });
    expect(ordenes).toEqual([['/casa/.nexakit/nexakit', 'actualizar', '--auto']]);
    expect(avisos).toEqual(['nexakit se actualizó a la 0.17.0.']);
    await una();
    expect(ordenes).toHaveLength(2);
    expect(avisos).toHaveLength(1);
  });

  test('en Windows llama a node, sin pasar por el .cmd', async ($, on) => {
    const { ordenes } = await abrir($, on, { preferencias: { actualizar: true }, windows: true });
    expect(ordenes[0]).toEqual(['node', '/casa/.nexakit/actual/bin/nexakit.js', 'actualizar', '--auto']);
  });

  test('sin activarla, o sin una persona delante, no lanza nada', async ($, on) => {
    const { ordenes, avisos } = await abrir($, on, { preferencias: { ahorro: true } });
    expect(ordenes).toHaveLength(0);
    expect(avisos).toHaveLength(0);
  });

  test('una ejecución sin persona no actualiza', async ($, on) => {
    const { ordenes } = await abrir($, on, { preferencias: { actualizar: true }, isInteractive: false });
    expect(ordenes).toHaveLength(0);
  });
});
