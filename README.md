<div align="center">

<img src="assets/brand/nexakit-readme-hero.png" alt="NexaKit: un comando para preparar tus skills, tu memoria y tus agentes con Claude Code, Codex y Antigravity" width="100%">

# NexaKit

**Tus skills. Tu memoria. Tus IA trabajando juntas.**

[Guía interactiva en 3 pasos](docs/guias/guia-de-comandos.html) · [Documentación](docs/README.md) · [Catálogo](catalogs/skills.json)

</div>

Detecta las tecnologías de tu proyecto (en manifiestos, subcarpetas y `README.md`), sugiere skills compatibles, crea o conecta la memoria del proyecto en Obsidian y deja listas tus IA —**Claude Code, Codex y Antigravity CLI**— con una sola confirmación.

```bash
npx nexakit
```

## Inicio en tres pasos

1. **Requisitos.** Instala **Node.js 24 o superior**, Git y al menos uno de los tres clientes de IA (**Claude Code**, **Codex** o **Antigravity CLI**).
2. **Ejecuta `npx nexakit` en tu proyecto.** Responde tres preguntas breves (skills para el proyecto, memoria en Obsidian e IA donde dejarlo listo; con Claude Code, una cuarta para elegir los mods) y confirma una sola vez. Con `npx nexakit --si` aplica directamente las opciones sugeridas.
3. **Reinicia tu agente y trabaja con normalidad.** No necesitas ningún comando especial para empezar a programar:
   - **Orquesta por niveles:** la sesión principal entiende, planifica, hace el trabajo e integra, y puede delegar en subagentes de nivel (ligero, normal, exigente y alto) con su propio modelo y esfuerzo. Los niveles trabajan con capacidad completa (sonnet u opus con esfuerzo medio, alto o xhigh) y sin tope de turnos. El plugin `niveles` trae además seis especialistas por tarea, con esfuerzo alto y las herramientas que su trabajo necesita: `investigador` (solo lee y busca en fuentes oficiales), `revisor-de-calidad` (dictamen con la puerta de calidad, sin editar), `cierre-de-memoria` (cierra la memoria y registra cada PR), `subir-al-repo` (commit, push, PR, espera del CI y fusión, solo con tu «sube al repo» escrito en el encargo; la sesión principal verifica después que quedó bien), `sincronizador-docs` (tras un PR, señala qué afirmaciones de la documentación ya no son ciertas) y `cazador-de-flakes` (mira el historial del CI para decir si un fallo es intermitente). Delegar es opcional: sirve para trabajo independiente en paralelo o de larga duración, y la sesión principal puede hacer el trabajo ella misma. En la barra cada uno aparece con su nombre, su modelo real, su estado y sus tokens. El modo tutor, en el que tú escribes el código, solo se activa si lo pides.
   - **Revisión cruzada antes de cada PR:** el agente pasa el diff por la fábrica antes de cada PR, con las IA que tengan cuota, y también cuando la pides con `/fabrica` o «pásalo por la fábrica» (no al cerrar cada tarea pequeña). La fábrica propone un recorrido de estaciones (seguridad, pruebas, código…) con la IA y el modelo de cada una, en solo lectura. Los hallazgos se verifican contra el código y llegan en una sola tabla; si falla, lo dice y sigue. La estación de código la revisan Claude, Codex y Antigravity a la vez; un cambio pequeño y sin nada delicado lleva solo la de Claude y una externa. [Cómo funciona](docs/agentes/coordinacion/fabrica.md).
   - **El director:** para una tarea de varias piezas, di «encárgate de…» o `/director`. Claude la planea, la reparte entre Codex y Antigravity, revisa y prueba cada pieza, y te deja una rama lista con el resumen de quién hizo qué. [El director](docs/agentes/coordinacion/director.md)
   - **Equipo con Codex y Antigravity:** Claude se queda con el diseño, lo difícil y la seguridad, y reparte la implementación independiente sin pedir permiso con `nexakit encargar` (o la herramienta `fabrica_encargar`), también cuando lo pides («encárgalo a Codex», «usa las otras IA»). La IA trabaja en una copia aislada del repo y devuelve un diff que el agente revisa, aplica con `git apply` y prueba. Con `--ia auto` reparte por tipo de tarea (`--tipo`) y ajusta el esfuerzo a la dificultad (`--dificultad`), usa la versión más nueva de cada modelo, salta la IA ocupada o sin cuota y aprende de las valoraciones; pueden correr a la vez un encargo de Codex y otro de Antigravity. Si una IA no tiene cuota, Claude sigue solo y lo dice. [Cómo funciona](docs/agentes/coordinacion/fabrica.md#encargar-delegar-código-en-codex-o-antigravity).
   - **Seguimiento automático y cierre:** si una tarea larga queda a medias, escribe o actualiza la nota de seguimiento en la bóveda con `project-handoff`, y al fusionar el cambio se cierra con `/cerrar-memoria` (o `$cerrar-memoria`).

## Comandos

```bash
npx nexakit                                    # Preparar el proyecto (3 preguntas, 4 con Claude Code, y una confirmación)
npx nexakit --si                               # Aplicar directamente las sugerencias
npx nexakit comprobar                          # Comprobar que todo esté bien conectado
npx nexakit quitar                             # Ver qué quitaría del proyecto y de tus IA
npx nexakit quitar --si                        # Quitar lo que nexakit instaló
npx nexakit reparar --desde <ruta>             # Reparar enlaces que apuntan a una copia antigua
npx nexakit memoria <subcomando>               # Operaciones avanzadas de memoria (status, doctor, sync…)
npx nexakit setup --omitir <skill> --apply   # Declarar quitada una skill global que ya no enlazas
npx nexakit setup --reponer <skill> --apply  # Devolver una skill global que quitaste
~/.nexakit/nexakit fabrica proponer --base main  # Proponer un recorrido de revisión (lo lanza después con la huella de la propuesta)
~/.nexakit/nexakit cuotas [--json]  # Consultar ventanas de cuota y agotamientos registrados
~/.nexakit/nexakit encargar --ia codex|antigravity|auto --encargo <archivo.md> [--modelo m] [--esfuerzo e] [--ordenes <archivo.json>] [--tiempo <min>]  # Delega en una copia aislada, imprime el id y devuelve un diff. Auto aprende de las valoraciones
~/.nexakit/nexakit director estado              # Tareas que el director dejó a medias y su paso siguiente (se empieza con /director)
~/.nexakit/nexakit pruebas                      # ¿Las pruebas de esta rama vigilan de verdad lo que cambia? Solo informa
~/.nexakit/nexakit subir --activar             # Subir, abrir el PR y fusionar solo en este proyecto, si las pruebas pasan
~/.nexakit/nexakit actualizar --activar        # Mantener nexakit al día al abrir Claude Code
~/.nexakit/nexakit encargar valorar --id <id> --resultado aplicado|corregido|descartado [--nota "<qué corregiste>"]  # Registra el resultado del encargo
~/.nexakit/nexakit fabrica preferencias --criterio calidad  # Elegir modelos por calidad o por coste; revisión cruzada sí|no
~/.nexakit/nexakit fabrica banco planificar [--ia codex|antigravity]    # Planificar la medición de modelos y ver su coste (no ejecuta nada)
~/.nexakit/nexakit fabrica banco ejecutar --huella <huella>  # Ejecutar el plan aprobado (gasta tokens)
~/.nexakit/nexakit modelo                      # Ver catálogo real de modelos y esfuerzos
~/.nexakit/nexakit ahorro                      # Si el recorte opcional está activo y cuánto recortó
~/.nexakit/nexakit codex auditar               # Revisar contexto y recomendaciones de Codex
~/.nexakit/nexakit codex agentes               # Ver los cuatro niveles y seis especialistas de Codex
~/.nexakit/nexakit codex consumo               # Contadores registrados por los hooks de Codex
~/.nexakit/nexakit codex recomendar --tarea "Escribe pruebas para el parser" # Modelo y esfuerzo sugeridos
~/.nexakit/nexakit sesion [--activar hilo|aviso|freno | --desactivar hilo|aviso|freno | --borrar]  # En qué iba este proyecto; enciende o apaga cada parte y olvida lo guardado
~/.nexakit/nexakit lecciones                   # Correcciones, lecciones vigentes, propuestas y pendientes
~/.nexakit/nexakit lecciones registrar --regla "Pregunta una sola vez" --porque "Cansa a la persona" # Lección común a Claude, Codex y Antigravity
npx nexakit memoria allow-dir <bóveda> --apply # Permitir a Claude Code abrir la memoria desde el proyecto
```

Si quitas a mano el enlace de una skill global que nexakit instaló, `npx nexakit` no la vuelve a crear en esa IA. `frontend-design`, `web-design-guidelines` y `mcp-builder` ya no forman parte de la base global: se instalan por proyecto cuando se detecta su stack.

También puedes instalarlo globalmente con `npm install -g nexakit` y ejecutar `nexakit`. El alias `agent-toolkit` y los subcomandos anteriores (`recommend`, `doctor`, `setup`, `detach`) siguen disponibles por compatibilidad.

## Tecnologías detectadas

NexaKit inspecciona la raíz y las subcarpetas inmediatas del proyecto (`package.json`, `pyproject.toml`, `requirements.txt`, `src-tauri/` y `README.md`):

- **Frontend:** React, Next.js, Tailwind CSS, Astro, Vue y Svelte.
- **Backend y APIs:** Express, Fastify, Hono, Django, FastAPI, Flask y API REST / OpenAPI.
- **Escritorio:** Tauri.
- **Datos:** Supabase, PostgreSQL, Prisma y Drizzle.
- **MCP:** SDK de Model Context Protocol y FastMCP.
- **Pruebas:** Playwright (además de reconocer señales como Node.js, TypeScript y Vitest).

## Skills con contexto

El catálogo incluido contiene **10 skills** con revisión de origen y hashes SHA-256. NexaKit muestra el motivo concreto de cada sugerencia (por ejemplo, qué archivo o `README.md` la activó). Consulta las [fuentes y licencias](docs/skills/fuentes-de-skills.md) o aprende a [ampliar el catálogo](docs/skills/ampliar-catalogo.md).

## Más herramientas

**Codex:** `nexakit codex` audita contexto, prepara la barra nativa y los hooks de
medición y recomendaciones visibles, recorta salidas con un ejecutor explícito
y compara muestras de consumo. La preparación
muestra una vista previa; la activación se revisa por separado y respeta tu
configuración. [Guía de ahorro y consumo](docs/guias/codex-ahorro.md).

`nexakit codex agentes` prepara el equipo nativo: cuatro niveles y seis
especialistas con modelos del catálogo local, vista previa y actualización
con respaldos. [Equipo y delegación en Codex](docs/guias/codex-agentes.md).

**Antigravity CLI (`agy`):** `nexakit antigravity preparar` genera un plugin válido (`plugin.json`, `hooks.json`, los 10 `agents/*.md` de `niveles`, `settings.statusline.json` y `README.md`) con activación manual para la barra `statusLine` (`nexakit antigravity barra`), recomendación al enviar (`PreInvocation`), `guardarrailes`, `ahorro` (`nexakit antigravity ejecutar`), `lecciones` y avisos de `sesión` (60 % / 80 % de contexto y 70 % / 90 % de cuota, y si hay un hilo guardado de Claude Code); `nexakit antigravity agentes` instala o actualiza los 10 perfiles directamente en `~/.gemini/config/agents/` o `.agents/agents/`.

Los mods de Claude Code se instalan *dentro* de Claude Code: `/plugin marketplace add Jcabr3ra1/nexakit` y luego `/plugin install <nombre>@agent-toolkit` para `niveles`, `nexakit-modelo`, `nexakit-sesion`, `nexakit-ahorro`, `nexakit-lecciones` y `nexakit-guardarrailes` ([paso 7 de la guía](docs/guias/guia-de-comandos.md#7-instala-los-plugins-y-mods-solo-claude-code)).


- **La fábrica de revisión.** Estaciones con Claude Code, Codex y Antigravity en solo lectura; se lanza antes de cada PR y cuando la pides (`/fabrica`). [La fábrica](docs/agentes/coordinacion/fabrica.md).
- **Memoria por proyecto.** Contexto separado del código y conectado en solo lectura mediante MCP, con seguimiento de tareas largas y cierre con `/cerrar-memoria`. [Crear una memoria](docs/memoria/project-memory-init.md).
- **Barra de modelo y uso.** El mod `nexakit-modelo` dibuja sobre el prompt una tarjeta con el modelo, el esfuerzo y el acierto de caché y, debajo, una columna para el contexto, el límite de 5 h y el semanal: cifra, medidor y cuándo se reinicia, en tu hora local. Si al ritmo que llevas el cupo se acabaría antes, avisa de la hora aproximada; es una estimación con lo gastado hasta ahora. El borde se pone ámbar o rojo cuando algo aprieta. En ventanas pequeñas, sin cifras todavía o fuera de la terminal queda una línea con lo esencial, sin esa previsión. Es informativa: no cambia nada, no veta subagentes y no empuja a ahorrar. Solo propone subir de modelo o de esfuerzo cuando el mensaje lo pide (un fallo difícil, un diseño); nunca propone bajar, delegar ni abrir una sesión nueva para ahorrar. Mientras corre una revisión o un encargo de este proyecto añade una sola línea (`◇ revisión 1/4 · seguridad, pruebas · 520k`), que desaparece al terminar y no sale en sesiones de otros proyectos. Los subagentes no se repiten ahí: su modelo real y sus tokens nuevos (entrada nueva, escritura en caché y salida) salen en la lista de agentes de Claude Code. No equivalen exactamente a lo que gastas de tu cuota de 5 h, que sigue marcando el indicador `5h`.
- **Subir y actualizar solo (opcional).** Con `nexakit subir --activar`, los cambios de ese proyecto se suben y se fusionan sin preguntarte, solo si pasan las pruebas de GitHub; con `nexakit actualizar --activar`, nexakit se pone al día al abrir Claude Code. [Qué hacen y qué no](docs/agentes/coordinacion/subir-y-actualizar.md).
- **El hilo que no se pierde.** El mod `nexakit-sesion` guarda solo, en tu equipo, lo que pides en cada proyecto: Claude lo recupera al compactar y al abrir otra sesión, y tú ves en tres líneas cómo quedó. También te avisa al terminar si llevas rato esperando y no deja dar por hecho un cambio de código que nadie ejecutó. `nexakit sesion` lo enseña, también a Codex y Antigravity, y apaga cada parte. [Detalles](plugins/nexakit-sesion/README.md).
- **Aviso de sesión y de tarea grande.** El mod `nexakit-sesion` le recuerda a Claude la skill `director` cuando tu encargo parece de varias piezas, avisa al 60 % y al 80 % de contexto cuándo conviene abrir una sesión nueva, le dice al modelo el porcentaje de la cuota de 5 h cuando pasa del 70 % y del 90 % (solo informa, sin rebajar niveles ni serializar subagentes) y, al compactar, indica al resumen qué no puede perder (rama, archivos, decisiones, pendientes y comprobaciones).
- **Aprender de los errores.** El mod `nexakit-lecciones` frena un comando que acaba de fallar igual (si nada cambió desde entonces), pide parar y cambiar de enfoque cuando el mismo tipo de error sale tres veces, y cuando un mensaje tuyo corrige algo pide registrar la lección en el almacén común (`nexakit lecciones registrar`), que comparten Claude, Codex y Antigravity. Apunta las correcciones y, si alguna quedó sin guardar, la recuerda una vez en la sesión siguiente; `nexakit lecciones` las resume. Además, si las revisiones de la fábrica encuentran el mismo tipo de fallo en tres trabajos de un proyecto, activa sola una lección para ese proyecto y la retira si no lo reduce ([detalles](docs/agentes/coordinacion/fabrica.md#lo-que-aprende-solo-de-cada-proyecto)). Para repetir a propósito, pon `NEXAKIT_REPETIR=1` delante del comando.
- **Ahorro de tokens (opcional, apagado por defecto).** nexakit trabaja en modo completo: no recorta la salida de los comandos. Con `nexakit ahorro --activar`, el mod `nexakit-ahorro` y los hooks de Codex y Antigravity recortan la salida larga (más de 120 líneas) a su principio, su final y las líneas con fallos, y guardan la completa en `~/.nexakit/salidas/`; `NEXAKIT_SALIDA=completa` delante de un comando la deja entera. `nexakit ahorro --desactivar` vuelve al modo completo y `nexakit ahorro` resume cuánto se recortó.
- **Guardarraíles.** El mod `nexakit-guardarrailes` bloquea comandos destructivos de Bash y PowerShell, los que borran bases de datos o infraestructura, la escritura de archivos sensibles o de contenido que reconoce como secreto, y los commits con mensajes que se apartan de Conventional Commits. [Reglas y excepciones](plugins/nexakit-guardarrailes/README.md). Antigravity y Codex aplican las mismas reglas con su gancho `PreToolUse` ([en Codex](docs/guias/codex-ahorro.md#guardarraíles)).
- **Guía interactiva.** Los tres pasos de inicio, buscador de comandos copiables y resolución de problemas. Abre [la guía HTML](docs/guias/guia-de-comandos.html) en tu navegador.
- **Catálogo ampliable.** Incorpora skills y comprueba sus archivos con `npm run catalog:validate`. [Añadir una skill](docs/skills/ampliar-catalogo.md).

## Requisitos

**Node.js 24 o superior** y una terminal interactiva para el asistente (o `--si` en modo no interactivo).

Para contribuir: [desarrollo local, pruebas y empaquetado](docs/guias/desarrollo.md).

## Licencia

[MIT](LICENSE). Las skills incorporadas conservan sus licencias originales.

### Empezar desde una carpeta vacía

Ejecuta `npx nexakit` y elige **Proyecto limpio**. Selecciona frontend, backend, base de datos o app móvil; las
partes son opcionales. NexaKit muestra las órdenes y requisitos antes de descargar los generadores oficiales,
instalar las dependencias y comprobar lo creado. Después continúa con skills, memoria y agentes.

Una sola parte ocupa la raíz; varias usan `frontend/`, `backend/` y `movil/`. Si ya hay archivos, exige una
subcarpeta nueva. Git es opcional. Ante un fallo conserva lo creado y el registro `.agent-toolkit/creacion.log`.
Lee la [guía de uso](docs/guias/uso.md#crear-un-proyecto-limpio) y la
[comprobación manual](docs/guias/proyecto-limpio-prueba-manual.md).
