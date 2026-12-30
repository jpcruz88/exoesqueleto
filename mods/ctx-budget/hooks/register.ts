import type { EngineInterface, Register } from 'claude-code'
import { PAUSA, confirma, daSenal, leerConfig, motivoParaEsperar, muyPronto, rutaHandoff, textoArranque, textoCierre, textoCorreccion, textoDetener, ultimosMensajes } from './reinicio'
import { evaluar, notaHandoff, porcentajeReal, type Armado } from './umbrales'

const MINUTO = 60_000
/** Cada cuánto se mira el contexto dentro de un turno largo. */
const CADA = 20_000
/** Minutos esperando tras los que se avisa por qué no se ha reiniciado. */
const AVISO_ESPERA = 5
const RENGLONES_MAX = 300
const CORRECCIONES_MAX = 2
const MENSAJES_MAX = 6000

/** El cierre pedido a Claude: cuándo, cuántas veces se corrigió y qué intento de limpiar está vigente. */
type Cierre = { pedidoAt: number; correcciones: number; intento: number; motivo: string; detener: boolean }
type Estado = {
  cierre: Cierre | null
  intentos: number
  /** Tipo de cada tarea en segundo plano al terminar el último turno. */
  tareas: string[]
  miradoAt: number
  /** Cuándo se reinició, o se desistió, por última vez. */
  ultimoAt: number
  porConfirmar: boolean
  /** Ya hay un reloj puesto para mirar el contexto al acabar la pausa. */
  repaso: boolean
  /** Los mensajes literales con que arrancó la sesión que abrió el último reinicio. */
  pasados: { sesion: string; mensajes: string } | null
}

async function rutas($: EngineInterface) {
  // Windows no siempre define HOME.
  const casa = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || ''
  // La raíz, no cwd: un `cd` mueve cwd y el proyecto dejaría de reconocerse.
  const raiz = await $.session.root()
  const texto = await $.fs.read(`${casa}/.claude/ctx-budget.json`).catch(() => undefined)
  return { casa, handoff: rutaHandoff(casa, raiz), config: leerConfig(texto, raiz) }
}

/** Anota en `~/.claude/ctx-budget.log` qué decidió y por qué. Nunca lo que dicen los mensajes. */
async function anotar($: EngineInterface, texto: string) {
  try {
    const { casa } = await rutas($)
    const archivo = `${casa}/.claude/ctx-budget.log`
    const [ahora, sesion, raiz, antes] = await Promise.all([
      $.clock.now(), $.session.id(), $.session.root(), $.fs.read(archivo).catch(() => ''),
    ])
    const renglones = [...String(antes).split('\n').filter(Boolean), `${new Date(ahora).toISOString()} ${sesion.slice(0, 8)} ${raiz}: ${texto}`]
    await $.fs.write(archivo, `${renglones.slice(-RENGLONES_MAX).join('\n')}\n`)
  } catch (error) {
    $.ui.log(`ctx-budget: no se pudo anotar «${texto}»: ${String(error)}`)
  }
}

async function avisar($: EngineInterface, texto: string) {
  $.ui.toast(texto)
  await $.ui.notify(texto, { title: 'ctx-budget' })
}

/** Avisa y suelta el cierre; se vuelve a pedir pasado un rato. */
async function desistir($: EngineInterface, s: Estado, texto: string) {
  s.cierre = null
  s.ultimoAt = await $.clock.now()
  await anotar($, texto)
  await avisar($, texto)
}

async function pedirCierre($: EngineInterface, s: Estado, tokens: number | undefined) {
  if (tokens === undefined || s.cierre !== null) return
  const ahora = await $.clock.now()
  if (muyPronto(ahora, s.ultimoAt)) {
    // Una sesión quieta no vuelve a medir: sin este reloj, se compactaría sola antes de pedirlo.
    if (!s.repaso) {
      s.repaso = true
      $.clock.after(s.ultimoAt + PAUSA - ahora, async () => {
        s.repaso = false
        await pedirCierre($, s, (await $.session.usage()).context.tokens)
      })
    }
    return
  }
  const { config, handoff } = await rutas($)
  if (config === null || tokens < config.tokens || s.cierre !== null) return
  s.cierre = { pedidoAt: ahora, correcciones: 0, intento: 0, motivo: '', detener: false }
  void anotar($, `se pidió cerrar con ${Math.round(tokens / 1000)} mil tokens`)
  $.ui.toast('Sesión cargada: se guarda el handoff y se abre limpia')
  // Desde un reloj: dentro de un tool.call, Claude Code no admite el mensaje.
  $.clock.after(0, async () => {
    try {
      await $.prompt.submit({ text: textoCierre(tokens, handoff), wait: false })
    } catch (error) {
      s.cierre = null
      await anotar($, `no se pudo pedir el cierre: ${String(error)}`)
    }
  })
}

