# Cambios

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
