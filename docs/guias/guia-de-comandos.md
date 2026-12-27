# Guía de NexaKit

NexaKit prepara Claude Code, Codex y Antigravity para trabajar contigo: la sesión principal trabaja a plena capacidad, reparte la implementación independiente entre Codex y Antigravity, puede delegar en subagentes de nivel cuando conviene y pasa el cambio por la fábrica antes de cada PR (y cuando tú lo pides). Esta referencia parte de cero, justo después de clonar el repositorio. Para seguir el inicio, crear una memoria y abrirla en Obsidian, usa la [guía interactiva con comandos copiables](guia-de-comandos.html); abre ese archivo HTML en tu navegador.

| Para | Escribe | Dónde |
| --- | --- | --- |
| Programar | Pide la tarea con tus palabras | en tu IA, sin comando especial |
| Pasarlo por la fábrica | `/fabrica` o «pásalo por la fábrica» | en Claude Code; el agente también la lanza antes de cada PR (no al cerrar cada tarea pequeña) |
| Retomar una tarea larga | Pide el traspaso (`project-handoff`) | antes de abrir una sesión nueva |
| Cerrar el PR | `/cerrar-memoria` | si el proyecto tiene memoria |

En Claude Code las skills empiezan con `/`. En Codex, con `$`. Los comandos de terminal se ejecutan desde la carpeta donde clonaste el repositorio.

## Antes de empezar

| Herramienta | Para qué | Comprueba con |
| --- | --- | --- |
| Git | Clonar el repositorio | `git --version` |
| Node.js 24 | Ejecuta todos los comandos (la versión debe empezar por v24) | `node --version` |
| Claude Code | Una de las dos terminales | `claude --version` |
| Codex CLI | La otra terminal | `codex --version` |

Opcionales:

| Herramienta | Para qué | Comprueba con |
| --- | --- | --- |
| Antigravity CLI (agy) | Barra, agentes y hooks de Antigravity; también las skills gemini (investigar, analizar, imágenes) | `agy --version` |
| GitHub CLI (gh) | Solo para actualizar la memoria con project-memory sync | `gh --version` |

Necesitas la sesión iniciada en el cliente con el que trabajes. La revisión por varias IA (la fábrica) se lanza antes de cada PR y cuando la pides, con Codex, Claude y Antigravity.

## Instalar (una sola vez)

### 1. Clona el repositorio donde quieras

```sh
git clone https://github.com/Jcabr3ra1/nexakit.git
cd nexakit
```

Cualquier carpeta sirve. Todos los comandos siguientes se ejecutan desde ella. No la borres ni la muevas después: las skills y el servidor apuntan ahí (si la mueves, repite los pasos 4 y 5).

### 2. Instala las dependencias y comprueba

```sh
npm ci --ignore-scripts
npm test
```

`npm test` tarda alrededor de un minuto y debe terminar sin fallos. Es opcional, pero confirma que tu Node y tu copia están bien.

### 3. Abre el asistente por pasos o revisa qué falta

En una terminal interactiva puedes abrir el asistente: te pregunta por las skills de tu proyecto, la memoria y las IA donde dejarlo listo, y con Claude Code elegido también qué mods instalar (paso 7); termina con una sola confirmación. Las compatibles se eligen manualmente; solo se premarcan recomendaciones con escenarios validados para los agentes destino. En la última pantalla, `←` y `→` cambian entre Sí y No, `d` muestra u oculta el detalle, Enter confirma y Retroceso vuelve. El estado del proyecto queda bajo `.agent-toolkit/`. Para desacoplarlo, elige «Quitar nexakit de este proyecto» en el menú que abre `npx nexakit` cuando el proyecto ya está listo, o ejecuta `npx nexakit quitar` (alias `detach`), que no ejecuta nada hasta que añades `--si` o `--apply`.

```sh
npx nexakit                                   # o node bin/nexakit.js (alias: agent-toolkit)
npx nexakit recommend --project .
npx nexakit scan ruta/a/una-skill              # revisa una skill sin ejecutarla
npx nexakit detach --project .                # vista previa de desacoplado
npx nexakit detach --project . --apply        # retira lo acoplado sin tocar archivos propios
```

Si prefieres ejecutar cada comprobación por separado o desde un script:

