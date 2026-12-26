---
name: quality-gate
license: MIT
description: Revisa y verifica entregas contra requisitos, corrección, seguridad, pruebas y evidencia fresca antes de afirmar que un trabajo está listo, corregido o aprobado. Úsala con el trabajo terminado, antes de darlo por listo, abrir un PR o emitir un dictamen; aplica una comprobación breve proporcional cuando el cambio sea puramente documental o menor.
---

# Puerta de calidad y evidencia de cierre

Decide si una entrega está lista, necesita cambios o le falta evidencia sobre el estado actual. Se pasa una vez, sobre el trabajo terminado.

## Cuándo aplica y qué profundidad elegir

| Alcance del trabajo | Qué comprobar |
| --- | --- |
| Respuesta conceptual sin cambios en archivos | No abrir puerta de calidad; distinguir datos leídos de inferencias. |
| Cambio documental pequeño | Revisar el diff, formato (`git diff --check`) y validez de rutas o enlaces locales, sin exigir suite de código ni agentes extra. |
| Cambio de lógica, CLI, esquemas o interfaz | Revisión completa del diff, requisitos línea a línea y ejecución fresca de las pruebas relevantes y de la suite afectada. |
| Seguridad, permisos, datos críticos o migraciones | Revisión rigurosa de fronteras, permisos y regresiones (combinable con `differential-review`). |

## Evidencia fresca

Cada afirmación («pasa», «está corregido») se apoya en una orden ejecutada sobre el árbol actual. Reutiliza lo que ya ejecutaste sobre ese mismo árbol, también lo de `superpowers:verification-before-completion`; repite solo lo que una edición posterior haya podido cambiar. Además:

- **Rol de solo lectura:** como revisor pedido por la persona o por la fábrica, inspecciona el código y declara expresamente qué comandos **no** ejecutaste.
- **Requisitos y delegaciones:** revisa cada criterio de aceptación uno por uno. Si delegaste código a un subagente o recibiste una entrega externa, inspecciona tú mismo `git status` y `git diff`; el resumen de otro agente es una declaración, no una prueba.
- **Límites declarados:** separa lo comprobado de lo pendiente o fuera de cobertura (por ejemplo, validar un archivo `SKILL.md` acredita su formato en disco, no que un cliente abierto ya lo haya cargado).

## Dictamen

Contrasta el diff real con el objetivo, los criterios de aceptación y el alcance acordado, con [la lista de comprobación](references/review-checklist.md) en la medida del riesgo.

Con el trabajo ya en commits, si toca JavaScript, TypeScript o Python, ejecuta una vez `~/.nexakit/nexakit pruebas` (Windows: `nexakit.cmd`), salvo que seas un revisor de solo lectura o que el director ya lo haya hecho. En una copia desechable quita el cambio y estropea algunas líneas, para ver si alguna prueba se entera. Es un aviso, no un requisito: mira cada línea que señale y añade la prueba solo si ese comportamiento importa. Si la orden no existe, sigue sin ella.

Clasifica cada hallazgo por impacto (`Alta`, `Media`, `Baja`), con su ubicación y cómo reproducirlo, y termina con uno de estos resultados: `Aprobado`, `Aprobado con observaciones`, `Requiere cambios` o `Sin evidencia suficiente`.

## Reglas

- Prioriza defectos funcionales, regresiones, permisos, seguridad y pruebas ausentes sobre preferencias de estilo.
- No modifiques archivos durante una revisión de lectura salvo autorización explícita, ni destruyas trabajo existente.
- En **modo `tutor`**, cuando la persona usuaria diga «listo», revisa el código real escrito y la salida de la comprobación antes de habilitar el siguiente paso; si falta evidencia o hay un fallo, mantén el paso abierto con una corrección accionable.

Puerta de evidencia adaptada parcialmente de [obra/superpowers](https://github.com/obra/superpowers) (`7.0.1`, licencia MIT en [LICENSE.txt](LICENSE.txt)).
