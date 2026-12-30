# ctx-budget

Avisa cuando el contexto cruza el 70 % y el 85 % de lo que cabe antes de compactar, pide a
Claude guardar el handoff y, en los proyectos que elijas, reinicia solo la sesión cargada.

- **Para ti:** un toast al 70 % y, al 85 %, un toast con aviso sonoro.
- **Para Claude:** al cruzar cada umbral, el siguiente mensaje que mandes lleva una nota
  (tú no la ves y tu texto no cambia) que le pide actualizar `handoff.md` en la carpeta
  de memoria del proyecto antes de seguir. Es el último momento en que puede escribirlo
  con la conversación entera delante: después de compactar solo queda un resumen.
- Si el contexto baja del umbral (ya se compactó), la nota pendiente se descarta.
- Un comando (`/algo`) no gasta la nota: viaja con el siguiente mensaje normal.

## Reinicio automático

Está apagado. Se activa por proyecto en `~/.claude/ctx-budget.json`, con la ruta exacta de la
carpeta donde abres Claude. El archivo se lee cada vez: no hace falta reiniciar para cambiarlo.

```json
{ "proyectos": ["/ruta/al/proyecto"], "tokens": 190000 }
```

`tokens` es opcional (190000 por omisión; mínimo 100000). Desde 200000, Claude Code también
compacta las sesiones que llevan cerca de una hora quietas: con un límite más alto, se adelantaría.

Para que la compactación automática no se adelante al reinicio, pon también esto en el
`.claude/settings.local.json` del proyecto (vale para las sesiones que abras después):

```json
{ "idleCompaction": false, "autoCompactWindow": 600000 }
```

El primero apaga la compactación en reposo. El segundo la aleja en modelos de un millón de tokens:
por omisión llega cerca de 367 mil, y una sesión que lee mucho código los alcanza en minutos.

1. Al pasar del límite, el mod pide a Claude terminar el paso en curso, actualizar `handoff.md`
   y acabar con la línea `REINICIO LISTO`.
2. Comprueba que el handoff se escribió después de pedirlo y mide entre 200 y 10,000 bytes; que
   no hay subagentes ni tareas en segundo plano (vigilar una página publicada no cuenta; ante una consola
   encendida pide una vez anotar y detener las esperas que no terminan solas); y que no tienes un mensaje a medio escribir.
3. Limpia la conversación en el mismo panel. La sesión nueva recibe el handoff y tus últimos
   mensajes literales, dice `RETOMADO: …` y sigue. Si esperaba una respuesta tuya, repite la
   pregunta y se detiene.

Si el handoff no está bien, pide corregirlo hasta dos veces; después avisa y lo vuelve a pedir pasados
20 minutos. Si algo más lo impide, lo mira cada minuto y a los cinco te avisa del motivo. Cada
decisión queda en `~/.claude/ctx-budget.log`, sin el texto de los mensajes.
Si escribes mientras tanto, tu mensaje manda. La conversación anterior queda guardada (`/resume`).
La compactación automática sigue como red.

**Límites.** Solo funciona en la terminal. Lo que no llegue al handoff ni a los últimos mensajes
no pasa a la sesión nueva, aunque se puede buscar en la anterior. Un `/goal` se pierde al limpiar.
Los mensajes se leen con el hook `hilo.py` de este repo; sin él, la sesión nueva solo tiene el handoff.

Licencia: MIT (ver [../../LICENSE](../../LICENSE)).
