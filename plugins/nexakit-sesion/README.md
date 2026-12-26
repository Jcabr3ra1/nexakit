# nexakit-sesion

## El hilo que no se pierde

Mientras trabajas guarda solo, en `~/.nexakit/hilo/<proyecto>/<sesión>.json`, lo que pediste con tus palabras, los archivos
tocados, la rama, cómo acabó el último turno y el resumen de la última compactación. Con eso:

- **Al compactar**, Claude recupera tus peticiones literales justo después del resumen.
- **Al abrir otra sesión** en el mismo proyecto ves tres líneas (cuándo fue, qué pediste y cómo quedó) y Claude recibe el
  hilo con tu primer mensaje, como contexto y no como encargo. Tras `/clear`, no: ahí pediste empezar de cero.
- **Codex y Antigravity** lo ven con `nexakit sesion` y, si instalaste sus hooks de nexakit, al empezar.

Nada sale de tu equipo por guardarlo; llega a cada IA cuando abres una sesión con ella. Tapa las claves que reconoce Claude
Code y las que dices en una frase («la contraseña es…»), pero no puede reconocerlas todas. Se borra lo de hace más de 30
días y lo que pase de 20 sesiones por proyecto. Solo guarda sesiones de terminal con una persona delante.

## Aviso al terminar

Si llevas más de tres minutos esperando, avisa al acabar o cuando Claude necesita tu respuesta, por el canal de avisos de tu
terminal; en Windows, si no tiene, suena. Con tareas en segundo plano espera a que acaben.

## Freno al «ya está»

Si Claude da por terminado un cambio de código y después de editarlo no se ejecutó nada, le pide una vez por mensaje que lo
compruebe o que diga que no lo hizo. No salta si ya lo reconoce, si acaba en una pregunta ni si solo cambió texto.

`nexakit sesion` enseña lo guardado y qué está encendido; `--desactivar hilo|aviso|freno` apaga una parte y `--borrar`
olvida las sesiones de ese proyecto.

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
