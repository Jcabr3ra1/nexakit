# nexakit-sesion

Al pasar del 60 % y del 80 % de contexto avisa una vez de que es buen momento para escribir el traspaso y abrir
una sesión nueva. Solo avisa: nunca cierra la sesión. El contexto y los límites de 5 horas y semanal se ven en la
barra de `nexakit-modelo`, con los mismos umbrales de color.

Cuando escribes un encargo que parece de varias piezas, le recuerda a Claude que puede llevarlo con la skill
`director`, sin que escribas `/director`. Es una nota al final del mensaje: quien decide es Claude tras mirar el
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