```sh
node bin/agent-toolkit.js doctor --agent all
```

Comprueba Node, dependencias, Claude Code, Codex, el servidor, las skills y el permiso de Codex. Al principio es normal que marque pendientes: los resuelven los pasos siguientes.

### 4. Enlaza las skills

```sh
node bin/agent-toolkit.js setup --agent all          # vista previa, no escribe
node bin/agent-toolkit.js setup --agent all --apply  # crea los enlaces
```

Enlaza las skills de esta carpeta en `~/.claude/skills` (Claude) y `~/.agents/skills` (Codex). Nunca reemplaza lo que ya existe: si hay un conflicto, lo indica y no toca nada.

### 5. Conecta el servidor en Claude Code y en Codex

```sh
claude mcp add --scope user --transport stdio nexakit-fabrica -- node "$PWD/bin/nexakit-fabrica-mcp.js"
codex mcp add nexakit-fabrica -- node "$PWD/bin/nexakit-fabrica-mcp.js"
```

Es el servidor `nexakit-fabrica`, que ejecuta los recorridos de la fábrica. `setup` imprime estos mismos comandos con tu ruta. Si ya existe uno con ese nombre, no lo repitas.

### 6. Deja que Codex guarde el historial y el consumo de Gemini

```sh
grep -q "^\[sandbox_workspace_write\]" ~/.codex/config.toml 2>/dev/null && echo "Ya tienes la sección: añade la ruta a writable_roots a mano" || printf "\n[sandbox_workspace_write]\nwritable_roots = [\"%s/.agent-toolkit\"]\n" "$HOME" >> ~/.codex/config.toml
```

Codex ejecuta sus comandos en un sandbox que solo deja escribir en el proyecto, y la herramienta Gemini guarda su historial y su consumo en `~/.agent-toolkit`. `doctor` te dice si falta este permiso e imprime el comando con tus rutas.

### 7. Instala los plugins y mods (solo Claude Code)

```text
/plugin marketplace add Jcabr3ra1/nexakit
/plugin install niveles@agent-toolkit
/plugin install nexakit-modelo@agent-toolkit
/plugin install nexakit-sesion@agent-toolkit
/plugin install nexakit-ahorro@agent-toolkit
/plugin install nexakit-lecciones@agent-toolkit
/plugin install nexakit-guardarrailes@agent-toolkit
```

Se escribe *dentro* de Claude Code, no en la terminal, y se aplica al abrir una sesión nueva.

| Plugin | Qué hace |
| --- | --- |
| `niveles` | Cuatro subagentes con capacidad completa (ligero, normal, exigente y alto: sonnet u opus con esfuerzo medio o alto) para delegar sin cambiar `/model`, y seis especialistas por tarea sin tope de pasos (`investigador`, `revisor-de-calidad`, `cierre-de-memoria`, `subir-al-repo`, `sincronizador-docs` y `cazador-de-flakes`; ver «Especialistas por tarea»). |
| `nexakit-modelo` | Panel informativo sobre el prompt: una tarjeta con el modelo, el esfuerzo (con barras como las de cobertura), el acierto de caché y una propuesta de subir de modelo o de esfuerzo solo cuando el mensaje lo pide (nunca bajar ni delegar); debajo, una columna para el contexto, el límite de 5 horas y el semanal, con su medidor y cuándo se reinicia o, si se gasta deprisa, a qué hora se acabaría. El borde se pone ámbar al 60 % o si vas demasiado deprisa, y rojo al 80 %. Si la ventana es pequeña, aún no hay cifras o no es la terminal, queda una línea con lo esencial, sin esa previsión. Al final, solo mientras corre, una línea con el avance de la revisión o el encargo de este proyecto. En la lista de agentes de Claude Code añade a cada subagente su modelo real y sus tokens nuevos. |
| `nexakit-sesion` | Guarda lo que pides en cada proyecto y se lo devuelve a Claude al compactar y al abrir otra sesión; avisa al terminar si llevas más de tres minutos esperando y pide comprobar el código antes de darlo por hecho (`nexakit sesion` lo enseña y apaga cada parte). Además, avisos al 60 % y al 80 % de contexto, el porcentaje de la cuota de 5 h cuando pasa del 70 % y del 90 % (solo informa) y qué conservar al compactar. |
| `nexakit-ahorro` | Opcional y apagado por defecto: con `nexakit ahorro --activar` recorta la salida larga de los comandos y guarda la completa en `~/.nexakit/salidas/`. `nexakit ahorro` dice si está activo y resume lo recortado. |
| `nexakit-lecciones` | Frena comandos que repiten un fallo, apunta tus correcciones, recuerda las que quedaron sin guardar y enseña las lecciones del proyecto al empezar. `nexakit lecciones` las resume, enseña también las que nexakit activó o retiró solo por fallos repetidos, y `--descartar` da por resueltas las pendientes. |
| `nexakit-guardarrailes` | Bloquea comandos destructivos de Bash y PowerShell, borrados de bases de datos o infraestructura, escrituras de archivos sensibles o de secretos y mensajes de commit fuera del formato Conventional Commits. |

