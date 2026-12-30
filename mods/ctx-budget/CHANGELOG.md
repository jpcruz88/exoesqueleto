# Cambios

## 0.3.7

- Una espera que no termina sola (mensajes, vigilancias en consola) ya no frena el reinicio para siempre. El
  pedido de cierre dice que se anote cómo relanzarla y se detenga; si aun así queda una consola encendida,
  se pide una vez más. El trabajo que sí termina se sigue esperando. Antes la sesión llegaba al tope y se
  compactaba.

## 0.3.6

- El reinicio sigue activo aunque un `cd` mueva la sesión a una subcarpeta del proyecto. Antes se apagaba
  sin avisar.

## 0.3.5

- El aviso de una tarea en segundo plano que acaba mientras Claude cierra ya no cancela el cierre. Antes
  se volvía a pedir con cada aviso y la sesión podía compactarse sin llegar a reiniciarse.

## 0.3.4

- Con dos reinicios seguidos sin que el usuario escriba, la sesión nueva recibe también los mensajes
  literales de antes. Hasta ahora llegaba sin ninguno y solo quedaba lo que dijera el handoff.

## 0.3.3

- Si la sesión se llena durante la pausa de 20 minutos entre reinicios, el mod la mira al acabar la
  pausa aunque esté quieta.

## 0.3.2

- Las vigilancias (`monitor`), como la de una página publicada, ya no frenan el reinicio: no terminan
  nunca. Comandos, subagentes y workflows lo siguen frenando.
- La sesión nueva recibe solo los mensajes literales: la lista de archivos y el último resumen ocupaban
  su lugar.
- El registro dice de qué tipo son las tareas que se esperan.

## 0.3.1

- Si algo impide limpiar (un subagente, una tarea, un mensaje a medio escribir, un diálogo o un
  error), lo vuelve a mirar cada minuto sin límite. Antes se rendía a los 30 minutos y, con la
  sesión quieta, no lo intentaba más; un error al comprobar lo detenía sin avisar.
- A los cinco minutos de espera avisa del motivo, una vez.
- Anota cada decisión en `~/.claude/ctx-budget.log`, sin el texto de los mensajes.

## 0.3.0

- **Reinicio automático, apagado por omisión.** En los proyectos de `~/.claude/ctx-budget.json`,
  al pasar de 190 mil tokens pide a Claude cerrar el paso en curso y guardar el handoff. Cuando
  Claude da la señal y el mod comprueba que el handoff es nuevo y que no queda nada corriendo ni
  un mensaje a medio escribir, limpia la conversación y la sesión nueva sigue sola. Ante la duda
  no limpia: avisa y lo vuelve a intentar a los 20 minutos.
- Los avisos del 70 % y el 85 % cuentan hasta donde Claude Code compacta (unos 367 mil tokens),
  no hasta la ventana del modelo. Con un modelo de 1 millón no salían nunca.

## 0.2.0

- Al cruzar el 70 % o el 85 %, el siguiente mensaje del usuario lleva una nota para
  Claude que le pide actualizar `handoff.md` antes de seguir. Antes el handoff dependía
  de que Claude se acordara «al cerrar»: se escribió en 4 de 63 proyectos. La nota no
  se muestra al usuario ni cambia su texto, y se descarta si el contexto ya bajó.

## 0.1.0

- Toast al 70 % y toast con aviso sonoro al 85 %.
