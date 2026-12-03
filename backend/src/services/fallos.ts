import { Op } from 'sequelize'
import { Actuacion, Caso, Decision, NotaCaso } from '../models'
import { ErrorNegocio } from '../utils/errores'
import { parametro } from './parametros'
import { vencimientoImpugnacion } from './plazos'
import { registrarAsignacion } from './registroCasos'
import type { Criticidad, Etapa } from './constantes'

// =====================================
// FALLOS: el sentido de la decisión, si es favorable a la entidad y lo que dispara (D12, D13).
// Todo fallo desfavorable lleva memorial de cumplimiento aunque se impugne. La actuación de
// cumplimiento no se abre sola: la asigna la entidad por correo (D15) y desde ahí corre el ANS.
// El fallo queda "esperando cumplimiento" hasta que llega esa asignación; si tarda, sale una alerta.
// =====================================

export const INSTANCIAS = ['PRIMERA', 'SEGUNDA', 'DESACATO'] as const
export type Instancia = typeof INSTANCIAS[number]

// Todos los sentidos que puede tener una decisión guardada. REVOCA queda por los fallos registrados
// antes de separar "revoca y niega" de "revoca y ampara" (lista de ajustes de la firma, 2026-12-03)
export const SENTIDOS_POR_INSTANCIA: Record<Instancia, string[]> = {
  PRIMERA: ['CONCEDE', 'CONCEDE_PARCIAL', 'NIEGA', 'IMPROCEDENTE', 'HECHO_SUPERADO', 'FAVORABLE', 'DESFAVORABLE'],
  SEGUNDA: ['CONFIRMA', 'REVOCA_NIEGA', 'REVOCA_AMPARA', 'MODIFICA', 'REVOCA'],
  DESACATO: ['SANCIONA', 'NO_SANCIONA']
}

// Lo que se registra en cada etapa (ajustes de la firma, 2026-12-03). En contestación, el fallo de
// primera con su sentido. En impugnación ya no se registra la primera completa: basta decir si fue
// favorable o desfavorable (si no se registró en la contestación), y la segunda revoca y niega o
// revoca y ampara. En desacato, la decisión del incidente
export const FALLOS_POR_ETAPA: Partial<Record<Etapa, Partial<Record<Instancia, string[]>>>> = {
  ACCION: { PRIMERA: ['CONCEDE', 'CONCEDE_PARCIAL', 'NIEGA', 'IMPROCEDENTE', 'HECHO_SUPERADO'] },
  IMPUGNACION: { PRIMERA: ['FAVORABLE', 'DESFAVORABLE'], SEGUNDA: ['CONFIRMA', 'REVOCA_NIEGA', 'REVOCA_AMPARA', 'MODIFICA'] },
  DESACATO: { DESACATO: ['SANCIONA', 'NO_SANCIONA'] }
}

// D13: en primera (y desacato) manda el parámetro, salvo cuando solo se dijo si fue favorable. En
// segunda, revocar y negar es favorable y revocar y amparar no; confirmar lo favorable es favorable y
// revocar lo que concedió también; modificar es desfavorable
export const esFavorable = (instancia: Instancia, sentido: string, primeraFavorable: boolean | null) => {
  if (sentido === 'FAVORABLE' || sentido === 'DESFAVORABLE') return sentido === 'FAVORABLE'
  if (instancia !== 'SEGUNDA') return parametro<string[]>('SENTIDOS_FAVORABLES').includes(sentido)
  if (sentido === 'REVOCA_NIEGA') return true
  if (sentido === 'REVOCA_AMPARA' || sentido === 'MODIFICA') return false
  if (primeraFavorable === null) return null
  if (sentido === 'CONFIRMA') return primeraFavorable
  return !primeraFavorable
}

// El fallo de primera instancia del caso (el más reciente), para leer la segunda
export const primeraDelCaso = (casoId: number) => Decision.findOne({
  where: { instancia: 'PRIMERA' },
  include: [{ model: Actuacion, attributes: [], where: { casoId }, required: true }],
  order: [['createdAt', 'DESC']]
})

const fecha = (valor?: string | null) => {
  if (!valor) return null
  const d = new Date(valor)
  if (isNaN(d.getTime())) throw new ErrorNegocio(`Fecha no válida: ${valor}`)
  return d
}

export type DatosDecision = {
  actuacionId: number
  instancia: Instancia
  sentido: string
  fechaDecision?: string | null
  fechaNotificacion?: string | null
  // D5: notificada por correo electrónico (puede sumar días al término de impugnación)
  notificadaPorCorreo?: boolean
  usuarioId: number
}

