import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidatosDe, deducirTipo, esRebajado, esTipoEncargo, ordenDeIAs, TABLA_REPARTO, TIPOS_ENCARGO } from '../dist/fabrica/encargo/reparto.js';

test('deducirTipo reconoce cada tipo en español e inglés y, sin pistas, implementa', () => {
  const casos = [
    ['Migra el módulo de pagos a la nueva API', 'refactor'],
    ['Refactor the cache layer', 'refactor'],
    ['Corrige el fallo que rompe el login', 'depurar'],
    ['Fix the crash on startup', 'depurar'],
    ['Escribe pruebas para los casos borde del parser', 'pruebas'],
    ['Add tests and coverage for utils', 'pruebas'],
    ['Rediseña la pantalla de ajustes con un componente React', 'interfaz'],
    ['Actualiza el README y la guía de instalación', 'documentar'],
    ['Actualiza el README y la guía tras el refactor', 'documentar'],
    ['Añade el comando exportar al CLI', 'implementar'],
    ['', 'implementar'],
  ];
  for (const [texto, tipo] of casos) assert.equal(deducirTipo(texto), tipo, texto);
});

test('la tabla está a plena capacidad: ningún candidato rebajado y cada tipo con ambas IA', () => {
  for (const tipo of TIPOS_ENCARGO) {
    const fila = TABLA_REPARTO[tipo];
    assert.deepEqual([...fila.orden].sort(), ['antigravity', 'codex'], tipo);
    for (const ia of ['codex', 'antigravity']) {
      assert.ok(fila[ia].length > 0, `${tipo} ${ia}`);
      for (const candidato of fila[ia]) assert.equal(esRebajado(candidato), false, `${tipo}: ${candidato.modelo}`);
    }
  }
  assert.deepEqual(ordenDeIAs('interfaz'), ['antigravity', 'codex']);
  assert.deepEqual(ordenDeIAs('pruebas'), ['codex', 'antigravity']);
});

test('esRebajado: familias ligeras o esfuerzo por debajo de high', () => {
  assert.equal(esRebajado({ ia: 'codex', modelo: 'gpt-6-luna', esfuerzo: 'max' }), true);
  assert.equal(esRebajado({ ia: 'codex', modelo: 'gpt-6.2-sol', esfuerzo: 'medium' }), true);
  assert.equal(esRebajado({ ia: 'codex', modelo: 'gpt-6.2-sol', esfuerzo: null }), true);
  assert.equal(esRebajado({ ia: 'codex', modelo: 'gpt-6.2-sol', esfuerzo: 'high' }), false);
  assert.equal(esRebajado({ ia: 'codex', modelo: 'gpt-6.2-sol', esfuerzo: 'xhigh' }), false);
  assert.equal(esRebajado({ ia: 'codex', modelo: 'gpt-6.2-sol', esfuerzo: 'max' }), false);
  assert.equal(esRebajado({ ia: 'antigravity', modelo: 'gemini-4-hydrogen-xhigh', esfuerzo: null }), true);
  assert.equal(esRebajado({ ia: 'antigravity', modelo: 'gemini-4-flash-high', esfuerzo: null }), true);
  assert.equal(esRebajado({ ia: 'antigravity', modelo: 'claude-haiku-5-high', esfuerzo: null }), true);
  assert.equal(esRebajado({ ia: 'antigravity', modelo: 'gemini-4-neon', esfuerzo: null }), true);
  assert.equal(esRebajado({ ia: 'antigravity', modelo: 'gemini-4-neon-medium', esfuerzo: null }), true);
  assert.equal(esRebajado({ ia: 'antigravity', modelo: 'gemini-4-neon-high', esfuerzo: null }), false);
  assert.equal(esRebajado({ ia: 'antigravity', modelo: 'gemini-4-neon-xhigh', esfuerzo: null }), false);
  assert.equal(esRebajado({ ia: 'antigravity', modelo: 'gemini-4-neon-max', esfuerzo: null }), false);
});