/** Lo que solo necesita tiempo se vuelve a mirar cada minuto, sin límite: la sesión quieta no tiene otro aviso. */
async function esperar($: EngineInterface, s: Estado, intento: number, vez: number, motivo: string) {
  if (s.cierre === null || s.cierre.intento !== intento) return
  $.clock.after(MINUTO, () => intentar($, s, intento, vez + 1))
  if (s.cierre.motivo !== motivo) {
    s.cierre.motivo = motivo
    await anotar($, `espera: ${motivo}`)
  }
  if (vez === AVISO_ESPERA) await avisar($, `La sesión espera para reiniciarse: ${motivo}`)
}

/** Un error al comprobar no puede dejar el reinicio a medias y en silencio. */
async function intentar($: EngineInterface, s: Estado, intento: number, vez: number) {
  try {
    await comprobar($, s, intento, vez)
  } catch (error) {
    await esperar($, s, intento, vez, String(error))
  }
}

/** Limpia si todo está en orden; si no, pide corregir o espera. */
async function comprobar($: EngineInterface, s: Estado, intento: number, vez: number) {
  if (s.cierre === null || s.cierre.intento !== intento) return
  const { casa, handoff } = await rutas($)
  const [archivo, agentes, caja] = await Promise.all([
    $.fs.stat(handoff).catch(() => null), $.agent.list(), $.prompt.read(),
  ])
  if (s.cierre === null || s.cierre.intento !== intento) return
  const motivo = motivoParaEsperar({
    handoffAt: archivo?.mtimeMs ?? null,
    handoffTamano: archivo?.size ?? 0,
    pedidoAt: s.cierre.pedidoAt,
    agentes: agentes.filter(a => a.status === 'running' || a.status === 'pending' || a.status === 'waiting').length,
    tareas: s.tareas,
    borrador: caja.text,
    puedeDetener: !s.cierre.detener,
  })
  if (motivo?.corrige === 'detener') {
    s.cierre.detener = true
    // Vuelve a esperar la señal: el aviso de una tarea detenida no debe cancelar el cierre.
    s.cierre.intento = 0
    await anotar($, `se pidió corregir: ${motivo.texto}`)
    await $.prompt.submit({ text: textoDetener(motivo.texto, handoff) }).catch(() => undefined)
    return
  }
  if (motivo?.corrige === 'claude') {
    if (s.cierre.correcciones >= CORRECCIONES_MAX) return desistir($, s, `No se reinició la sesión: ${motivo.texto}`)
    s.cierre.correcciones++
    await anotar($, `se pidió corregir: ${motivo.texto}`)
    await $.prompt.submit({ text: textoCorreccion(motivo.texto, handoff) }).catch(() => undefined)
    return
  }
  if (motivo !== null) return esperar($, s, intento, vez, motivo.texto)
  const anterior = await $.session.id()
  const hilo = await $.process.run(['python3', `${casa}/.claude/hooks/hilo.py`, 'ver', anterior]).catch(() => null)
  const previos = s.pasados?.sesion === anterior ? s.pasados.mensajes : ''
  const mensajes = ultimosMensajes(hilo?.exitCode === 0 ? hilo.stdout : '', MENSAJES_MAX, previos)
  if (s.cierre === null || s.cierre.intento !== intento) return
  const freno = await $.session.load({ messages: [] }).then(r => r.skip, error => String(error))
  if (freno !== undefined && await $.session.id() === anterior) return esperar($, s, intento, vez, freno)
  // Desde aquí la conversación ya está limpia: repetir el intento la borraría otra vez.
  s.cierre = null
  try {
    s.ultimoAt = await $.clock.now()
    s.porConfirmar = true
    s.pasados = { sesion: await $.session.id(), mensajes }
    await anotar($, `reiniciada; seguía a ${anterior.slice(0, 8)}`)
    await $.prompt.submit({ text: textoArranque(anterior, mensajes, handoff) })
  } catch (error) {
    await desistir($, s, `El reinicio de la sesión falló: ${String(error)}. Escribe «sigue con el handoff».`)
  }
}

