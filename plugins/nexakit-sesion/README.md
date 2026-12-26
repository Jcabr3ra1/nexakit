# nexakit-sesion

## El hilo que no se pierde

Mientras trabajas guarda solo, en `~/.nexakit/hilo/<proyecto>/<sesión>.json`, lo que pediste con tus palabras, los archivos
tocados, la rama, cómo acabó el último turno y el resumen de la última compactación. Con eso:

- **Al compactar**, Claude recupera tus peticiones literales justo después del resumen.
- **Al abrir otra sesión** en el mismo proyecto ves tres líneas (cuándo fue, qué pediste y cómo quedó) y Claude recibe el
  hilo con tu primer mensaje, como contexto y no como encargo. Tras `/clear`, no: ahí pediste empezar de cero.
- **Codex y Antigravity** lo ven con `nexakit sesion`. Si instalaste sus hooks de nexakit, Codex lo recibe al empezar y
  Antigravity recibe el aviso de que existe.

Cada proyecto tiene el suyo, también si cambias con `/cd`: es el repositorio o, fuera de git, la carpeta en la que abriste
Claude Code. Lo que pides desde una carpeta que reúne varios proyectos se guarda en esa carpeta, no en cada uno.

Nada sale de tu equipo por guardarlo; llega a cada IA cuando abres una sesión con ella. Tapa las claves que reconoce Claude
Code y las que dices en una frase («la contraseña es…»), pero no puede reconocerlas todas; y al retomar una sesión cerrada ya
no recuerda las que dijiste antes. Solo guarda sesiones con una persona delante.

Se retoma lo de las dos últimas semanas. Al abrir Claude Code con el hilo encendido se borra lo de hace más de 30 días y lo
que pase de 20 sesiones por proyecto.

## Aviso al terminar

Si llevas más de tres minutos esperando, avisa al acabar o cuando Claude necesita tu respuesta, por el canal de avisos de tu
terminal; en Windows, si no tiene, suena. Con tareas en segundo plano espera a que acaben.

## Freno al «ya está»

Si Claude da por terminado un cambio de código y después de editarlo no terminó bien ninguna comprobación, le pide una vez
por mensaje que lo compruebe o que diga que no lo hizo. Vale ejecutar cualquier cosa; leer archivos no cuenta. No salta si ya lo reconoce, si acaba en una pregunta ni si solo cambió texto.

`nexakit sesion` enseña lo guardado y qué está encendido (`--json` para otros programas); `--desactivar hilo|aviso|freno` y
`--activar hilo|aviso|freno` valen para las sesiones que abras después, y `--borrar` olvida las de ese proyecto.

## Contexto, encargos y actualización

Al pasar del 60 % y del 80 % de contexto avisa una vez de que es buen momento para escribir el traspaso y abrir
una sesión nueva. Solo avisa: nunca cierra la sesión. El contexto y los límites de 5 horas y semanal se ven en la
barra de `nexakit-modelo`, con los mismos umbrales de color.

Cuando escribes un encargo que parece de varias piezas, le recuerda a Claude que puede llevarlo con la skill
`director`, sin que escribas `/director`. Es una nota que tú no ves: quien decide es Claude tras mirar el
proyecto. No sale en preguntas, en órdenes con `/` ni en lo que pegas.

Si activaste `nexakit actualizar --activar`, al abrir la sesión pone al día nexakit en un proceso aparte, una vez al día
como mucho. Sin activarlo no hace nada.

Los datos de uso salen de Claude Code (`$.session.usage()`); los límites se mueven en puntos enteros y solo cuando una
respuesta de la API informa un valor nuevo.

## Pruebas

`claude plugin test plugins/nexakit-sesion`

## Instalación

Instálalo desde Claude Code con `/plugin marketplace add Jcabr3ra1/nexakit` y
`/plugin install nexakit-sesion@agent-toolkit`. También puedes seleccionarlo en el asistente de `npx nexakit`.
