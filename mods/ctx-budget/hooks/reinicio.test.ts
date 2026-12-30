import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { SENAL, confirma, daSenal, leerConfig, motivoParaEsperar, muyPronto, rutaHandoff, textoArranque, ultimosMensajes } from './reinicio'

// El reinicio: la sesión guarda el handoff, da la señal, se limpia y sigue sola. Ante la duda, no se limpia.

const MIN = 60_000

test('sin config, o con una rota, no hay reinicio en ningún proyecto', () => {
  expect(leerConfig(undefined, '/x/p')).toBeNull()
  expect(leerConfig('{roto', '/x/p')).toBeNull()
  expect(leerConfig('{"proyectos":"/x/p"}', '/x/p')).toBeNull()
  expect(leerConfig('{"proyectos":["/x/otro"]}', '/x/p')).toBeNull()
})

test('la config vale para el proyecto exacto y admite otro umbral razonable', () => {
  expect(leerConfig('{"proyectos":["/x/p"]}', '/x/p')).toEqual({ tokens: 190_000 })
  expect(leerConfig('{"proyectos":["/x/p"],"tokens":180000}', '/x/p')).toEqual({ tokens: 180_000 })
  expect(leerConfig('{"proyectos":["/x/p"],"tokens":10}', '/x/p')).toEqual({ tokens: 190_000 })
  expect(leerConfig('{"proyectos":["/x/p"]}', '/x/p/sub')).toBeNull()
})

test('la señal solo cuenta si es la última línea, sola', () => {
  expect(daSenal(`Guardado.\n\n${SENAL}\n`)).toBe(true)
  expect(daSenal(`${SENAL}\nFalta una cosa.`)).toBe(false)
  expect(daSenal(`Cuando acabe diré ${SENAL}`)).toBe(false)
  expect(daSenal('')).toBe(false)
})

const BIEN = { handoffAt: 200, handoffTamano: 5000, pedidoAt: 100, agentes: 0, tareas: [], borrador: '' }

test('con todo en orden no hay motivo para esperar', () => {
  expect(motivoParaEsperar(BIEN)).toBeNull()
})

test('un handoff sin tocar, vacío o demasiado largo lo tiene que corregir Claude', () => {
  for (const mal of [{ handoffAt: null }, { handoffAt: 99 }, { handoffTamano: 20 }, { handoffTamano: 10_001 }]) {
    expect(motivoParaEsperar({ ...BIEN, ...mal })?.corrige).toBe('claude')
  }
})

test('agentes, tareas en segundo plano o un texto a medias solo piden esperar', () => {
  for (const mal of [{ agentes: 1 }, { tareas: ['shell'] }, { borrador: 'oye, y si' }]) {
    expect(motivoParaEsperar({ ...BIEN, ...mal })?.corrige).toBe('tiempo')
  }
})

test('los últimos mensajes van enteros, del más reciente hacia atrás, y dicen si faltan', () => {
  const hilo = 'Sesión abc. Mensajes del usuario, literales:\n\n[12-28 10:00] uno\n\n[12-28 10:05] dos\nsegunda línea\n\n[12-28 10:09] tres'
  expect(ultimosMensajes(hilo, 1000)).toBe('[12-28 10:00] uno\n\n[12-28 10:05] dos\nsegunda línea\n\n[12-28 10:09] tres')
  expect(ultimosMensajes(hilo, 60)).toBe('(Hay mensajes anteriores que aquí no caben.)\n\n[12-28 10:05] dos\nsegunda línea\n\n[12-28 10:09] tres')
  expect(ultimosMensajes('nada', 100)).toBe('')
})

test('la lista de archivos y el resumen del final no ocupan el lugar de los mensajes', () => {
  const hilo = 'S\n\n[12-28 10:09] uno\n\n[12-28 10:10] dos\n\nArchivos editados:\n- /a.py\n- /b.py\n\nResumen de la última compactación (escrito por el modelo, no literal):\n' + 'x'.repeat(9000)
  expect(ultimosMensajes(hilo, 6000)).toBe('[12-28 10:09] uno\n\n[12-28 10:10] dos')
})

test('un último mensaje enorme se recorta y lo dice', () => {
  const r = ultimosMensajes(`x\n\n[12-28 10:00] ${'a'.repeat(500)}`, 100)
  expect(r).toContain('[recortado]')
  expect(r.length).toBeLessThan(220)
})

