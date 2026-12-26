# Pruebas que sirven

Que las pruebas pasen no demuestra que vigilen el cambio: una prueba que no comprueba nada también pasa. `nexakit pruebas` lo mide sobre la rama actual, en una copia desechable, sin tocar tu código.

## Qué hace

1. **Quita el cambio.** Deja el código como estaba y pasa las pruebas nuevas o modificadas. Deberían fallar. Si pasan igual, no comprueban el cambio (salvo que solo reordene código). Si el código es nuevo, fallan porque no existe y eso no demuestra nada: lo dice, y cuenta el paso siguiente.
2. **Estropea líneas.** Elige hasta 20 de las cambiadas y las rompe de una en una: `>=` por `>`, `&&` por `||`, una condición al revés, una llamada que desaparece. Alguna prueba debería enterarse. Una avería que deja de compilar no cuenta.
3. **Pregunta a las demás.** Antes de señalar una línea, mira si la vigila otra prueba que ya existía y que usa ese archivo, directamente o a través de otro módulo. Consulta seis archivos de pruebas como mucho: que ninguna de las consultadas se entere no demuestra que nadie la vigile.

Enseña tres líneas como mucho; `--json` las da todas. Es un aviso: nunca bloquea, y no hace falta llegar al 100 %. Algunas averías no cambian nada que se note, y escribir pruebas para ellas solo añade ruido.

## Cuándo se usa

- El director lo hace solo al cerrar la última pieza, y otra vez al terminar si hubo commits nuevos.
- La skill `quality-gate` lo ejecuta una vez, con el trabajo terminado, si no lo hizo ya el director. Un revisor de solo lectura no lo ejecuta.
- A mano: `nexakit pruebas [--base <rama>] [--orden "<orden>"] [--tiempo <min>] [--json]`.

## Límites

- **Entiende JavaScript, TypeScript y Python.** Sabe pasar solo las pruebas del cambio con `node --test`, Vitest, Jest, Mocha, pytest y Django; con otra cosa usa `npm test` entero o lo que digas con `--orden`.
- **Tiempo.** Unos tres minutos en total. Con pruebas lentas prueba menos averías, y lo dice.
- **Es una muestra.** Si una prueba que podría vigilar la línea no se pudo pasar, el resultado queda en duda y sale aparte: ni detectada ni hueco.
- **Parte del último commit.** Lo que no tiene commit no se mide. `.env` y demás archivos ignorados no están en la copia; las dependencias se enlazan de tu proyecto.
- **Las pruebas se ejecutan con código estropeado.** Se dejan sin tocar las funciones en las que reconoce que se borra, sobrescribe, envía o ejecuta algo, pero la protección no es total: se guía por los nombres y no ve lo que hace otra función a la que llaman. Si tus pruebas usan una base de datos o un servicio real, no lo uses ahí.
- **La copia protege tu código, no lo demás.** Las órdenes del proyecto (también `pretest` y lo que prepara las pruebas) y la que des con `--orden` se ejecutan con tus permisos y pueden borrar, enviar o escribir fuera: si lo hacen, no lo uses. `node_modules` y `.venv` son los tuyos, enlazados: si un script instala dependencias, sus pruebas no se pasan.
- **Paquetes enlazados.** Si `node_modules` o el entorno de Python (instalación editable) cargan paquetes de tu propio proyecto desde el original, no se mide: allí no llega ni el cambio quitado ni la avería.
- **Bolsa.** Si el proyecto tiene código que envía órdenes a un bróker, solo se hace el primer paso: no se estropea nada.
- Una prueba que ya falla sin tocar nada no puede decir si se entera: se aparta y se avisa.
