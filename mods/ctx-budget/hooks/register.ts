import type { EngineInterface, Register } from 'claude-code'
import { confirma, daSenal, leerConfig, motivoParaEsperar, muyPronto, rutaHandoff, textoArranque, textoCierre, textoCorreccion, ultimosMensajes } from './reinicio'
import { evaluar, notaHandoff, porcentajeReal, type Armado } from './umbrales'

const MINUTO = 60_000
/** Cada cuánto se mira el contexto dentro de un turno largo. */
const CADA = 20_000
const REINTENTOS_MAX = 30
const CORRECCIONES_MAX = 2
const MENSAJES_MAX = 6000

/** El cierre pedido a Claude: cuándo, cuántas veces se corrigió y qué intento de limpiar está vigente. */
type Cierre = { pedidoAt: number; correcciones: number; intento: number }
type Estado = {
  cierre: Cierre | null
  intentos: number
  /** Tareas en segundo plano al terminar el último turno. */
  tareas: number
  miradoAt: number
  /** Cuándo se reinició, o se desistió, por última vez. */
  ultimoAt: number
  porConfirmar: boolean
}

async function rutas($: EngineInterface) {
  // Windows no siempre define HOME.
  const casa = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || ''
  const cwd = await $.session.cwd()
  const texto = await $.fs.read(`${casa}/.claude/ctx-budget.json`).catch(() => undefined)
  return { casa, handoff: rutaHandoff(casa, cwd), config: leerConfig(texto, cwd) }
}

async function avisar($: EngineInterface, texto: string) {
  $.ui.toast(texto)
  await $.ui.notify(texto, { title: 'ctx-budget' })
}

/** Avisa y suelta el cierre; se vuelve a pedir pasado un rato. */
async function desistir($: EngineInterface, s: Estado, texto: string) {
  s.cierre = null
  s.ultimoAt = await $.clock.now()
  await avisar($, texto)
}

async function pedirCierre($: EngineInterface, s: Estado, tokens: number | undefined) {
  if (tokens === undefined || s.cierre !== null) return
  const ahora = await $.clock.now()
  if (muyPronto(ahora, s.ultimoAt)) return
  const { config, handoff } = await rutas($)
  if (config === null || tokens < config.tokens || s.cierre !== null) return
  s.cierre = { pedidoAt: ahora, correcciones: 0, intento: 0 }
  $.ui.toast('Sesión cargada: se guarda el handoff y se abre limpia')
  // Desde un reloj: dentro de un tool.call, Claude Code no admite el mensaje.
  $.clock.after(0, async () => {
    try {
      await $.prompt.submit({ text: textoCierre(tokens, handoff), wait: false })
    } catch (error) {
      s.cierre = null
      $.ui.log(`ctx-budget: no se pudo pedir el cierre: ${String(error)}`)
    }
  })
}

/** Limpia si todo está en orden; si no, pide corregir, espera un minuto o se rinde avisando. */
async function intentar($: EngineInterface, s: Estado, intento: number, vez: number) {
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
  })
  if (motivo?.corrige === 'claude') {
    if (s.cierre.correcciones >= CORRECCIONES_MAX) return desistir($, s, `No se reinició la sesión: ${motivo.texto}`)
    s.cierre.correcciones++
    await $.prompt.submit({ text: textoCorreccion(motivo.texto, handoff) }).catch(() => undefined)
    return
  }
  if (motivo !== null) {
    if (vez >= REINTENTOS_MAX) return desistir($, s, `No se reinició la sesión: ${motivo.texto}`)
    $.clock.after(MINUTO, () => intentar($, s, intento, vez + 1))
    return
  }
  await reiniciar($, s, casa, handoff)
}

async function reiniciar($: EngineInterface, s: Estado, casa: string, handoff: string) {
  try {
    const anterior = await $.session.id()
    const hilo = await $.process.run(['python3', `${casa}/.claude/hooks/hilo.py`, 'ver', anterior]).catch(() => null)
    const mensajes = hilo !== null && hilo.exitCode === 0 ? ultimosMensajes(hilo.stdout, MENSAJES_MAX) : ''
    const r = await $.session.load({ messages: [] })
    if (r.skip !== undefined) return await desistir($, s, `No se reinició la sesión: ${r.skip}`)
    s.cierre = null
    s.ultimoAt = await $.clock.now()
    s.porConfirmar = true
    await $.prompt.submit({ text: textoArranque(anterior, mensajes, handoff) })
  } catch (error) {
    await desistir($, s, `El reinicio de la sesión falló: ${String(error)}. Escribe «sigue con el handoff».`)
  }
}

export const register: Register = on => {
  const s: Estado = { cierre: null, intentos: 0, tareas: 0, miradoAt: 0, ultimoAt: -Infinity, porConfirmar: false }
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
    s.tareas = (e.background_tasks ?? []).length
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    if (s.porConfirmar) {
      s.porConfirmar = false
      const textos = (await $.session.messages()).filter(m => m.role === 'assistant').map(m => m.text)
      if (!confirma([...textos, e.answer])) await avisar($, 'La sesión nueva no confirmó que retomó el trabajo: revísala')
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
    if (e.agentId === undefined && e.trigger !== 'precompute') s.cierre = null
    return next(e)
  })

  // La nota viaja con el siguiente mensaje del usuario: Claude la lee, el usuario no la ve
  // y el texto que escribió queda intacto. Un comando no la gasta.
  on('prompt.submit', ($, e, next) => {
    if (e.origin?.kind === 'plugin' && e.origin.name === 'ctx-budget') return next(e)
    // Algo nuevo entró: el handoff ya no lo cuenta, así que el cierre se vuelve a pedir después.
    s.cierre = null
    if (pendiente === undefined || e.command) return next(e)
    const nota = notaHandoff(pendiente)
    pendiente = undefined
    return next({ ...e, context: [...(e.context ?? []), nota] })
  })
}