export const register: Register = on => {
  const s: Estado = { cierre: null, intentos: 0, tareas: [], miradoAt: 0, ultimoAt: -Infinity, porConfirmar: false, repaso: false, pasados: null }
  let armado: Armado = {}
  /** Umbral cruzado cuya nota de handoff aún no ha viajado con un mensaje. */
  let pendiente: number | undefined

  on('session.measure', async ($, e, next) => {
    const r = evaluar(porcentajeReal(e.context), armado)
    armado = r.armado

    for (const umbral of r.avisar) {
      pendiente = umbral
      if (umbral === 70) {
        $.ui.toast('Contexto al 70 %: considera compactar')
      } else {
        // El toast es lo que se lee; notify solo suma el aviso sonoro (terminal_bell no muestra texto).
        await avisar($, 'Contexto al 85 %: compacta ya')
      }
    }
    // Bajó del umbral (se compactó): ya no hay contexto completo que guardar.
    if (pendiente !== undefined && !armado[pendiente]) pendiente = undefined

    await pedirCierre($, s, e.context.tokens)
    return next(e)
  })

  // Un turno largo puede llenar el contexto sin terminar: se mira también entre herramientas.
  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined && s.cierre === null) {
      const ahora = await $.clock.now()
      if (ahora - s.miradoAt >= CADA) {
        s.miradoAt = ahora
        await pedirCierre($, s, (await $.session.usage()).context.tokens)
      }
    }
    return r
  })

  on('classic.Stop', ($, e, next) => {
    s.tareas = (e.background_tasks ?? []).map(t => t.type)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    if (s.porConfirmar) {
      s.porConfirmar = false
      const textos = (await $.session.messages()).filter(m => m.role === 'assistant').map(m => m.text)
      const retomo = confirma([...textos, e.answer])
      await anotar($, retomo ? 'retomó el trabajo' : 'no confirmó que retomó el trabajo')
      if (!retomo) await avisar($, 'La sesión nueva no confirmó que retomó el trabajo: revísala')
    }
    if (s.cierre !== null && e.reason === 'answer' && daSenal(e.answer)) {
      const intento = ++s.intentos
      s.cierre.intento = intento
      // Fuera del hook: Claude Code no deja limpiar mientras el turno termina.
      $.clock.after(500, () => intentar($, s, intento, 0))
    }
    return r
  })

  on('session.compact', ($, e, next) => {
    if (e.agentId === undefined && e.trigger !== 'precompute') {
      if (s.cierre !== null) void anotar($, 'se compactó antes de reiniciar')
      s.cierre = null
    }
    return next(e)
  })

  // La nota viaja con el siguiente mensaje del usuario: Claude la lee, el usuario no la ve
  // y el texto que escribió queda intacto. Un comando no la gasta.
  on('prompt.submit', ($, e, next) => {
    if (e.origin?.kind === 'plugin' && e.origin.name === 'ctx-budget') return next(e)
    // Una tarea que acaba antes de la señal entra en este mismo cierre: volver a pedirlo solo gasta contexto.
    if (e.origin?.kind === 'task-notification' && s.cierre?.intento === 0) return next(e)
    // Algo nuevo entró: el handoff ya no lo cuenta, así que el cierre se vuelve a pedir después.
    if (s.cierre !== null) void anotar($, `se canceló: entró un mensaje (${e.origin?.kind ?? 'sin origen'})`)
    s.cierre = null
    if (pendiente === undefined || e.command) return next(e)
    const nota = notaHandoff(pendiente)
    pendiente = undefined
    return next({ ...e, context: [...(e.context ?? []), nota] })
  })
}