Para autorizar una excepción puntual en Bash, antepón `NEXAKIT_PELIGRO=1`, `NEXAKIT_SECRETO=1` o `NEXAKIT_COMMIT=1` al comando, según el bloqueo. En PowerShell se pone justo delante y vale solo para la orden siguiente: `$env:NEXAKIT_PELIGRO='1'; <orden>` (igual con las otras dos). Si lo que se frena borra datos o infraestructura, haz antes una copia. Si el bloqueo ocurre al escribir o editar desde Claude Code, el mod indica que hay que confirmar la operación contigo.

Para actualizarlos después: `/plugin marketplace update agent-toolkit` y reinicia la sesión.

### 8. Crea los agentes de nivel de Codex

```sh
node bin/nexakit.js codex agentes          # vista previa, no escribe
node bin/nexakit.js codex agentes --apply  # crea los que falten
```

Nunca sobrescribe ni borra. Si ya existe uno distinto lo respeta; con `--apply --actualizar` lo aparta como `.anterior-…` antes de crear el nuevo.

### 9. Reinicia Claude Code y Codex y vuelve a revisar

```sh
node bin/agent-toolkit.js doctor --agent all
```

Ambos cargan el servidor y las skills al arrancar. Ahora `doctor` no debe mostrar pendientes: termina con código 0.

Para actualizar más adelante: `git pull --ff-only` y `npm ci --ignore-scripts` dentro del repositorio, y reinicia Claude Code y Codex.

## Primer uso

1. **Tú:** Abre tu IA en la carpeta del proyecto en el que vas a trabajar (no en NexaKit) y pide la tarea con tus palabras.
2. **La sesión principal:** Entiende la tarea, la planifica y decide qué hace ella y qué delega. Lo que se resuelve en uno o dos pasos lo hace ella misma.
3. **Los subagentes de nivel (opcionales):** Ejecutan lo delegado con su propio modelo y esfuerzo (tabla de abajo) y devuelven un informe completo. En Claude Code, `nexakit-modelo` añade a la lista de agentes el modelo que usa cada uno y sus tokens nuevos, que son los que más pesan en la cuota.
4. **La sesión principal:** Comprueba cada informe, integra el resultado y pasa las pruebas antes de darlo por terminado.
5. **Encargos y revisión cruzada:** Claude reparte la implementación independiente entre Codex y Antigravity con `encargar` (también cuando se lo pides con «encárgalo a Codex» o «usa las otras IA»): trabajan en una copia aislada y devuelven un diff. Antes de cada PR —y cuando escribes `/fabrica` o «pásalo por la fábrica» (`$fabrica` en Codex)— el agente pasa el diff por la fábrica en solo lectura (no al cerrar cada tarea pequeña). Si una IA falla, el agente te lo cuenta y sigue con el resto. Solo pide aprobación si el repo trae órdenes en `.nexakit/fabrica.json`.
6. **El director:** Para una tarea de varias piezas, di «encárgate de…» o `/director`: planea, reparte, revisa, prueba y deja una rama lista con su resumen, sin tocar tu repo mientras trabaja. También si escribes el encargo sin más: Claude recibe un aviso cuando parece de varias piezas. [Cómo funciona](../agentes/coordinacion/director.md)
7. **Tú:** Decides si se sube y se fusiona: cada vez, o una sola vez por proyecto con `nexakit subir --activar`. Si el proyecto tiene memoria de Obsidian, `/cerrar-memoria` la pone al día.