test('candidatosDe filtra por el catálogo vivo y cae a la misma familia sin rebajar', () => {
  const codex = [
    { modelo: 'gpt-6.2-sol', esfuerzos: ['low', 'medium', 'high'] },
    { modelo: 'gpt-6-luna', esfuerzos: ['low', 'medium', 'high'] },
  ];
  assert.deepEqual(candidatosDe('implementar', 'codex', codex), [{ ia: 'codex', modelo: 'gpt-6.2-sol', esfuerzo: 'high' }]);
  // Un Sol más nuevo que no está en la tabla sirve con high, una sola vez aunque el catálogo lo repita.
  const solNuevo = { modelo: 'gpt-6.3-sol', esfuerzos: ['medium', 'high', 'xhigh'] };
  assert.deepEqual(candidatosDe('implementar', 'codex', [solNuevo, { ...solNuevo }]), [
    { ia: 'codex', modelo: 'gpt-6.3-sol', esfuerzo: 'high' },
  ]);
  // Sin esfuerzo pleno, nada.
  assert.deepEqual(candidatosDe('implementar', 'codex', [{ modelo: 'gpt-6.2-sol', esfuerzos: ['low', 'medium'] }]), []);
  // Solo modelos rebajados: nada.
  assert.deepEqual(candidatosDe('implementar', 'codex', [{ modelo: 'gpt-6-luna', esfuerzos: ['high'] }]), []);
  // Antigravity: prefiere la variante high de la familia.
  assert.deepEqual(
    candidatosDe('implementar', 'antigravity', [
      { modelo: 'gemini-4-neon-xhigh', esfuerzos: ['xhigh'] },
      { modelo: 'gemini-4-neon-low', esfuerzos: ['low'] },
      { modelo: 'gemini-4-neon-high', esfuerzos: ['high'] },
    ]),
    [{ ia: 'antigravity', modelo: 'gemini-4-neon-high', esfuerzo: null }],
  );
  assert.deepEqual(
    candidatosDe('implementar', 'antigravity', [
      { modelo: 'gemini-5-neon-xhigh', esfuerzos: ['xhigh'] },
      { modelo: 'gemini-5-neon-high', esfuerzos: ['high'] },
      { modelo: 'gemini-5-neon-medium', esfuerzos: ['medium'] },
    ]).map((c) => c.modelo),
    ['gemini-5-neon-high', 'gemini-5-neon-xhigh'],
  );
});

test('candidatosDe admite el segundo modelo de la tabla si es el único en el catálogo', () => {
  for (const [ia, modelo, esfuerzo] of [
    ['codex', 'gpt-6.1-sol', 'high'],
    ['antigravity', 'claude-sonnet-5-5-high', null],
  ]) {
    assert.deepEqual(candidatosDe('implementar', ia, []), []);
    assert.deepEqual(candidatosDe('implementar', ia, [{ modelo, esfuerzos: ['high'] }]), [{ ia, modelo, esfuerzo }]);
  }
});

test('esTipoEncargo valida los tipos', () => {
  assert.equal(esTipoEncargo('pruebas'), true);
  assert.equal(esTipoEncargo('otro'), false);
  assert.equal(esTipoEncargo(undefined), false);
});

test('deducirTipo no se deja llevar por rutas, órdenes ni la plantilla del encargo (objetivo, archivos, hecho cuando)', () => {
  const casos = [
    ['Rediseña el componente Header en React. Archivos: src/Header.tsx y test/Header.test.tsx. Hecho cuando las pruebas pasan.\nPruebas: npm test', 'interfaz'],
    ['Refactoriza src/cola.ts para separar la lectura de la escritura.\nArchivos: src/cola.ts, test/cola.test.js\nCriterio de hecho: npm test y npm run typecheck en verde', 'refactor'],
    ['Implementa el soporte de webhooks en `src/webhooks.ts`.\nCriterio de hecho: npm test en verde', 'implementar'],
    ['Añade validación al formulario de alta con mensajes de error claros', 'implementar'],
    ['Añade fixtures en test/fixtures para el importador', 'implementar'],
    // Empate entre tipos: implementar.
    ['Añade la página de ajustes y su guía', 'implementar'],
  ];
  for (const [texto, tipo] of casos) assert.equal(deducirTipo(texto), tipo, texto);
});

test('deducirTipo es lineal: 200 000 caracteres sin espacios ni saltos tardan poco', () => {
  for (const relleno of ['x', '/', '`', 'npm ']) {
    const inicio = performance.now();
    deducirTipo(relleno.repeat(200_000));
    assert.ok(performance.now() - inicio < 1000, `relleno ${JSON.stringify(relleno)}`);
  }
});

test('el respaldo por familia conserva el esfuerzo que pide la tabla si el modelo lo admite', () => {
  // refactor pide gpt-6.2-astra xhigh; un astra más nuevo con xhigh lo conserva, y uno sin xhigh cae al primero pleno.
  assert.deepEqual(candidatosDe('refactor', 'codex', [{ modelo: 'gpt-6.3-astra', esfuerzos: ['medium', 'high', 'xhigh'] }]), [
    { ia: 'codex', modelo: 'gpt-6.3-astra', esfuerzo: 'xhigh' },
  ]);
  assert.deepEqual(candidatosDe('refactor', 'codex', [{ modelo: 'gpt-6.3-astra', esfuerzos: ['medium', 'high'] }]), [
    { ia: 'codex', modelo: 'gpt-6.3-astra', esfuerzo: 'high' },
  ]);
});
