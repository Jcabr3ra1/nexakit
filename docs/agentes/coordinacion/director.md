# El director

Le das una tarea a Claude y vuelves cuando está hecha: Superpowers para pensar, Codex y Antigravity para construir y la fábrica para revisar, encadenados. Se usa con la skill `director`: di «encárgate de…» o `/director`, o escribe el encargo sin más, porque el mod `nexakit-sesion` avisa a Claude cuando parece de varias piezas. La orden `nexakit director` la maneja la IA.

## Qué hace

1. La sesión piensa y escribe un plan: piezas, dependencias y las órdenes que demuestran que funciona.
2. El director clona tu repo en `~/.nexakit/director/<id>/repo` y encarga cada pieza a la IA que toque, con más o menos esfuerzo según la dificultad que diga el plan. Pueden correr a la vez una de Codex y otra de Antigravity; el resto espera turno, también si una de las dos no está disponible, o falla a medias, y la otra está ocupada.
3. La sesión lee cada diff. Si lo acepta, se integra, se ejecutan las comprobaciones y se hace el commit. Si no, vuelve a la IA con el motivo y tratada como más difícil (hasta 3 encargos), o lo hace la sesión.
4. Al cerrar la última pieza mide si las pruebas vigilan el cambio y dice qué líneas no vigila ninguna. [Cómo lo hace](pruebas-que-sirven.md)
5. Al final pasa la revisión entre IA y deja en tu repo una rama `director/...` y un resumen: quién hizo qué, qué falló y cuánto costó.

El director no sube nada. Después, `nexakit subir` lo sube y lo fusiona si lo activaste en ese proyecto; si no, te lo pregunta una vez. [Subir y actualizar solo](subir-y-actualizar.md)

## Por qué es así

- **Un clon propio, no tu repo.** Un encargo suelto se anula si el repo cambia mientras corre. El director trabaja aparte, así que puedes seguir con tu aplicación abierta y haciendo commits. Tu rama y tus archivos no se tocan nunca; lo único que se escribe es la rama nueva.
- **La cuenta está en disco, no en la conversación.** Cada respuesta termina con el paso siguiente. Tras cerrar la sesión o un corte de luz, `director estado` enseña lo que quedó a medias y `director continuar` lo retoma.
- **Nadie ejecuta código sin leerlo.** Aceptar una pieza ejecuta las comprobaciones con ese código fuera de todo sandbox; por eso la sesión lee antes el diff. Se ejecutan en otra copia desechable: se integra justo lo que se probó.
- **Las comprobaciones dicen la verdad.** Si una falla, se mira si llegó a pasar antes: al empezar o tras cualquier pieza ya integrada. Si nunca pasó, avisa y no bloquea, y el resumen lo dice: una prueba que ya estaba rota no demuestra nada. Si pasaba, o si usa un archivo de pruebas o un script que acaba de crearse, la pieza no se integra.

## Límites

- Parte del último commit: los cambios sin commit no entran.
- Las dependencias se enlazan de tu repo, así que las comprobaciones no pueden instalar nada. `.env` y demás archivos ignorados tampoco están en la copia.
- Un encargo suelto vigila que nadie escriba en tu repo mientras corre. El director vigila su clon, no tu repo, porque tú puedes estar trabajando en él. Ahí la protección es la de cada IA: el sandbox de Codex y los permisos de Antigravity, que solo dejan escribir en la copia.
- Con las dos IA sin cuota, las piezas pasan a la sesión.
- El coste cuenta los tokens de Codex y Antigravity, no los de la sesión que dirige.
- Los commits de la copia van sin firma y sin hooks, para que nada se quede esperando una clave. Si tu repo los exige, pásalos sobre la rama antes de subirla.
- `cancelar` borra la copia solo si no hay ningún trabajo en ella, y `repetir` y `descartar` guardan lo que quitan en `~/.nexakit/director/<id>/descartado-*.diff`.

## Órdenes

```
nexakit director empezar --plan <plan.json>
nexakit director esperar --id <id> [--tiempo <min>]
nexakit director estado [--id <id>] [--json]
nexakit director aceptar --id <id> --pieza <pieza> [--nota <qué corregiste>]
nexakit director repetir --id <id> --pieza <pieza> --nota <texto> [--ia codex|antigravity|auto]
nexakit director descartar --id <id> --pieza <pieza> --nota <texto>
nexakit director continuar --id <id>
nexakit director terminar --id <id> [--revision <id de la fábrica>]
nexakit director cancelar --id <id>
```

El formato del plan está en la [skill director](../../../skills/director/SKILL.md) y en `nexakit director --help`.