test('con dos reinicios seguidos sin mensajes nuevos, los de antes no se pierden', () => {
  const vacio = 'Sesión b. Mensajes del usuario, literales:\n\nArchivos editados:\n- /a.py'
  expect(ultimosMensajes(vacio, 1000, '[12-28 19:00] no mandes nada')).toBe('[12-28 19:00] no mandes nada')
})

test('los mensajes nuevos van detrás de los de antes; si no caben todos, ceden los viejos y se dice', () => {
  const hilo = 'S\n\n[12-28 19:30] sí'
  expect(ultimosMensajes(hilo, 1000, '[12-28 19:00] uno')).toBe('[12-28 19:00] uno\n\n[12-28 19:30] sí')
  const falta = '(Hay mensajes anteriores que aquí no caben.)'
  expect(ultimosMensajes(hilo, 20, '[12-28 19:00] uno')).toBe(`${falta}\n\n[12-28 19:30] sí`)
  expect(ultimosMensajes(hilo, 1000, `${falta}\n\n[12-28 19:00] uno`)).toBe(`${falta}\n\n[12-28 19:00] uno\n\n[12-28 19:30] sí`)
})

test('el arranque trae la sesión anterior, los mensajes y las tres reglas', () => {
  const t = textoArranque('abc', '[12-28 10:09] tres', '/h/handoff.md')
  for (const parte of ['abc', '[12-28 10:09] tres', '/h/handoff.md', 'RETOMADO:', 'no se repite', 'esperaba una respuesta']) {
    expect(t).toContain(parte)
  }
})

test('la ruta del handoff es la de la carpeta de memoria', () => {
  expect(rutaHandoff('/h', '/x/Mis cosas/app_1')).toBe('/h/.claude/projects/-x-Mis-cosas-app-1/memory/handoff.md')
})

// ---------------------------------------------------------------- con el motor

const CONFIG = '{"proyectos":["/x/p"]}'

const motor = (on: On, o: { config?: string; windows?: boolean } = {}) => {
  const m = {
    reloj: mock.clock(on),
    enviados: [] as { text: string; wait?: boolean }[],
    limpiezas: 0,
    avisos: [] as string[],
    tokens: 0,
    handoffAt: -1,
    borrador: '',
    agentes: [] as { status: string }[],
    niega: false,
    fallaAgentes: false,
    registro: '',
    cwd: '/x/p',
  }
  on('ui.toast', (_$, e) => (m.avisos.push(e.text), { value: undefined }))
  on('ui.notify', (_$, e) => (m.avisos.push(e.text), { value: { isSent: true, channel: 'terminal_bell' } }) as never)
  on('ui.log', (_$, e) => (m.avisos.push(JSON.stringify(e)), { value: undefined }))
  on('session.id', () => ({ value: m.limpiezas ? 'nueva' : 'vieja' }))
  on('session.root', () => ({ value: '/x/p' }))
  on('session.cwd', () => ({ value: m.cwd }))
  on('env.get', (_$, e) => ({ value: e.name === (o.windows ? 'USERPROFILE' : 'HOME') ? '/h' : undefined }))
  on('fs.read', (_$, e) => {
    if (String(e.path).replace(/\\/g, '/').endsWith('/h/.claude/ctx-budget.json') && o.config !== undefined) return { value: o.config } as never
    if (String(e.path).replace(/\\/g, '/').endsWith('/h/.claude/ctx-budget.log') && m.registro) return { value: m.registro } as never
    throw new Error('ENOENT')
  })
  on('fs.write', (_$, e: any) => (m.registro = String(e.content ?? e.text ?? e.data), { value: undefined }) as never)
  on('fs.stat', () => {
    if (m.handoffAt < 0) throw new Error('ENOENT')
    return { value: { kind: 'file', size: 5000, mtimeMs: m.handoffAt, isLink: false } } as never
  })
  on('session.usage', () => ({ value: { context: { window: 1_000_000, tokens: m.tokens }, rateLimits: [] } }) as never)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('session.load', (_$, e, next) => {
    if (m.niega) return { skip: 'hay un diálogo abierto' }
    m.limpiezas++
    return next(e)
  })
  on('session.compact', (_$, e) => ({ messages: e.messages }) as never)
  on('prompt.read', () => ({ value: { text: m.borrador, cursor: 0 } }))
  on('agent.list', () => {
    if (m.fallaAgentes) throw new Error('roster roto')
    return { value: m.agentes } as never
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'S\n\n[12-28 10:09] sigue con el folio', stderr: '' } }) as never)
  on('prompt.submit', (_$, e) => {
    m.enviados.push({ text: e.text, wait: e.wait })
    return { text: e.text, context: e.context }
  })
  on('turn.complete', () => ({ text: '' }))
  on('classic.Stop', () => ({}) as never)
  on('tool.call', () => ({ result: 'ok', text: 'ok' }) as never)
  return m
}
const medir = async ($: any, m: any, tokens: number) => {
  m.tokens = tokens
  await $.session.measure({ context: { window: 1_000_000, tokens, percent: tokens / 10_000 }, rateLimits: [], changed: ['context'] })
  await m.reloj.advance(0)
}
const terminar = ($: any, answer: string, reason = 'answer') =>
  $.turn.complete({ answer, durationMs: 10, isAborted: reason === 'aborted', turnId: 't', reason } as never)