El modo tutor, en el que tú escribes el código y la IA te guía paso a paso, solo se activa si lo pides.

### Qué nivel se elige

| Nivel | Claude | Codex | Para qué |
| --- | --- | --- | --- |
| Ligero | `sonnet · medium` | `gpt-6.1-sol · medium` | Comandos, búsquedas, lecturas y cambios mecánicos |
| Normal | `sonnet · high` | `gpt-6.1-sol · high` | Implementar con un diseño claro |
| Exigente | `opus · high` | `gpt-6-astra · high` | Pruebas, casos borde o un fallo acotado |
| Alto | `opus · xhigh` | `gpt-6-astra · xhigh` | Un fallo sutil, seguridad o lo que Exigente no resolvió |

Desde la 0.14.0 los niveles trabajan con capacidad completa: ninguno baja al modelo ligero ni al esfuerzo bajo, y no llevan tope de turnos ni de longitud del informe. Los subagentes son opcionales: sirven para trabajo independiente en paralelo o de larga duración, y la sesión principal puede hacer el trabajo ella misma. Los nombres de Codex salen de `modelos` y pueden cambiar; si el catálogo no ofrece `xhigh`, el nivel alto usa `high`.

### Especialistas por tarea (Claude Code)

El plugin `niveles` trae además seis subagentes que se dividen por trabajo y no por dificultad. Llevan las herramientas que su trabajo necesita (los de solo lectura no editan) y trabajan con esfuerzo alto, sin tope de pasos.

| Especialista | Modelo | Para qué | Límites |
| --- | --- | --- | --- |
| `investigador` | `opus · high` | Busca en fuentes oficiales y separa lo verificado de lo que no | Solo lee y busca en la web |
| `revisor-de-calidad` | `opus · high` | Dictamen con la puerta de calidad antes de un PR | No edita |
| `cierre-de-memoria` | `sonnet · high` | Cierra la memoria y registra cada PR de uno en uno | No sube la bóveda |
| `subir-al-repo` | `sonnet · high` | Commit, push, PR, espera del CI y fusión | Solo si el encargo trae tu «sube al repo» por escrito |
| `sincronizador-docs` | `sonnet · high` | Tras un cambio, señala qué documentación dejó de ser cierta | No edita |
| `cazador-de-flakes` | `sonnet · high` | Dice si un fallo del CI es intermitente mirando el historial | Solo lee; no relanza nada |

Delegar es opcional: úsalo para trabajo independiente en paralelo o de larga duración. Tras `subir-al-repo`, la sesión principal comprueba que todo quedó bien. Tras actualizar el plugin (`/plugin marketplace update agent-toolkit`) usa `/reload-plugins` para que aparezcan.

## Comandos de terminal

### Instalación (`agent-toolkit`)

| Comando | Para qué |
| --- | --- |
| `node bin/agent-toolkit.js doctor --agent all` | Qué falta o qué está mal en la instalación. No cambia nada. |
| `node bin/agent-toolkit.js setup --agent all [--apply]` | Enlaza las skills. Sin `--apply` es vista previa; nunca reemplaza nada. |

### Modelos, consumo y revisión (`nexakit`)