// Se registra aunque la actuación esté cerrada: el fallo llega semanas después de radicar
export const registrarDecision = async (d: DatosDecision) => {
  const a = await Actuacion.findByPk(d.actuacionId, { attributes: ['id', 'casoId', 'etapa'] })
  if (!a) throw new ErrorNegocio('La actuación no existe', 404)
  if (!INSTANCIAS.includes(d.instancia)) throw new ErrorNegocio('Instancia no válida')
  if (!FALLOS_POR_ETAPA[a.etapa]?.[d.instancia]?.includes(d.sentido)) throw new ErrorNegocio('Ese fallo no se registra en esta etapa')

  let primeraFavorable: boolean | null = null
  // Confirmar o revocar a secas se lee contra la primera; revoca y niega o ampara ya dice el resultado
  if (d.instancia === 'SEGUNDA' && ['CONFIRMA', 'REVOCA'].includes(d.sentido)) {
    const primera = await primeraDelCaso(a.casoId)
    if (!primera) throw new ErrorNegocio('Registre primero el fallo de primera instancia: la segunda se lee contra ella')
    primeraFavorable = primera.favorable
  }
  const favorable = esFavorable(d.instancia, d.sentido, primeraFavorable)
  const notificacion = fecha(d.fechaNotificacion)
  // D12: memorial de cumplimiento en todo fallo de tutela desfavorable (primera o segunda)
  const requiereCumplimiento = d.instancia !== 'DESACATO' && favorable === false && parametro<boolean>('CUMPLIMIENTO_DURANTE_IMPUGNACION')
  // Si el caso ya tiene un cumplimiento abierto, ese es el que atiende este fallo
  const cumplimiento = requiereCumplimiento
    ? await Actuacion.findOne({ where: { casoId: a.casoId, etapa: 'CUMPLIMIENTO', estado: { [Op.ne]: 'CERRADA' } }, attributes: ['id'] })
    : null

  const decision = await Decision.create({
    actuacionId: a.id,
    instancia: d.instancia,
    sentido: d.sentido,
    fechaDecision: d.fechaDecision?.slice(0, 10) || null,
    fechaNotificacion: notificacion,
    notificadaPorCorreo: !!d.notificadaPorCorreo,
    favorable,
    fechaVenceImpugnacion: d.instancia === 'PRIMERA' && notificacion ? vencimientoImpugnacion(notificacion, !!d.notificadaPorCorreo) : null,
    requiereCumplimiento,
    actuacionCumplimientoId: cumplimiento?.id ?? null
  })

  // La segunda instancia revoca la concesión: el cumplimiento que se esperaba ya no hace falta
  if (d.instancia === 'SEGUNDA' && favorable) {
    const pendientes = await Decision.findAll({
      where: { requiereCumplimiento: true, actuacionCumplimientoId: null, id: { [Op.ne]: decision.id } },
      include: [{ model: Actuacion, attributes: [], where: { casoId: a.casoId }, required: true }]
    })
    for (const p of pendientes) await p.update({ requiereCumplimiento: false })
  }
  return decision
}

// Cuando la entidad pidió el memorial por otro canal: el coordinador abre el cumplimiento a mano.
// La asignación es este momento (no hay correo), sin acuse
export const abrirCumplimiento = async (d: { decisionId: number, usuarioId: number }) => {
  const decision = await Decision.findByPk(d.decisionId, { include: [{ model: Actuacion, include: [{ model: Caso, attributes: ['id', 'radicado', 'tipoSolicitud'] }] }] })
  const caso = decision?.actuacion?.caso
  if (!decision || !caso) throw new ErrorNegocio('El fallo no existe', 404)
  if (!decision.requiereCumplimiento || decision.actuacionCumplimientoId) throw new ErrorNegocio('Este fallo no está esperando cumplimiento')
  return registrarAsignacion({
    radicado: caso.radicado,
    tipoSolicitud: caso.tipoSolicitud,
    etapa: 'CUMPLIMIENTO',
    fechaAsignacion: new Date().toISOString(),
    fechaNotificacion: decision.fechaNotificacion?.toISOString() ?? null,
    sinAcuse: true
  }, d.usuarioId)
}

// =====================================
// CONTINUAR EL PROCESO (ajustes de la firma, 2026-12-03)
// Con el fallo en el caso, el proceso sigue en la misma asignación: se abre la etapa siguiente
// (impugnación, cumplimiento, requerimiento previo o desacato) sobre el mismo caso y se reparte al
// equipo de esa etapa, sin esperar otro correo de la entidad ni empezar de cero. La asignación es la
// hora que se indique (o ahora) y no sale acuse: no hubo correo que confirmar
// =====================================
export const ETAPAS_CONTINUACION = ['IMPUGNACION', 'CUMPLIMIENTO', 'REQUERIMIENTO_PREVIO', 'DESACATO'] as const satisfies readonly Etapa[]

export const continuarProceso = async (d: {
  casoId: number, etapa: Etapa, fechaAsignacion?: string | null, fechaVencimiento?: string | null, criticidad?: Criticidad | null,
  origenImpugnacion?: 'ACCIONANTE' | 'ACCIONADO' | null, nota?: string | null, usuario: { id: number, nombre: string }
}) => {
  const caso = await Caso.findByPk(d.casoId, { attributes: ['id', 'radicado', 'tipoSolicitud'] })
  if (!caso) throw new ErrorNegocio('El caso no existe', 404)
  if (caso.tipoSolicitud === 'PQRS') throw new ErrorNegocio('Una PQRS no pasa a otra etapa')
  if (!(ETAPAS_CONTINUACION as readonly string[]).includes(d.etapa)) throw new ErrorNegocio('Escoja la etapa a la que pasa el proceso')
  const r = await registrarAsignacion({
    radicado: caso.radicado,
    tipoSolicitud: caso.tipoSolicitud,
    etapa: d.etapa,
    fechaAsignacion: d.fechaAsignacion || new Date().toISOString(),
    fechaVencimiento: d.fechaVencimiento ?? null,
    criticidad: d.criticidad ?? null,
    origenImpugnacion: d.etapa === 'IMPUGNACION' ? d.origenImpugnacion ?? 'ACCIONADO' : null,
    sinAcuse: true
  }, d.usuario.id)
  // La razón queda en la bitácora de la etapa nueva, junto al movimiento que registra el hook
  const texto = d.nota?.trim()
  if (texto) await NotaCaso.create({ casoId: caso.id, actuacionId: r.actuacionId, usuarioId: d.usuario.id, nombreUsuario: d.usuario.nombre, texto: texto.slice(0, 4000) })
  return r
}
