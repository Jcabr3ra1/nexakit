# Pruebas que sirven

Que las pruebas pasen no demuestra que vigilen el cambio: una prueba que no comprueba nada también pasa. `nexakit pruebas` lo mide sobre la rama actual, en una copia desechable, sin tocar tu código.

## Qué hace

1. **Quita el cambio.** Deja el código como estaba y pasa las pruebas nuevas o modificadas. Deberían fallar. Si pasan igual, no comprueban el cambio (salvo que solo reordene código).
2. **Estropea líneas.** Elige hasta 20 de las cambiadas y las rompe de una en una: `>=` por `>`, `&&` por `||`, una condición al revés, una llamada que desaparece. Alguna prueba debería enterarse.
3. **Pregunta a las demás.** Antes de señalar una línea, mira si la vigila otra prueba que ya existía y que nombra ese archivo.

Enseña tres líneas como mucho; `--json` las da todas. Es un aviso: nunca bloquea, y no hace falta llegar al 100 %. Algunas averías no cambian nada que se note, y escribir pruebas para ellas solo añade ruido.

## Cuándo se usa

- El director lo hace solo al cerrar la última pieza, y otra vez al terminar si hubo commits nuevos.
- La skill `quality-gate` lo ejecuta una vez, con el trabajo terminado.
- A mano: `nexakit pruebas [--base <rama>] [--orden "<orden>"] [--tiempo <min>] [--json]`.

## Límites

- **Entiende JavaScript, TypeScript y Python.** Sabe pasar solo las pruebas del cambio con `node --test`, Vitest, Jest, Mocha, pytest y Django; con otra cosa usa `npm test` entero o lo que digas con `--orden`.
- **Tiempo.** Tres minutos en total. Con pruebas lentas prueba menos averías, y lo dice.
- **Parte del último commit.** Lo que no tiene commit no se mide. `.env` y demás archivos ignorados no están en la copia; las dependencias se enlazan de tu proyecto.
- **Las pruebas se ejecutan con código estropeado.** No se tocan las líneas que borran archivos o ejecutan programas ni las que las rodean, pero la protección no es total: si tus pruebas usan una base de datos o un servicio real, no lo uses ahí.
- **Bolsa.** Si el proyecto tiene código que envía órdenes a un bróker, solo se hace el primer paso: no se estropea nada.
- Una prueba que ya falla sin tocar nada no puede decir si se entera: se aparta y se avisa.