const cerrar = async ($: any, m: any) => {
  await m.reloj.advance(MIN)
  m.handoffAt = m.reloj.now()
  await terminar($, `Guardado.\n${SENAL}`)
  await m.reloj.advance(2000)
}

test('en un proyecto sin activar nunca pide cerrar ni limpia', async ($, on) => {
  const m = motor(on)
  await medir($, m, 300_000)
  await cerrar($, m)
  expect(m.enviados).toEqual([])
  expect(m.limpiezas).toBe(0)
})

test('al pasar de 190 mil pide cerrar una sola vez y sin cortar el turno', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 189_000)
  expect(m.enviados).toHaveLength(0)
  await medir($, m, 191_000)
  await medir($, m, 200_000)
  expect(m.enviados).toHaveLength(1)
  expect(m.enviados[0]!.wait).toBe(false)
  expect(m.enviados[0]!.text).toContain(SENAL)
})

test('sin HOME, como en Windows, encuentra la config con USERPROFILE', async ($, on) => {
  const m = motor(on, { config: CONFIG, windows: true })
  await medir($, m, 191_000)
  expect(m.enviados).toHaveLength(1)
})

test('aunque un `cd` mueva la sesión a una subcarpeta, el reinicio sigue activo y usa el mismo handoff', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  m.cwd = '/x/p/sub'
  await medir($, m, 191_000)
  expect(m.enviados).toHaveLength(1)
  expect(m.enviados[0]!.text).toContain('/projects/-x-p/memory/handoff.md')
  expect(m.registro).toContain(' /x/p: ')
})

test('en un turno largo lo nota entre herramientas, sin esperar al final', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  m.tokens = 270_000
  await m.reloj.advance(MIN)
  await $.tool.call({ tool: 'Bash', input: { command: 'ls' } } as never)
  await m.reloj.advance(0)
  expect(m.enviados).toHaveLength(1)
})

// El kit de pruebas no deja simular una limpieza lograda (el id nuevo solo lo da Claude Code): aquí se
// comprueba que se pide una vez y a tiempo; lo que sigue se ensaya en una sesión real.
test('con la señal y el handoff guardado pide limpiar, una vez', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  await cerrar($, m)
  await m.reloj.advance(5 * MIN)
  expect(m.limpiezas).toBe(1)
  expect(m.registro).toContain('reiniciada')
})

test('la sesión nueva confirma con una línea que empieza por RETOMADO, aunque luego siga trabajando', () => {
  expect(confirma(['RETOMADO: folio, sigue la prueba real.'])).toBe(true)
  expect(confirma(['**RETOMADO:** folio', 'Listo, prueba hecha.'])).toBe(true)
  expect(confirma(['Hola, ¿en qué te ayudo?'])).toBe(false)
  expect(confirma([])).toBe(false)
})

test('entre dos reinicios pasan al menos 20 minutos', () => {
  expect(muyPronto(19 * MIN, 0)).toBe(true)
  expect(muyPronto(21 * MIN, 0)).toBe(false)
  expect(muyPronto(5, -Infinity)).toBe(false)
})

test('la señal sin que nadie la pidiera no limpia', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 100_000)
  await cerrar($, m)
  expect(m.limpiezas).toBe(0)
})

