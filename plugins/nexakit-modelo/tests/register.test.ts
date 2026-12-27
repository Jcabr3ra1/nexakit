import { describe, expect, mock, test } from 'claude-code/testing';

describe('nexakit-modelo API', () => {
  test('registers the recommendation tool and reads the session model without a model call', async ($, on) => {
    const tools: string[] = [];
    const statuses: string[] = [];
    on('session.start', ($, e) => ({ cwd: e.cwd }));
    on('session.model', () => ({ value: 'haiku' }));
    on('tool.register', ($, e) => {
      tools.push(e.name);
      return { value: { tool: e.name } };
    });
    on('ui.status', ($, e) => {
      statuses.push(e.text ?? '');
      return { value: undefined };
    });
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/test' });
    expect(tools).toContain('nexakit_recomendacion');
    expect(statuses).toHaveLength(0);
  });

  test('la fila de un agente lleva su actividad, su modelo y sus tokens; las de otros tipos quedan como estaban', async ($, on) => {
    on('session.start', ($, e) => ({ cwd: e.cwd }));
    on('session.model', () => ({ value: 'claude-opus-5-5' }));
    on('tool.register', ($, e) => ({ value: { tool: e.name } }));
    on('ui.render', { component: 'AgentRow' }, ($, e) => { const { Text } = $.ui.resolve(e); return h(Text, {}, 'fila del motor'); });
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/test' });
    const props = {
      id: 'a1', kind: 'local_agent', type: 'niveles:revisor-de-calidad', status: 'running', taskStatus: 'running', description: 'Revisar', label: 'Revisando candado.ts',
      startTime: 1, cwd: '/test', model: 'claude-opus-5-5', effort: 'high', tokenCount: 1, tokenSamples: [1], hasRow: true, rowIds: ['a1'], columns: 90, isHidden: false,
      usage: [{ model: 'claude-opus-5-5', input_tokens: 1500, output_tokens: 44500, cache_read_input_tokens: 100000, cache_creation_input_tokens: 2000 }],
    };
    const fila = async (extra: object, surface = 'terminal') => JSON.stringify(await $.ui.render({ surface, component: 'AgentRow', requestId: 'a1', props: { ...props, ...extra } } as any));
    const mia = await fila({});
    for (const t of ['revisor-de-calidad', 'Revisando candado.ts', 'Opus 5.5 high · 48k']) expect(mia).toContain(t);
    expect(await fila({ kind: 'in_process_teammate' })).toContain('fila del motor');
    expect(await fila({ body: 'mi estilo' })).toContain('fila del motor');
  });

  // Prepara el motor con un HOME y un sistema de archivos falsos; `lecturas` cuenta las lecturas de activo.json.
  const preparar = ($: any, on: any, { home, archivos }: { home: string | null; archivos: Record<string, string> }) => {
    const lecturas: string[] = [];
    on('session.start', ($: any, e: any) => ({ cwd: e.cwd }));
    on('session.model', () => ({ value: 'claude-opus-5-5' }));
    on('tool.register', ($: any, e: any) => ({ value: { tool: e.name } }));
    on('env.get', ($: any, e: any) => ({ value: e.name === 'HOME' ? (home ?? undefined) : undefined }));
    on('agent.list', () => ({ value: [] }));
    on('session.cwd', () => ({ value: '/test/src' }));
    const reloj = mock.clock(on, { now: Date.now() });
    // En Windows el motor entrega la ruta con su unidad y barras invertidas.
    const clave = (ruta: string) => ruta.replaceAll('\\', '/').replace(/^[A-Za-z]:/u, '');
    on('fs.exists', ($: any, e: any) => ({ value: clave(e.path) in archivos }));
    on('fs.read', ($: any, e: any) => {
      lecturas.push(e.path);
      return { value: archivos[clave(e.path)] };
    });
    return { lecturas, reloj };
  };
  const pintar = async ($: any) => JSON.stringify(await $.ui.render({ surface: 'terminal', component: 'AbovePrompt', requestId: 'r', props: { hasSurvey: false } }));
  const activo = (extra: object = {}) => JSON.stringify({
    pid: 1, id: 'r', repo: 'x', raiz: '/test', actualizado: new Date().toISOString(),
    estaciones: [{ estacion: 'implementar', ia: 'codex', modelo: 'gpt-5.5', esfuerzo: 'high', estado: 'en-curso', tokens: 2500 }], ...extra,
  });

  test('la barra pinta las estaciones externas de la fábrica leídas de activo.json', async ($, on) => {
    preparar($, on, { home: '/h', archivos: { '/h/.nexakit/fabrica/activo.json': activo() } });
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/test' });
    const barra = await pintar($);
    expect(barra).toContain('implementar');
    expect(barra).toContain('codex gpt-5.5 high');
    expect(barra).toContain('2,5k');
  });

  test('un encargo que empieza con la sesión quieta aparece solo, y sin nada en marcha no se redibuja', async ($, on) => {
    const archivos: Record<string, string> = {};
    const { reloj } = preparar($, on, { home: '/h', archivos });
    let redibujos = 0;
    on('ui.invalidate', () => { redibujos += 1; return { value: undefined }; });
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/test' });
    expect(await pintar($)).not.toContain('◇');
    redibujos = 0;
    await reloj.advance(10_000);
    expect(redibujos).toBe(0);
    archivos['/h/.nexakit/fabrica/activo.json'] = activo();
    await reloj.advance(2_000);
    expect(redibujos).toBe(1);
    expect(await pintar($)).toContain('implementar');
    // Lo de otro proyecto no despierta esta barra.
    archivos['/h/.nexakit/fabrica/activo.json'] = activo({ raiz: '/otro' });
    await reloj.advance(2_000);
    expect(await pintar($)).not.toContain('◇');
    redibujos = 0;
    await reloj.advance(10_000);
    expect(redibujos).toBe(0);
  });

  for (const reason of ['clear', 'resume'] as const) {
    test(`tras /${reason} la barra sigue puesta, con sus límites, y un encargo aparece solo`, async ($, on) => {
      const archivos: Record<string, string> = {};
      const { reloj } = preparar($, on, { home: '/h', archivos });
      on('session.end', () => ({ sessionId: 's1' }));
      let contexto = 50;
      on('session.usage', () => ({ value: { context: { percent: contexto, tokens: contexto * 2000 }, rateLimits: [{ kind: 'five_hour', percentUsed: 95 }] } }));
      let redibujos = 0;
      on('ui.invalidate', () => { redibujos += 1; return { value: undefined }; });
      await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/test' });
      expect(await pintar($)).toContain('50%');
      contexto = 3;
      // Ni session.start ni la cabecera vuelven a avisar.
      await $.session.end({ reason } as any);
      const barra = await pintar($);
      for (const t of ['Opus 5.5', '95%']) expect(barra).toContain(t);
      expect(barra).not.toContain('50%');
      redibujos = 0;
      archivos['/h/.nexakit/fabrica/activo.json'] = activo();
      await reloj.advance(2_000);
      expect(redibujos).toBe(1);
      expect(await pintar($)).toContain('implementar');
    });
  }

  test('al cerrar la sesión se deja de mirar', async ($, on) => {
    const { lecturas, reloj } = preparar($, on, { home: '/h', archivos: { '/h/.nexakit/fabrica/activo.json': activo({ raiz: '/otro' }) } });
    on('session.end', () => ({ sessionId: 's1' }));
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/test' });
    await pintar($);
    lecturas.length = 0;
    await reloj.advance(2_000);
    expect(lecturas).toHaveLength(1);
    await $.session.end({ reason: 'other' } as any);
    await reloj.advance(10_000);
    expect(lecturas).toHaveLength(1);
  });

  test('con sitio pinta la tarjeta, con lo que está en marcha dentro; estrecha o fuera de la terminal, la línea', async ($, on) => {
    preparar($, on, { home: '/h', archivos: { '/h/.nexakit/fabrica/activo.json': activo() } });
    on('session.usage', () => ({ value: { context: { window: 200000, tokens: 84000, percent: 42 }, rateLimits: [{ kind: 'five_hour', percentUsed: 18 }] } }) as any);
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/test' });
    const con = async (surface: string, bodyColumns: number, maxRows: number, rows = 60) =>
      JSON.stringify(await $.ui.render({ surface, component: 'AbovePrompt', requestId: 'r', viewport: { columns: 120, rows }, props: { hasSurvey: false, bodyColumns, maxRows } } as any));
    const grande = await con('terminal', 110, 30);
    for (const t of ['"borderStyle":"round"', 'Contexto', '84k de 200k', '5 horas', 'implementar']) expect(grande).toContain(t);
    for (const linea of [await con('terminal', 40, 30), await con('terminal', 110, 6), await con('terminal', 110, 14, 14), await con('desktop', 110, 30)]) {
      expect(linea).not.toContain('borderStyle');
      expect(linea).toContain('Opus 5.5');
    }
  });

  test('con el archivo ausente la barra no muestra filas ni falla', async ($, on) => {
    preparar($, on, { home: '/h', archivos: {} });
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/test' });
    expect(await pintar($)).not.toContain('◇');
  });

  test('sin HOME no se lee nada', async ($, on) => {
    const { lecturas } = preparar($, on, { home: null, archivos: { '/h/.nexakit/fabrica/activo.json': activo() } });
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/test' });
    expect(await pintar($)).not.toContain('◇');
    expect(lecturas).toHaveLength(0);
  });

  test('un activo.json de más de 64 KiB (se lee entero: $.fs no informa del tamaño antes) no da filas', async ($, on) => {
    preparar($, on, { home: '/h', archivos: { '/h/.nexakit/fabrica/activo.json': activo({ relleno: 'a'.repeat(70 * 1024) }) } });
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/test' });
    expect(await pintar($)).not.toContain('◇');
  });

  // Modo completo: la barra solo informa. No hay botón de delegar ni veto a ningún subagente.
  const prepararSesion = ($: any, on: any, modelo = 'claude-sonnet-5-5') => {
    const lanzados: string[] = [];
    on('session.start', ($: any, e: any) => ({ cwd: e.cwd }));
    on('session.model', () => ({ value: modelo }));
    on('session.usage', () => ({ value: { context: { percent: 50, tokens: 100000 }, rateLimits: [{ kind: 'five_hour', percentUsed: 95 }] } }));
    on('turn.start', ($: any, e: any) => ({ text: e.text, turnId: e.turnId }));
    on('turn.complete', ($: any, e: any) => ({ text: e.answer }));
    mock.clock(on, { now: Date.now() });
    on('tool.register', ($: any, e: any) => ({ value: { tool: e.name } }));
    on('env.get', () => ({ value: undefined }));
    on('prompt.submit', ($: any, e: any) => ({ text: e.text, origin: e.origin }));
    on('tool.list', () => ({ value: [{ name: 'Agent', description: 'subagentes', mcp: false }, { name: 'mcp__nexakit-fabrica__fabrica_encargar', description: 'encargar', mcp: true }] }));
    on('tool.call', ($: any, e: any) => {
      lanzados.push(`${e.agentId ?? 'main'}:${e.subagent_type}`);
      return { result: 'lanzado' };
    });
    return lanzados;
  };
  const BARRA = (surface: string) => ({ plugin: 'nexakit-modelo', surface, component: 'AbovePrompt', props: { hasSurvey: false } }) as any;

  test('en el escritorio no hay botón de delegar: la barra solo informa', async ($, on) => {
    prepararSesion($, on);
    await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/test' });
    for (const text of ['haz commit y push', 'el login sigue fallando y no sé por qué']) {
      await $.prompt.submit({ text });
      await $.turn.start({ text, turnId: 't1' });
      await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' });
      const ui = await $.ui.mount(BARRA('desktop'));
      expect(await ui.find({ type: 'Button' })).toBeUndefined();
      await ui.unmount();
      expect(await pintar($)).not.toContain('delega');
    }
  });

  test('un fallo difícil propone subir a Opus, aunque haya mucho contexto y el límite de uso esté alto', async ($, on) => {
    prepararSesion($, on);
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/test' });
    await $.prompt.submit({ text: 'el login sigue fallando y no sé por qué' });
    await $.turn.start({ text: 'x', turnId: 't1' });
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' });
    expect(await pintar($)).toContain('→ Opus · high');
  });

  test('ningún subagente se veta: tampoco niveles:nivel-normal sin la marca [sin encargo]', async ($, on) => {
    const lanzados = prepararSesion($, on, 'claude-opus-5-5');
    await $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/test' });
    for (const subagent_type of ['niveles:nivel-normal', 'niveles:nivel-ligero', 'niveles:nivel-alto', 'Explore']) {
      const r: any = await $.tool.call({ tool: 'Agent', description: 'implementar exportación', prompt: 'Añade el botón de exportar.', subagent_type } as any);
      expect(r.deny).toBeUndefined();
    }
    expect(lanzados).toHaveLength(4);
  });
});
