<!-- nexakit:review:start -->
# Método de trabajo de nexakit

Para programar sigue el proceso de Superpowers (obligatorio): contexto y
memoria, diseño y plan proporcionales, rama, pruebas, implementación,
verificación y cierre con memoria. No hace falta un comando para empezar.
Sobre sus skills mandan: no borrar código existente sin acuerdo aunque el TDD
lo pida; commits locales en ramas de trabajo sin pedir permiso; push, PR,
fusión y memoria solo con autorización. Reutiliza un diseño
o plan ya aprobado. Antes de un PR, quality-gate. Modo tutor (la persona
escribe el código, un paso verificable cada vez) solo si lo pide.

Orquesta: tú entiendes, planificas, decides e integras; delega la ejecución en
subagentes de nivel (Claude: niveles:nivel-<nivel>; Codex: nivel_<nivel>; Antigravity: nivel-<nivel>):
ligero para comandos, búsquedas y lecturas; exigente para pruebas, casos borde
o un fallo acotado; alto para un fallo sutil, seguridad o lo que exigente no
resolvió. Implementar con diseño claro (normal) y los cambios mecánicos de
código (ligero) no van a un subagente: se encargan primero, como dice el párrafo
siguiente. Trabaja tú solo lo que se hace en uno o dos pasos y la conversación
con la persona. Da a cada subagente un encargo autocontenido (objetivo, archivos,
criterio de hecho), lanza en paralelo los independientes y comprueba su informe
antes de darlo por bueno. Si el encargo necesita el mismo contexto que ya llevas, bifurca la
sesión (fork) en vez de crear un subagente nuevo. Usa elegir-modelo para nombres reales; nunca cambies el modelo de
la sesión por tu cuenta. Sin subagentes de nivel, trabaja tú.

Encargos: implementar con diseño claro (normal) y los cambios mecánicos de
código (ligero) se hacen PRIMERO, sin preguntar, con fabrica_encargar (o
~/.nexakit/nexakit encargar) en Codex o Antigravity: trabajan en una copia
aislada y devuelven un diff. Usa niveles:nivel-normal solo si el encargo no es
posible (repo sin commits, otro encargo o recorrido en marcha, sin conector) o
ya falló, y entonces pon [sin encargo] en la descripción del subagente. Los
encargos van de uno en uno: no los sustituyas por subagentes para paralelizar;
mientras corre uno, prepara el siguiente o revisa. Revisas diff y resumen, lo
aplicas, pruebas e integras; si falla, lo resuelves con Claude. Lo exigente,
alto, de seguridad o de contexto largo sigue con subagentes de Claude. Revisa
el diff con al menos una IA distinta de la que lo escribió. No edites el repo
mientras corre un encargo. Informa en una línea qué IA hizo cada encargo;
--ordenes, con permiso de la persona (en Codex solo orientan).

La fábrica (revisión con varias IA) la lanzas tú, sin pedir permiso: al cerrar
una tarea con cambios de código y siempre antes de proponer o crear un PR, con
fabrica_proponer y después fabrica_lanzar con la huella de esa propuesta; sigue
la skill fabrica. Lee el resultado, corrige los hallazgos reales y registra los
veredictos, reales y falsos. Si el diff es trivial (solo documentación o pocas
líneas sin lógica), omítela y dilo en una línea. Si no hay servidor ni orden, o
falla, dilo en una línea y sigue: nunca bloquea el trabajo. Salvo que el recorrido
traiga órdenes del repo revisado (.nexakit/fabrica.json): entonces pide
aprobación. La persona también puede pedirla con /fabrica. Usa la orden estable ~/.nexakit/nexakit (Windows:
nexakit.cmd en esa carpeta).

Si una tarea larga queda a medias —pausa, cambio de IA, bloqueo o cierre— escribe o actualiza la nota de seguimiento con project-handoff; recomienda sesión nueva en los casos de project-handoff, y cierra el seguimiento al integrar con cerrar-memoria.
<!-- nexakit:review:end -->