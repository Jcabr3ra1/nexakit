# nexakit-lecciones

Repetir lo que ya falló, o lo que la persona ya corrigió, gasta tokens dos veces. Este mod:

- **Frena el comando que acaba de fallar igual.** Si un comando de Bash falla y se intenta otra vez sin que nada
  haya cambiado (ninguna edición ni otro comando que saliera bien), no se ejecuta: el modelo recibe el error
  anterior y tiene que cambiar de enfoque. `NEXAKIT_REPETIR=1` delante del comando lo permite a propósito.
  Cada subagente lleva su propio historial. No cuenta como fallo que Claude Code no llegara a revisar el comando en
  modo automático y pida repetirlo igual; un rechazo sí.
- **Pide parar ante el error repetido.** Al tercer error del mismo tipo en una sesión (cuenta la línea que
  nombra el fallo, sin números, rutas ni textos entre comillas; un «Exit code 1» a secas no cuenta), el modelo recibe una nota para explicar la causa raíz antes de otro intento.
- **Convierte tus correcciones en lecciones.** Si tu mensaje suena a corrección («te dije», «ya te había dicho»,
  «otra vez lo mismo», «háblame en…», «deja de…», «no vuelvas a…»), el modelo recibe una nota para registrar la
  lección en el almacén común con `~/.nexakit/nexakit lecciones registrar --regla … --porque …` (así llega a Claude,
  Codex y Antigravity) y aplicarla en esa misma respuesta. Si no era una corrección, la ignora. Solo cuenta lo que
  escribes tú: no los informes de subagentes, los avisos automáticos ni lo que pegas, si Claude Code
  lo marca como pegado.

- **Apunta lo que pasa, sin depender de que Claude se acuerde.** Cada corrección (tu frase, de 200 caracteres como
  máximo, y nada si parece llevar un secreto), cada comando frenado, cada error repetido tres veces y cada vez que
  Claude registra una lección quedan en `~/.nexakit/lecciones.jsonl` (solo los últimos 90 días y 500 eventos). Un
  `nexakit lecciones registrar` que sale bien, o una nota escrita en su memoria persistente, resuelve una corrección,
  la más reciente sin resolver; el índice `MEMORY.md` no cuenta.
- **Recuerda lo que quedó sin guardar.** Al primer mensaje de una sesión, si de sesiones anteriores quedaron
  correcciones sin guardar, Claude recibe una nota con las últimas tres. Se recuerda una sola vez.
- **Enseña las lecciones del proyecto.** Con el primer mensaje, y otra vez tras compactar, Claude recibe las lecciones
  vigentes registradas con `--proyecto` para la carpeta abierta o una que la contenga (como mucho 10), y detrás las que nexakit
  activó solo por fallos que se repiten en ese proyecto. Una copia de
  `git worktree` cuenta como su repo. Las globales llegan por el bloque de tus instrucciones.
- **`nexakit lecciones`** resume el registro: correcciones, lecciones guardadas, errores frenados y repetidos, y las
  que siguen pendientes. Sirve para ver si el mod ayuda. `nexakit lecciones --descartar` da por resueltas las
  pendientes que no eran correcciones o ya no valen, sin borrar el historial.

La detección es local y no llama a ningún modelo. Al compactar, `nexakit-sesion` pide conservar las correcciones.

## Pruebas

`node --test test/lecciones.test.js` desde la raíz del repositorio.

## Instalación

Instálalo desde Claude Code con `/plugin marketplace add Jcabr3ra1/nexakit` y
`/plugin install nexakit-lecciones@agent-toolkit`. También puedes seleccionarlo en el asistente de `npx nexakit`.