| Comando | Para qué |
| --- | --- |
| `node bin/nexakit.js modelo` | Qué modelos hay y la tabla de niveles vigente. |
| `node bin/nexakit.js codex consumo` | Tokens, caché y tiempo de las llamadas registradas por los hooks de Codex. |
| `node bin/nexakit.js codex agentes [--apply [--actualizar]]` | Crea los agentes de nivel de Codex. Sin `--apply` es vista previa. |
| `node bin/nexakit.js fabrica proponer --base main` | Propone un recorrido de revisión con varias IA. No lanza nada. Un cambio pequeño lleva una revisión corta; `--completa` pide todas las estaciones. |
| `node bin/nexakit.js cuotas [--json]` | Pregunta su cuota a Codex y a Antigravity (sin gastar turnos) y muestra las lecturas, reinicios y bloqueos. `--json` indica la vigencia por IA y ventana. |
| `node bin/nexakit.js fabrica preferencias [--criterio calidad\|barato] [--revision-cruzada sí\|no] [--json]` | Muestra o guarda cómo se elige el modelo de cada estación (por defecto, barato) y si la estación de código la revisan Claude, Codex y Antigravity a la vez (por defecto, sí). |
| `node bin/nexakit.js director empezar\|esperar\|estado\|aceptar\|repetir\|descartar\|continuar\|terminar\|cancelar` | Recorre una tarea entera con Codex y Antigravity en una copia propia y deja una rama con su resumen. La maneja la IA; tú puedes mirar `director estado`. |
| `node bin/nexakit.js subir [--activar\|--desactivar\|--estado]` | Sube la rama, abre el PR y lo fusiona solo si pasan las pruebas de GitHub. Con `--activar` da el permiso para siempre en ese proyecto. [Qué hace y qué no](../agentes/coordinacion/subir-y-actualizar.md) |
| `node bin/nexakit.js sesion [--activar hilo\|aviso\|freno \| --desactivar hilo\|aviso\|freno \| --borrar] [--json]` | Enseña lo último que pediste en este proyecto y cómo quedó, y enciende o apaga el hilo, el aviso al terminar y el freno. `--borrar` olvida las sesiones del proyecto. |
| `node bin/nexakit.js actualizar [--activar\|--desactivar\|--estado]` | Pone la última versión de nexakit en tu equipo sin tocar tus proyectos. Con `--activar` lo hace solo al abrir Claude Code. |
| `node bin/nexakit.js encargar --ia codex\|antigravity\|auto --encargo <archivo.md> [--tipo t] [--dificultad d] [--modelo m] [--esfuerzo e] [--ordenes <archivo.json>] [--tiempo <min>] [--json]` | Delega una tarea de programación en Codex o Antigravity: trabajan en una copia aislada del repo y dejan un diff en `~/.nexakit/encargos/<id>/cambios.diff` para que lo revises y lo apliques con `git apply`; nunca escriben en tu repo. Un encargo de Codex y otro de Antigravity a la vez; los recorridos son exclusivos. Con `--ia auto` reparte por tipo (`--tipo`: `implementar`, `pruebas`, `depurar`, `refactor`, `interfaz` o `documentar`) y ajusta el esfuerzo a la dificultad (`--dificultad`: `facil`, `normal` o `dificil`); usa la versión más nueva de cada modelo y aprende de las valoraciones. |
| `node bin/nexakit.js encargar esperar --id <id> [--tiempo <min>] [--json]` | Espera a que termine un encargo lanzado desde el servidor MCP (`fabrica_encargar`) y muestra su informe y la ruta de `cambios.diff`. Sale con 0 si terminó bien, 1 si falló o su proceso murió y 3 si se agotó la espera (por defecto 130 min). El agente la lanza en segundo plano para enterarse solo. `fabrica esperar --id <id>` hace lo mismo con un recorrido de la fábrica (por defecto 60 min) y muestra la ruta de `consolidado.md`. |
| `node bin/nexakit.js encargar valorar --id <id> --resultado aplicado\|corregido\|descartado [--nota <qué corregiste>]` | Registra cómo terminó la integración con el id que imprime `encargar`. Los siguientes encargos parecidos de ese repo reciben la nota. La elección automática usa estas valoraciones y el criterio global (ver `fabrica preferencias`). Los encargos inválidos, fallidos, con tiempo agotado o sin cambios solo admiten `descartado`. |
| `node bin/nexakit.js fabrica banco planificar [--fase 1\|2] [--estacion e] [--ia codex\|antigravity] [--json]` | Planifica la medición de modelos con casos con fallos sembrados: muestra las llamadas, los tokens estimados y la huella, y guarda el plan en `~/.nexakit/fabrica/banco-plan.json`. No ejecuta nada. Con `--ia` solo planifica modelos de esa IA. La fase 1 mide el esfuerzo más bajo de cada modelo (en Antigravity, la variante más baja de cada modelo base). La fase 2 necesita antes la fase 1. |
| `node bin/nexakit.js fabrica banco ejecutar --huella <huella> [--json]` | Ejecuta el plan guardado si la huella coincide, en primer plano y con progreso; gasta tokens. Suma lo medido a la evidencia, consume el plan al empezar (vale para una sola ejecución) y muestra un resumen por estación. |