test('si el turno se interrumpe o falla, no limpia', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  m.handoffAt = 10 * MIN
  await terminar($, SENAL, 'aborted')
  await terminar($, SENAL, 'error')
  await m.reloj.advance(5 * MIN)
  expect(m.limpiezas).toBe(0)
})

test('con el handoff viejo pide corregirlo dos veces; después avisa y se detiene', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  m.handoffAt = 0
  await m.reloj.advance(MIN)
  await medir($, m, 191_000)
  for (let i = 0; i < 4; i++) {
    await terminar($, SENAL)
    await m.reloj.advance(2000)
  }
  expect(m.limpiezas).toBe(0)
  expect(m.enviados).toHaveLength(3)
  expect(m.avisos.some(a => a.includes('handoff'))).toBe(true)
})

test('con un texto a medias espera y reinicia cuando la caja queda vacía', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  m.borrador = 'oye, y si'
  await cerrar($, m)
  expect(m.limpiezas).toBe(0)
  m.borrador = ''
  await m.reloj.advance(MIN)
  expect(m.limpiezas).toBe(1)
})

test('vigilar una página publicada no termina nunca: no frena el reinicio', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  const tarea = (type: string) => ({ id: type, type, status: 'running', description: 'x' })
  await ($ as any).classic.Stop({ hook_event_name: 'Stop', stop_hook_active: false, background_tasks: [tarea('monitor'), tarea('shell')] })
  await cerrar($, m)
  expect(m.limpiezas).toBe(0)
  expect(m.registro).toContain('segundo plano (shell)')
  await ($ as any).classic.Stop({ hook_event_name: 'Stop', stop_hook_active: false, background_tasks: [tarea('monitor'), tarea('monitor')] })
  await cerrar($, m)
  expect(m.limpiezas).toBe(1)
})

test('una espera sin fin no bloquea para siempre: pide una vez anotarla y detenerla, y reinicia', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  const parar = (tareas: unknown[]) => ($ as any).classic.Stop({ hook_event_name: 'Stop', stop_hook_active: false, background_tasks: tareas })
  await parar([{ id: '1', type: 'shell', status: 'running', description: 'x' }])
  await cerrar($, m)
  const pedidos = () => m.enviados.filter(e => e.text.includes('TaskStop') && e.text.includes('Todavía no'))
  expect(pedidos()).toHaveLength(1)
  // Detenerlas avisa como tarea terminada: ese aviso no cancela el cierre.
  await $.prompt.submit({ text: 'detenida', wait: true, origin: { kind: 'task-notification' } } as never)
  await parar([])
  await cerrar($, m)
  expect(m.limpiezas).toBe(1)
  expect(pedidos()).toHaveLength(1)
})

test('si la tarea es trabajo real y sigue, no lo vuelve a pedir: espera a que acabe', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  const parar = (tareas: unknown[]) => ($ as any).classic.Stop({ hook_event_name: 'Stop', stop_hook_active: false, background_tasks: tareas })
  await parar([{ id: '1', type: 'shell', status: 'running', description: 'suite' }])
  await cerrar($, m)
  await cerrar($, m)
  expect(m.enviados.filter(e => e.text.includes('Todavía no'))).toHaveLength(1)
  expect(m.limpiezas).toBe(0)
  await parar([])
  await m.reloj.advance(MIN)
  expect(m.limpiezas).toBe(1)
})

test('con una tarea en segundo plano espera a que el turno siguiente termine sin ella', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  await ($ as any).classic.Stop({ hook_event_name: 'Stop', stop_hook_active: false, background_tasks: [{ id: '1', status: 'running' }] })
  await cerrar($, m)
  await m.reloj.advance(5 * MIN)
  expect(m.limpiezas).toBe(0)
  await ($ as any).classic.Stop({ hook_event_name: 'Stop', stop_hook_active: false, background_tasks: [] })
  await m.reloj.advance(MIN)
  expect(m.limpiezas).toBe(1)
})

test('si el usuario escribe antes de limpiar, su mensaje manda y se cancela', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  m.agentes = [{ status: 'running' }]
  await cerrar($, m)
  await $.prompt.submit({ text: 'espera, cambia esto', wait: true, origin: { kind: 'composer' } })
  m.agentes = []
  await m.reloj.advance(5 * MIN)
  expect(m.limpiezas).toBe(0)
})

