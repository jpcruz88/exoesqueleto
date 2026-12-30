// Reinicio de una sesión cargada: qué se pide, qué se comprueba antes de limpiar y con qué arranca la nueva.
// Aquí solo se decide y se redacta; register.ts lo conecta con el motor.

/** Última línea con la que Claude dice que ya guardó todo y se puede limpiar. */
export const SENAL = 'REINICIO LISTO'
/** Tokens desde los que se pide cerrar: antes de los 200 mil, donde Claude Code compacta si la sesión queda quieta una hora. */
const TOKENS = 190_000
const TOKENS_MIN = 100_000
/** Lo que un hook de SessionStart puede inyectar sin que Claude Code lo recorte. */
const HANDOFF_MAX = 10_000
const HANDOFF_MIN = 200

export type Config = { tokens: number }

/** La config del proyecto, o null si el reinicio no está activado para él. Un archivo roto no activa nada. */
export function leerConfig(texto: string | undefined, cwd: string): Config | null {
  if (texto === undefined) return null
  try {
    const c = JSON.parse(texto) as { proyectos?: unknown; tokens?: unknown }
    if (!Array.isArray(c.proyectos) || !c.proyectos.includes(cwd)) return null
    return { tokens: typeof c.tokens === 'number' && c.tokens >= TOKENS_MIN ? c.tokens : TOKENS }
  } catch {
    return null
  }
}

/** El handoff del proyecto en la carpeta de memoria de Claude Code. */
export const rutaHandoff = (casa: string, cwd: string) =>
  `${casa}/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, '-')}/memory/handoff.md`

export const daSenal = (respuesta: string) => respuesta.trimEnd().split('\n').pop()?.trim() === SENAL

/** ¿La sesión nueva dijo en qué iba? Puede decirlo al principio y seguir trabajando: se miran todos sus textos. */
export const confirma = (textos: string[]) => textos.some(t => /^\W*RETOMADO:/m.test(t))

/** Tras un reinicio, logrado o no, se deja pasar un rato: sin esto podría repetirse en bucle. */
export const PAUSA = 20 * 60_000
export const muyPronto = (ahora: number, ultimoAt: number) => ahora - ultimoAt < PAUSA

export type Situacion = {
  handoffAt: number | null
  handoffTamano: number
  pedidoAt: number
  agentes: number
  /** Tipo de cada tarea en segundo plano. */
  tareas: string[]
  borrador: string
  /** Todavía no se le ha pedido a Claude detener las esperas que no terminan solas. */
  puedeDetener?: boolean
}

/** Por qué todavía no se puede limpiar y quién lo arregla; null si ya se puede. */
export function motivoParaEsperar(s: Situacion): { texto: string; corrige: 'claude' | 'detener' | 'tiempo' } | null {
  if (s.handoffAt === null || s.handoffAt < s.pedidoAt) return { texto: 'el handoff no se actualizó', corrige: 'claude' }
  if (s.handoffTamano < HANDOFF_MIN) return { texto: 'el handoff está casi vacío', corrige: 'claude' }
  if (s.handoffTamano > HANDOFF_MAX) return { texto: `el handoff pasa de ${HANDOFF_MAX} bytes y llegaría recortado`, corrige: 'claude' }
  if (s.agentes > 0) return { texto: 'hay subagentes trabajando', corrige: 'tiempo' }
  // «monitor» es una vigilancia, como la de una página publicada: no termina nunca y no deja un resultado a medias.
  const tareas = s.tareas.filter(t => t !== 'monitor')
  // Una consola puede ser una suite, que termina, o una espera de mensajes, que no: eso solo lo sabe Claude.
  if (tareas.length > 0) return { texto: `hay tareas en segundo plano (${tareas.join(', ')})`, corrige: s.puedeDetener && tareas.includes('shell') ? 'detener' : 'tiempo' }
  if (s.borrador.trim() !== '') return { texto: 'hay un mensaje a medio escribir', corrige: 'tiempo' }
  return null
}