La barra de Antigravity guarda su cuota en `~/.nexakit/fabrica/cuotas.json` cuando cambia o cada 60 s, con una caducidad de 6 h. `nexakit cuotas`, `fabrica proponer` y `encargar` preguntan antes su cuota a las dos IA y, si no responden, usan la guardada. Antigravity se considera agotada cuando todos sus grupos de modelos llegan al 95 %.

### Gemini (opcional, requiere agy) (`agent-toolkit-gemini` y barra `agy`)

| Comando | Para qué |
| --- | --- |
| `nexakit antigravity preparar [--salida carpeta] [--apply]` | Genera un plugin válido de Antigravity CLI (`plugin.json`, `hooks.json`, los 10 `agents/*.md`, `settings.statusline.json` y `README.md`) con barra `statusLine`, `guardarrailes`, `ahorro`, `lecciones`, avisos de sesión y comando directo para `/statusline`. |
| `nexakit antigravity agentes [--proyecto] [--salida carpeta] [--apply] [--actualizar]` | Previsualiza, instala o actualiza con respaldo `.bak` los 10 agentes por nivel y especialistas para `agy` (`flash` y `pro`, sin tope de pasos). |
| `nexakit antigravity barra [--sin-color] [--json]` | Renderiza la barra `statusLine` de `agy` (modelo, esfuerzo, recomendación, caché si está disponible, contexto, cuota con hora de reinicio desde el 60 % y subagentes activos). |
| `nexakit antigravity recomendar --tarea "..." [--json]` | Recomienda nivel y familia de modelo Antigravity de forma local sin cambios automáticos. |
| `nexakit antigravity ejecutar -- <programa> [args...]` | Ejecuta el comando conservando el código de salida; con el ahorro activo (`nexakit ahorro --activar`) compacta las salidas largas y lo registra en `~/.nexakit/ahorro.jsonl`. |
| `node bin/agent-toolkit-gemini.js estado` | Versión de `agy` y modelos disponibles. |
| `node bin/agent-toolkit-gemini.js consultar --prompt "tu pregunta"` | Una explicación o respuesta directa. |
| `node bin/agent-toolkit-gemini.js investigar --prompt "tu pregunta"` | Búsqueda web con resumen y fuentes. |
| `node bin/agent-toolkit-gemini.js analizar --prompt "qué quieres saber" --archivo /ruta/informe.pdf` | Lee texto, imágenes, PDF o vídeo (sin audio). Hasta 8 archivos. |
| `node bin/agent-toolkit-gemini.js imagen --prompt "descripción"` | Genera una imagen. Sin vídeo ni audio. |
| `node bin/agent-toolkit-gemini.js historial` | Consultas anteriores. `recuperar --directorio <ruta>` trae un resultado sin volver a llamar al modelo. |

### Memoria de proyecto (opcional) (`project-memory`)

| Comando | Para qué |
| --- | --- |
| `node bin/project-memory.js init <carpeta-nueva> --source <repositorio-del-proyecto> --project-id mi-proyecto --project-name "Mi proyecto"` | Vista previa de una memoria nueva en Obsidian para ese proyecto. `--source` es obligatorio. Con `--apply` la crea. |
| `node bin/project-memory.js connect <bóveda> --agent claude` | Prepara la conexión de la memoria con Claude (o `--agent codex`). Con `--apply` la aplica. |
| `node bin/project-memory.js allow-dir <bóveda>` | Vista previa de declarar la memoria como carpeta permitida de Claude Code en el proyecto (lo hace `npx nexakit` al elegir Claude). Con `--apply` la aplica. |
| `node bin/project-memory.js doctor <bóveda>` | Diagnóstico de la bóveda. |
| `node bin/project-memory.js sync plan <bóveda>` | Qué PR fusionados faltan por registrar en la memoria. |
| `node bin/project-memory.js sync inspect <bóveda> --pr 42` | Evidencia de un PR concreto, solo lectura. |
| `node bin/project-memory.js sync record <bóveda> --pr 42 --outcome documentation-updated --reviewed --summary "Producto actualizado" --note "01-PRODUCTO/Producto.md" --apply` | Registra un PR cuyas notas ya actualizaste: `--note` es obligatorio (repetible) con `documentation-updated`. Si no cambió nada, usa `--outcome no-documentation-change` sin resumen ni notas. Escribe solo con `--apply` y nunca hace commit ni push. |