test('si acaba una tarea antes de la señal, el cierre sigue pedido: no se repite y reinicia', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  await $.prompt.submit({ text: 'suite terminada', wait: true, origin: { kind: 'task-notification' } } as never)
  await medir($, m, 195_000)
  expect(m.enviados.filter(e => e.text.includes(SENAL))).toHaveLength(1)
  await cerrar($, m)
  expect(m.limpiezas).toBe(1)
})

test('si acaba una tarea después de la señal, se cancela: abre un turno que el handoff no cuenta', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  m.agentes = [{ status: 'running' }]
  await cerrar($, m)
  await $.prompt.submit({ text: 'suite terminada', wait: true, origin: { kind: 'task-notification' } } as never)
  m.agentes = []
  await m.reloj.advance(5 * MIN)
  expect(m.limpiezas).toBe(0)
})

test('si Claude Code niega la limpieza, no manda el arranque y lo intenta cada minuto', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  m.niega = true
  await medir($, m, 191_000)
  await cerrar($, m)
  expect(m.enviados).toHaveLength(1)
  expect(m.registro).toContain('hay un diálogo abierto')
  m.niega = false
  await m.reloj.advance(MIN)
  expect(m.limpiezas).toBe(1)
})

test('lo que solo necesita tiempo se espera sin límite: una hora después todavía reinicia', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  m.agentes = [{ status: 'waiting' }]
  await cerrar($, m)
  await m.reloj.advance(60 * MIN)
  expect(m.limpiezas).toBe(0)
  m.agentes = []
  await m.reloj.advance(MIN)
  expect(m.limpiezas).toBe(1)
})

test('si lleva cinco minutos esperando, avisa por qué, una sola vez', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  m.borrador = 'oye'
  await cerrar($, m)
  const avisos = () => m.avisos.filter(a => a.includes('a medio escribir')).length
  expect(avisos()).toBe(0)
  await m.reloj.advance(6 * MIN)
  const primero = avisos()
  expect(primero).toBeGreaterThan(0)
  await m.reloj.advance(20 * MIN)
  expect(avisos()).toBe(primero)
})

test('un error al comprobar no detiene el reinicio en silencio: queda anotado y se repite', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  m.fallaAgentes = true
  await cerrar($, m)
  expect(m.registro).toContain('agent.list')
  m.fallaAgentes = false
  await m.reloj.advance(MIN)
  expect(m.limpiezas).toBe(1)
})

test('el registro dice qué se pidió y qué lo frenó, sin el texto de nadie', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  m.borrador = 'secreto del usuario'
  await cerrar($, m)
  expect(m.registro).toContain('se pidió cerrar con 191 mil tokens')
  expect(m.registro).toContain('hay un mensaje a medio escribir')
  expect(m.registro).toContain('/x/p')
  expect(m.registro).not.toContain('secreto')
})

test('si la sesión se compacta antes de cerrar, vuelve a empezar la cuenta', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hola', toolUses: [] }] } as never)
  await cerrar($, m)
  expect(m.limpiezas).toBe(0)
  await medir($, m, 192_000)
  expect(m.enviados).toHaveLength(2)
})

test('si se llena durante la pausa y queda quieta, lo pide solo al acabar la pausa, una vez', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  await medir($, m, 191_000)
  await cerrar($, m)
  const antes = m.enviados.length
  await m.reloj.advance(5 * MIN)
  await medir($, m, 250_000)
  await medir($, m, 255_000)
  expect(m.enviados).toHaveLength(antes)
  await m.reloj.advance(16 * MIN)
  expect(m.enviados).toHaveLength(antes + 1)
  expect(m.enviados.at(-1)!.text).toContain(SENAL)
})

test('si se rinde, lo vuelve a pedir pasados 20 minutos, no antes', async ($, on) => {
  const m = motor(on, { config: CONFIG })
  m.handoffAt = 0
  await m.reloj.advance(MIN)
  await medir($, m, 191_000)
  for (let i = 0; i < 3; i++) {
    await terminar($, SENAL)
    await m.reloj.advance(2000)
  }
  await medir($, m, 192_000)
  expect(m.enviados).toHaveLength(3)
  await m.reloj.advance(21 * MIN)
  await medir($, m, 193_000)
  expect(m.enviados).toHaveLength(4)
})