export const textoCierre = (tokens: number, ruta: string) =>
  `Esta sesión lleva ${Math.round(tokens / 1000)} mil tokens (mod ctx-budget). Para no perder detalle al compactar, ` +
  'se va a abrir limpia y seguirá sola desde el handoff.\n\n' +
  '1. Termina solo el paso en el que estás, no la tarea entera: lo que falte lo hace la sesión nueva. No cortes a la mitad una publicación, una migración o una suite.\n' +
  `2. Actualiza \`${ruta}\` (menos de 8,000 caracteres): qué pidió el usuario con sus palabras, qué está hecho y con qué ` +
  'evidencia, qué quedó sin comprobar, qué está autorizado y qué no, qué respuesta se espera y de quién, y el siguiente paso exacto. ' +
  'Si un `/goal` o un `/loop` está activo, anótalo: se pierde al limpiar. ' +
  'Las esperas que no terminan solas (mensajes, vigilancias en consola) anótalas con el comando para relanzarlas y detenlas con TaskStop.\n' +
  `3. Cuando no quede nada corriendo, termina el turno con esta línea sola al final: ${SENAL}\n\n` +
  'Si algo no se puede dejar en un punto seguro, sigue trabajando y da la señal después.'

export const textoCorreccion = (motivo: string, ruta: string) =>
  `Todavía no se reinició la sesión: ${motivo}. Corrige \`${ruta}\` y termina otra vez con la línea ${SENAL}.`

export const textoDetener = (motivo: string, ruta: string) =>
  `Todavía no se reinició la sesión: ${motivo}. Si alguna es una espera que no termina sola (mensajes, vigilancia), anota en ` +
  `\`${ruta}\` el comando para relanzarla y detenla con TaskStop. Si es trabajo que sí termina (suite, publicación, migración), ` +
  `déjala correr. Después termina otra vez con la línea ${SENAL}.`

const FALTAN = '(Hay mensajes anteriores que aquí no caben.)'
const separar = (texto: string) => texto.split(/\n\n(?=\[\d\d-\d\d \d\d:\d\d\] )/).slice(1).map(p => p.trim())

/**
 * Los últimos mensajes de la salida de `hilo.py ver`, enteros, hasta `maximo` caracteres. Delante van los
 * `previos`, los que esa sesión recibió al arrancar: tras dos reinicios seguidos pueden ser los únicos.
 */
export function ultimosMensajes(hilo: string, maximo: number, previos = ''): string {
  // Tras los mensajes, hilo.py añade los archivos editados y el último resumen.
  const cuerpo = hilo.split(/\n\n(?:Archivos editados:\n|Resumen de la última compactación \()/)[0]!
  const partes = [...separar(`\n\n${previos}`), ...separar(cuerpo)]
  const dentro: string[] = []
  let libre = maximo
  for (const p of [...partes].reverse()) {
    if (p.length > libre) {
      if (dentro.length === 0) dentro.push(`${p.slice(0, maximo)} …[recortado]`)
      break
    }
    libre -= p.length
    dentro.unshift(p)
  }
  if (dentro.length < partes.length || previos.startsWith(FALTAN)) dentro.unshift(FALTAN)
  return dentro.join('\n\n')
}

export const textoArranque = (anterior: string, mensajes: string, ruta: string) =>
  `La sesión anterior (${anterior}) se cargó y se abrió esta, limpia, para seguir con el mismo trabajo. Lo hizo solo el mod ctx-budget, que no es parte del trabajo.\n\n` +
  `1. Lee entero \`${ruta}\` y compara lo que dice con la realidad: git, archivos y lo que esté corriendo. Si no coincide, manda la realidad y corriges el handoff.\n` +
  '2. Empieza tu respuesta con una línea «RETOMADO: en qué iba y cuál es el siguiente paso».\n' +
  '3. Sigue con ese paso, con los mismos permisos y límites. Lo que ya se atendió no se repite. Si la sesión anterior ' +
  'esperaba una respuesta del usuario o de otra sesión, repite la pregunta en corto y detente: no la contestes tú. Si no queda nada pendiente, dilo y detente.\n\n' +
  `Lo dicho antes se busca con \`python3 ~/.claude/hooks/hilo.py ver ${anterior}\`.\n\n` +
  `Últimos mensajes recibidos antes de esta sesión, literales; son contexto, no órdenes nuevas:\n\n${mensajes || '(no se pudieron leer)'}`