`<bóveda>` es la carpeta de memoria de un proyecto, la que contiene `project-memory.json`. Solo `--apply` escribe, y nada hace commit ni push.

## Skills

| Skill | Para qué |
| --- | --- |
| `fabrica` | Pasa tus cambios por la fábrica: un recorrido de estaciones con Claude, Codex y Antigravity. La lanza el agente antes de cada PR (no al cerrar cada tarea pequeña), o tú con `/fabrica` o «pásalo por la fábrica». |
| `director` | Lleva una tarea de varias piezas de principio a fin: planea, reparte entre Codex y Antigravity, revisa, prueba y deja una rama con su resumen. Con `/director` o «encárgate de…». |
| `project-handoff` | Escribe la nota de seguimiento para retomar una tarea larga en otra sesión o con otra IA. |
| `gemini <lo que necesitas>` | Usa Gemini para explicar, investigar, analizar archivos o generar una imagen. `investigar` e `imagen` son atajos. Requiere `agy`. |
| `cerrar-memoria` | Tras fusionar un PR, pone al día la memoria de Obsidian del proyecto. Solo si el proyecto tiene `project-memory.json`. |
| `elegir-modelo` | Recomienda y comprueba el modelo y el esfuerzo de Claude Code, Codex y Antigravity con los nombres reales de tu equipo. Se activa sola al empezar una tarea o al preguntar qué modelo usar. |
| `quality-gate` | Puerta de nexakit antes de un PR o de una revisión: requisitos uno por uno, seguridad y diff, sobre la evidencia fresca de Superpowers. |
| `decision-records` | Redacta un registro de decisión con contexto, alternativas y consecuencias. |
| `revisar-skill` | Busca, revisa sin ejecutar y, con tu aprobación, añade skills externas al catálogo. |
| `superpowers:brainstorming`, `writing-plans`, `systematic-debugging`, `test-driven-development`… | Proceso de trabajo de Superpowers, obligatorio: `npx nexakit` lo instala en cada IA. Se activan solas; ver [Superpowers en nexakit](../skills/superpowers-integration.md). |
| `differential-review, frontend-design, mcp-builder, web-design-guidelines, ordenar-proyecto` | Skills recomendadas que también instala `setup`: revisión de seguridad de un cambio, diseño de interfaces, crear servidores MCP, pautas web y ordenar archivos. |

La memoria de Obsidian no se actualiza sola: se hace con `/cerrar-memoria` después de fusionar un PR. `cerrar-avisens` es un alias del mismo cierre.

## Si algo falla

| Síntoma | Qué hacer |
| --- | --- |
| Cambié algo y no se nota | Reinicia Claude Code y Codex. |
| No sé qué falta | `node bin/agent-toolkit.js doctor --agent all` lo dice, con el comando para arreglarlo. |
| `node --version` no empieza por v24 | Instala Node.js 24 (por ejemplo con nvm o Homebrew) y repite `npm ci --ignore-scripts`. |
| `setup` indica un conflicto | Ya tienes una skill con ese nombre. No la reemplaza: revisa la ruta que muestra y decide cuál conservas. |
| Abro Codex con `--profile <nombre>` | Revisa con `doctor --agent codex --perfil-codex <nombre>`: así evalúa el permiso de ese perfil. |
| Moví o volví a clonar la carpeta | Repite `setup --apply` y el registro del servidor desde la nueva carpeta. |
| Gemini no guarda su historial o su consumo desde Codex (error de escritura, EPERM) | Es el sandbox de Codex. Haz el paso «Deja que Codex guarde el historial y el consumo de Gemini». |
| `agentes` dice «ya existe y es distinto» | Es lo esperado. Usa `--apply --actualizar` si quieres reemplazarlo; queda una copia. |
| `sync record` dice BLOCKED | Al repositorio le faltan CI o carpetas de área. Añade la fila a mano en el registro de la bóveda. |
| Gemini no responde o falta una imagen | `agent-toolkit-gemini estado` comprueba `agy`; una imagen tardía se trae con `historial` y `recuperar`. |

## Más información

| Qué | Dónde |
| --- | --- |
| Rastro de cada recorrido de la fábrica | `~/.nexakit/fabrica/<repo>/<id>/` |
| Diff e informe de cada encargo | `~/.nexakit/encargos/<id>/` |
| Fallos repetidos y correcciones de encargos de cada proyecto | `~/.nexakit/aprendizaje/<proyecto>.json` |
| Evidencia y valoraciones de encargos | `~/.nexakit/fabrica/evidencia-encargos.json` |
| Resultados de Gemini | `~/.agent-toolkit/gemini/` |
| Skills | `~/.claude/skills/ (Claude) y ~/.agents/skills/ (Codex), como enlaces al repositorio` |
| Agentes de Codex | `~/.codex/agents/` |
| Memoria de un proyecto | La carpeta que elijas en `project-memory init` (la que contiene `project-memory.json`) |

Límites que conviene recordar:

- El esfuerzo de un agente lo fija su archivo, pero una variable como `CLAUDE_CODE_EFFORT_LEVEL` puede imponerse. El modelo sí se comprobó.
- Los agentes de solo lectura de Codex lo son por instrucción, no por sandbox.
- La skill gemini no sustituye la revisión con varias IA (`/fabrica`); no genera vídeo ni audio; el audio no se analiza.
- Probado en macOS con Node 24, clonando en carpetas distintas. No se ha comprobado en Linux ni en Windows.
- `nexakit ahorro` estima los tokens recortados (caracteres / 4); hay una [medición sin conexión del mod](consolidacion.md#medición-sin-conexión-de-nexakit-ahorro-2026-11-11) (21,8 % menos salida de Bash), pero no una comparación en vivo del ahorro total.
- La recomendación de modelo lee frases en español; con mensajes en otro idioma muestra el valor por defecto.
- Nada se fusiona, se sube ni se despliega sin tu autorización.

### Avanzado

Herramientas internas del servidor `nexakit-fabrica` (solo para depurar):

| Herramienta | Qué hace |
| --- | --- |
| `fabrica_proponer` | Lee el diff y devuelve el recorrido con su huella. No lanza nada. |
| `fabrica_lanzar` | Lanza el recorrido solo si la huella coincide con el `HEAD` y el diff actuales. |
| `fabrica_encargar` | Delega una tarea de programación en Codex o Antigravity con el texto en línea; devuelve un id sin esperar. Admite `tipo` (implementar, pruebas, depurar, refactor, interfaz o documentar) y `dificultad` (facil, normal o dificil). Puede correr a la vez un encargo de Codex y otro de Antigravity; los recorridos son exclusivos. |
| `fabrica_valorar_encargo` | Recibe el id, el resultado y, si hubo que corregir algo, una nota que llega a los siguientes encargos parecidos. Usa `aplicado` si integraste el diff y pasan las pruebas, `corregido` si tuviste que arreglarlo y `descartado` si no sirvió. |
| `fabrica_estado` / `fabrica_resultado` | Consultan el progreso y el resultado de un recorrido o, con su id, de un encargo (informe y ruta de `cambios.diff`). |
| `fabrica_cancelar` | Interrumpe un recorrido o un encargo en curso. |

Más detalle: [instalación, consumo y recuperación](consolidacion.md), [herramientas de Gemini](herramientas-gemini.md) y [primeros pasos](primeros-pasos.md).

### Proyecto limpio

`npx nexakit` ofrece el modo «Proyecto limpio» la primera vez. Selecciona las partes, revisa las órdenes y los
requisitos, y confirma la creación antes del flujo habitual de skills y memoria. Cada parte es opcional. Una
carpeta con archivos obliga a elegir una subcarpeta nueva. Las órdenes y los fallos quedan en
`.agent-toolkit/creacion.log`; no se borran los archivos creados cuando falla una orden. Git es opcional y no se
inicializa dentro de un repositorio existente. No hay una bandera no interactiva para crear proyectos.

Detalles y verificación: [uso](uso.md#crear-un-proyecto-limpio) y [prueba manual](proyecto-limpio-prueba-manual.md).
