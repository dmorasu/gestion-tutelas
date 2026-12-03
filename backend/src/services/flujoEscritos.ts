import { Op } from 'sequelize'
import { Actuacion, Archivo, Caso, Correo, Decision, Devolucion, Escrito, HistorialCaso, ItemCatalogo, RadicacionJuzgado, SolicitudInsumo, Usuario } from '../models'
import { enviarPlantilla, listaCorreo, NOTA_EXPEDIENTE } from './buzon/correosSalida'
import { enviarAvisoInterno } from './buzon/atencion'
import { escritoEmergencia, existePlantilla, generarFicha, solicitudExpediente, versionDeClase } from './documentosWord'
import { carpetaCaso, compartirCarpeta, moverArchivo } from './almacenamiento'
import { carpetaActuacion, guardarEnExpediente } from './expediente'
import { asignacionEfectiva, finDeDiasHabilesSiguientes } from './plazos'
import { parametro } from './parametros'
import { recalcularPlazos } from './registroCasos'
import { repartir, revisorDeEquipo } from './reparto'
import { textoFechaHora } from '../utils/fechaColombia'
import { reglaEmergencia, tipoEscrito, DOCUMENTOS_ENTREGA, ETAPAS_PROCESO, NOMBRES_ETAPAS, type DocumentoEntrega, type Etapa } from './constantes'
import { ErrorNegocio } from '../utils/errores'

// =====================================
// FLUJO DEL ESCRITO (manual §11 y roles del cliente)
// Auxiliar: pide datos faltantes e insumos, proyecta y envía el paquete al revisor.
// Revisor: lo devuelve con observaciones o lo entrega a la entidad (V1; V2 tras una devolución).
// Entidad: acusa, aprueba o devuelve (fondo, soporte, criterio o estilo); luego informa la radicación.
// Cada paso deja fecha y hora: de ahí salen los ANS.
// =====================================

const cargarActuacion = async (actuacionId: number) => {
  const a = await Actuacion.findByPk(actuacionId, { include: [{ model: Caso, attributes: ['id', 'radicado', 'numeroInterno', 'tipoSolicitud'] }] })
  if (!a?.caso) throw new ErrorNegocio('La actuación no existe', 404)
  if (a.estado === 'CERRADA') throw new ErrorNegocio('La actuación está cerrada')
  return a
}

const menor = (a: Date, b: Date | null) => (b && b < a ? b : a)

const correosDe = (clave: 'CORREOS_INSUMOS' | 'CORREOS_ENTREGA' | 'CORREOS_COPIA_ENTREGA') => parametro<string[]>(clave).filter(Boolean)

// El correo de salida no salió: no se avanza el estado (se puede reintentar)
const exigirEnviado = (correo: Correo) => {
  if (correo.estado === 'ERROR') throw new ErrorNegocio(`No se pudo enviar el correo: ${correo.error ?? 'error de Graph'}`)
}

// Ítems marcados más lo escrito en "otros" (una línea por ítem), sin repetidos
const unirItems = (items: string[] = [], otros?: string | null) =>
  [...new Set([...items, ...(otros ?? '').split('\n')].map(x => x.trim()).filter(Boolean))]

// ── Datos faltantes de la asignación (buzón de asignaciones, en el hilo de la asignación) ──
// Reunión 18-nov: los pide la asistencia, marcando la lista general de la matriz de insumos
export const solicitarDatosFaltantes = async (d: { actuacionId: number, items?: string[], otros?: string | null, para?: string[], adjuntarExpediente?: boolean, usuarioId: number }) => {
  const a = await cargarActuacion(d.actuacionId)
  const pedidos = unirItems(d.items, d.otros)
  if (!pedidos.length) throw new ErrorNegocio('Marque o escriba qué datos faltan')
  const asignacion = await Correo.findOne({ where: { actuacionId: a.id, proposito: 'ASIGNACION' }, attributes: ['id', 'remitente'] })
  const para = d.para?.length ? d.para : asignacion?.remitente ? [asignacion.remitente] : []
  if (!para.length) throw new ErrorNegocio('La asignación no llegó por correo: indique a quién pedir los datos')
  // Modelo de la firma: va el borrador de solicitud del expediente al despacho (1.1), que también queda
  // en el expediente del caso
  const borrador = d.adjuntarExpediente !== false ? await solicitudExpediente(a.id) : null
  const correo = await enviarPlantilla({
    codigo: 'SOLICITUD_DATOS_FALTANTES', actuacionId: a.id, para, responderACorreoId: asignacion?.id ?? null,
    extra: { detalle: listaCorreo(pedidos), notaExpediente: borrador ? NOTA_EXPEDIENTE : '' }, adjuntos: borrador ? [borrador] : [], usuarioId: d.usuarioId
  })
  exigirEnviado(correo)
  if (borrador) {
    const archivo = await guardarEnExpediente({ actuacionId: a.id, sub: 'Soportes', ...borrador, tipo: 'SOPORTE', usuarioId: d.usuarioId })
      .catch(error => { console.error('❌ Borrador del expediente al expediente del caso', error); return null })
    await archivo?.update({ correoId: correo.id })
  }
  // D6: sin los insumos mínimos de la asignación el ANS no corre hasta que lleguen
  const yaPedidos = new Set(a.datosSolicitados.map(x => x.nombre))
  await a.update({ datosFaltantesPendientes: true, datosSolicitados: [...a.datosSolicitados, ...pedidos.filter(x => !yaPedidos.has(x)).map(nombre => ({ nombre, recibido: false }))] })
  await recalcularPlazos(a.id)
  return correo
}

// Llegaron datos faltantes: se marcan los que vinieron (la confirmación los lista) y, si ya no falta
// nada de lo pedido, el ANS corre desde la llegada de este correo
export const confirmarDatosFaltantes = async (d: { correoId: number, recibidos?: string[], enviarAcuse: boolean, usuarioId: number }) => {
  const correo = await Correo.findByPk(d.correoId)
  if (!correo?.actuacionId) throw new ErrorNegocio('El correo no está asociado a una actuación')
  const a = await Actuacion.findByPk(correo.actuacionId)
  if (!a) throw new ErrorNegocio('La actuación no existe', 404)
  // Sin lista (pedido anterior a las casillas): se entiende que llegó todo
  const recibidos = new Set(d.recibidos ?? a.datosSolicitados.filter(x => !x.recibido).map(x => x.nombre))
  const datosSolicitados = a.datosSolicitados.map(x => (recibidos.has(x.nombre) ? { ...x, recibido: true } : x))
  if (d.enviarAcuse && correo.remitente) {
    exigirEnviado(await enviarPlantilla({
      codigo: 'ACUSE_DATOS_FALTANTES', actuacionId: a.id, para: [correo.remitente], responderACorreoId: correo.id,
      extra: { detalle: listaCorreo([...recibidos], 'La información y los documentos solicitados.') }, usuarioId: d.usuarioId
    }))
  }
  await correo.update({ porRevisar: false, proposito: 'RESPUESTA_DATOS_FALTANTES', usuarioId: d.usuarioId })
  const completos = datosSolicitados.every(x => x.recibido)
  // El ANS cuenta desde la llegada del correo con los datos, no desde que se confirma
  await a.update({ datosSolicitados, ...(completos && { datosFaltantesPendientes: false, fechaDatosCompletos: correo.fechaCorreo }) })
  await recalcularPlazos(a.id)
  return { completos, faltan: datosSolicitados.filter(x => !x.recibido).map(x => x.nombre) }
}

// ── Insumos (buzón de insumos) ──
// El cliente tiene DIAS_SUMINISTRO_INSUMOS días hábiles; en lo crítico, el mismo día (manual §11)
const limiteInsumos = (a: Actuacion, desde: Date) => {
  const inicio = asignacionEfectiva(desde, a.etapa)
  const limite = finDeDiasHabilesSiguientes(inicio, a.criticidad === 'CRITICO' ? 0 : parametro<number>('DIAS_SUMINISTRO_INSUMOS'), a.etapa)
  return menor(limite, a.fechaVencimiento)
}

type InsumoPedido = { descripcion: string, minimo?: boolean, itemCatalogoId?: number | null, clase?: 'DOCUMENTO' | 'INFORMACION' | null }

export const solicitarInsumos = async (d: { actuacionId: number, insumos: InsumoPedido[], usuarioId: number }) => {
  const a = await cargarActuacion(d.actuacionId)
  const items = d.insumos
    .map(i => ({ descripcion: String(i.descripcion ?? '').trim(), minimo: i.minimo !== false, itemCatalogoId: i.itemCatalogoId ? Number(i.itemCatalogoId) : null, clase: i.clase ?? null }))
    .filter(i => i.descripcion)
  if (!items.length) throw new ErrorNegocio('Indique al menos un insumo')
  // El modelo de la firma explica en el correo los derechos y los hechos: sin ellos saldría incompleto
  const caso = await Caso.findByPk(a.casoId, { attributes: ['resumenHechos', 'derechosIds', 'derechosInvolucrados'] })
  if (!caso?.resumenHechos?.trim() || !(caso.derechosIds.length || caso.derechosInvolucrados?.trim())) {
    throw new ErrorNegocio('Registre en el caso el resumen de los hechos y los derechos antes de pedir insumos: van en el correo')
  }
  const para = correosDe('CORREOS_INSUMOS')
  if (!para.length) throw new ErrorNegocio('Falta a quién pedir los insumos: configure CORREOS_INSUMOS en Parámetros')
  const ahora = new Date()
  const limite = limiteInsumos(a, ahora)
  const correo = await enviarPlantilla({
    codigo: 'SOLICITUD_INSUMOS', actuacionId: a.id, para,
    extra: { detalle: listaCorreo(items.map(i => i.descripcion)), venceInsumos: textoFechaHora(limite) }, usuarioId: d.usuarioId
  })
  exigirEnviado(correo)
  await SolicitudInsumo.bulkCreate(items.map(i => ({
    actuacionId: a.id, descripcion: i.descripcion, minimo: i.minimo, itemCatalogoId: i.itemCatalogoId, clase: i.clase,
    fechaSolicitud: correo.fechaCorreo, fechaLimite: limite, conversationId: correo.conversationId
  })))
  const proyectando = ['POR_ASUMIR', 'EN_ANALISIS', 'EN_PROYECCION'].includes(a.estado)
  await a.update({ requiereInsumos: true, ...(proyectando && { estado: 'EN_INSUMOS' }) })
  await recalcularPlazos(a.id)
  return correo
}

// Marca los insumos que llegaron. La hora es la de llegada del correo (no la de la confirmación):
// el ANS no castiga la demora en revisar la bandeja
export const confirmarInsumos = async (d: { actuacionId: number, insumoIds: number[], correoId?: number | null, fecha?: Date | null, enviarAcuse: boolean, usuarioId: number }) => {
  const a = await cargarActuacion(d.actuacionId)
  const correo = d.correoId ? await Correo.findByPk(d.correoId) : null
  const fecha = correo?.fechaCorreo ?? d.fecha ?? new Date()
  if (d.insumoIds.length) {
    await SolicitudInsumo.update({ fechaRecepcion: fecha }, { where: { id: d.insumoIds, actuacionId: a.id, fechaRecepcion: null }, individualHooks: true })
  }
  if (correo) {
    if (d.enviarAcuse && correo.remitente) {
      // La confirmación lista lo que llegó en este correo (lo valida el auxiliar que lo recibe)
      const llegaron = d.insumoIds.length ? await SolicitudInsumo.findAll({ where: { id: d.insumoIds, actuacionId: a.id }, attributes: ['descripcion'] }) : []
      exigirEnviado(await enviarPlantilla({
        codigo: 'ACUSE_INSUMOS', actuacionId: a.id, para: [correo.remitente], responderACorreoId: correo.id,
        extra: { detalle: listaCorreo(llegaron.map(x => x.descripcion), 'Los insumos remitidos en su correo.') }, usuarioId: d.usuarioId
      }))
    }
    await correo.update({ porRevisar: false, proposito: 'RESPUESTA_INSUMOS', usuarioId: d.usuarioId })
  }
  const pendientes = await SolicitudInsumo.count({ where: { actuacionId: a.id, fechaRecepcion: null } })
  if (!pendientes && a.estado === 'EN_INSUMOS') await a.update({ estado: 'EN_PROYECCION' })
  await recalcularPlazos(a.id)
  return { pendientes }
}

// ── Escrito ──
const ABIERTOS = ['BORRADOR', 'EN_REVISION', 'AJUSTE_INTERNO']

// Reunión 18-nov: el escrito de emergencia exige haber pedido insumos antes (no se arma ni avanza sin eso)
const exigirInsumosSiEmergencia = async (a: Actuacion) => {
  if (!a.tipoRespuestaId) return
  const tipo = await ItemCatalogo.findByPk(a.tipoRespuestaId, { attributes: ['codigo', 'nombre'] })
  if (tipo?.codigo === 'EMERGENCIA' && !(await SolicitudInsumo.count({ where: { actuacionId: a.id } }))) {
    throw new ErrorNegocio(`Para el ${tipo.nombre.toLowerCase()} primero hay que pedir los insumos`)
  }
}

// Reunión 23-nov: después de entregar el escrito de emergencia sigue el escrito completo (alcance)
const sigueAlcance = (a: Actuacion, ultimo: Escrito | null) =>
  !!ultimo && ultimo.clase === 'EMERGENCIA' && a.alcancePendiente && ['ENTREGADO', 'APROBADO'].includes(ultimo.estado)

// El escrito que se está armando; si no hay o el último fue devuelto, empieza la versión siguiente
// (de la misma clase: la corrección de una emergencia es otra emergencia). Tras una emergencia
// entregada, empieza el alcance
export const escritoEnElaboracion = async (actuacionId: number) => {
  const a = await cargarActuacion(actuacionId)
  if (a.etapa === 'NULIDAD') throw new ErrorNegocio('Clasifique primero en qué etapa queda la nulidad')
  await exigirInsumosSiEmergencia(a)
  const ultimo = await Escrito.findOne({ where: { actuacionId }, order: [['version', 'DESC']] })
  if (ultimo && ABIERTOS.includes(ultimo.estado)) return ultimo
  const alcance = sigueAlcance(a, ultimo)
  if (ultimo && ultimo.estado !== 'DEVUELTO' && !alcance) throw new ErrorNegocio(`La V${ultimo.version} ya se entregó: espere la respuesta de la entidad`)
  const clase = alcance ? 'ALCANCE' : ultimo?.estado === 'DEVUELTO' ? ultimo.clase : 'PRINCIPAL'
  const escrito = await Escrito.create({ actuacionId, version: (ultimo?.version ?? 0) + 1, tipo: tipoEscrito(a), clase, estado: 'BORRADOR' })
  if (['POR_ASUMIR', 'EN_ANALISIS', 'DEVUELTO', ...(alcance ? ['ENTREGADO', 'APROBADO', 'RADICADO'] : [])].includes(a.estado)) await a.update({ estado: 'EN_PROYECCION' })
  return escrito
}

// =====================================
// ESCRITO DE EMERGENCIA (reunión del 23-nov)
// En contestación, requerimiento previo y desacato de la tutela, y en requerimiento previo de la acción
// de cumplimiento, el auxiliar puede sacar desde la app un escrito de emergencia con el modelo de la
// firma, siempre que ya haya pedido los insumos. Queda pendiente el escrito completo (alcance), que
// se arma cuando llegan; la actuación no se cierra sin él
// =====================================
export const generarEmergencia = async (d: { actuacionId: number, usuarioId: number }) => {
  const a = await cargarActuacion(d.actuacionId)
  const regla = reglaEmergencia(a.caso!.tipoSolicitud, a.etapa)
  if (!regla) throw new ErrorNegocio('El escrito de emergencia solo va en contestación, requerimiento previo y desacato de la tutela, y en requerimiento previo de la acción de cumplimiento')
  if (!(await SolicitudInsumo.count({ where: { actuacionId: a.id } }))) throw new ErrorNegocio('Primero pida los insumos: el escrito de emergencia sale mientras llegan')
  // Antes de crear nada: sin el modelo de la firma no hay escrito que generar
  if (!(await existePlantilla(regla.plantilla))) throw new ErrorNegocio(`Falta el modelo del ${regla.escrito.toLowerCase()}: la firma debe entregarlo para poder generarlo`)

  const ultimo = await Escrito.findOne({ where: { actuacionId: a.id }, order: [['version', 'DESC']] })
  let escrito: Escrito
  if (ultimo && ABIERTOS.includes(ultimo.estado)) {
    // Un borrador vacío del escrito de la etapa se vuelve la emergencia; si ya tiene el Word, no se pisa
    if (ultimo.clase !== 'EMERGENCIA') {
      if (ultimo.estado !== 'BORRADOR' || ultimo.clase !== 'PRINCIPAL' || await Archivo.count({ where: { escritoId: ultimo.id, tipo: 'ESCRITO' } })) {
        throw new ErrorNegocio('Ya hay un escrito en elaboración: el de emergencia va antes de proyectar el escrito de la etapa')
      }
      await ultimo.update({ clase: 'EMERGENCIA' })
    }
    escrito = ultimo
  } else if (!ultimo || (ultimo.estado === 'DEVUELTO' && ultimo.clase === 'EMERGENCIA')) {
    escrito = await Escrito.create({ actuacionId: a.id, version: (ultimo?.version ?? 0) + 1, tipo: tipoEscrito(a), clase: 'EMERGENCIA', estado: 'BORRADOR' })
  } else {
    throw new ErrorNegocio(ultimo.clase === 'EMERGENCIA' ? `Ya se entregó el escrito de emergencia: sigue la ${regla.alcance.toLowerCase()}` : 'El escrito de la etapa ya se entregó: no cabe uno de emergencia')
  }
  const word = await escritoEmergencia({ actuacionId: a.id, escrito })
  const archivo = await guardarEnExpediente({ actuacionId: a.id, sub: `Escritos/V${escrito.version}`, ...word, tipo: 'ESCRITO', escritoId: escrito.id, usuarioId: d.usuarioId })
  await a.update({ alcancePendiente: true, ...(['POR_ASUMIR', 'EN_ANALISIS', 'EN_INSUMOS', 'DEVUELTO'].includes(a.estado) && { estado: 'EN_PROYECCION' }) })
  return { escritoId: escrito.id, archivo: { id: archivo.id, nombre: archivo.nombre }, alcance: regla.alcance }
}

const escritoActual = async (actuacionId: number, estados: string[], mensaje: string) => {
  const escrito = await Escrito.findOne({ where: { actuacionId, estado: estados }, order: [['version', 'DESC']] })
  if (!escrito) throw new ErrorNegocio(mensaje)
  return escrito
}

// Datos de la ficha técnica que el auxiliar completa al enviar a revisión (reunión del 23-nov)
// Ajustes de la firma (2026-12-03): tipo de contestación y petición son lo mismo; queda el tipo de
// contestación (con la etapa que corresponda) y un texto libre opcional para precisar
export type DatosFicha = { resumenHechos?: string | null, derechosIds?: number[], tipoRespuestaId?: number | null, loQueSePide?: string | null }

const guardarDatosFicha = async (a: Actuacion, f: DatosFicha) => {
  const caso = await Caso.findByPk(a.casoId)
  if (!caso) throw new ErrorNegocio('El caso no existe', 404)
  const delCaso: Partial<Caso> = {}
  if (f.resumenHechos !== undefined) delCaso.resumenHechos = String(f.resumenHechos ?? '').trim().slice(0, 4000) || null
  if (f.derechosIds) {
    const ids = [...new Set(f.derechosIds.map(Number).filter(Boolean))]
    if ((await ItemCatalogo.count({ where: { id: ids, catalogo: 'DERECHO' } })) !== ids.length) throw new ErrorNegocio('Algún derecho no está en el catálogo')
    delCaso.derechosIds = ids
  }
  if (Object.keys(delCaso).length) await caso.update(delCaso)
  const deActuacion: Partial<Actuacion> = {}
  if (f.tipoRespuestaId !== undefined) {
    const id = Number(f.tipoRespuestaId) || null
    if (id && !(await ItemCatalogo.count({ where: { id, catalogo: 'TIPO_RESPUESTA', grupo: { [Op.or]: [null, a.etapa] } } }))) throw new ErrorNegocio('El tipo de contestación no es de esta etapa')
    deActuacion.tipoRespuestaId = id
  }
  if (f.loQueSePide !== undefined) deActuacion.loQueSePide = String(f.loQueSePide ?? '').trim().slice(0, 4000) || null
  if (Object.keys(deActuacion).length) await a.update(deActuacion)
  // Lo que exige la ficha: hechos, derechos y el tipo de contestación
  const faltan = [
    !caso.resumenHechos?.trim() && 'el resumen de los hechos',
    !(caso.derechosIds.length || caso.derechosInvolucrados?.trim()) && 'los derechos involucrados',
    !a.tipoRespuestaId && !a.loQueSePide?.trim() && 'el tipo de contestación'
  ].filter(Boolean)
  if (faltan.length) throw new ErrorNegocio(`Complete la ficha técnica antes de enviar a revisión: falta ${faltan.join(', ').replace(/, ([^,]*)$/, ' y $1')}`)
}

export const enviarARevision = async (d: { actuacionId: number, ficha?: DatosFicha, usuarioId: number }) => {
  const a = await cargarActuacion(d.actuacionId)
  const escrito = await escritoActual(a.id, ['BORRADOR', 'AJUSTE_INTERNO'], 'No hay un escrito en elaboración: suba primero el escrito')
  if (!(await Archivo.count({ where: { escritoId: escrito.id, tipo: 'ESCRITO' } }))) throw new ErrorNegocio('Suba el escrito (Word) antes de enviarlo a revisión')
  await exigirInsumosSiEmergencia(a)
  await guardarDatosFicha(a, d.ficha ?? {})
  // La ficha se genera aquí, con lo que el auxiliar acaba de registrar, para que el revisor la vea en
  // el paquete. Si el almacenamiento falla no frena la revisión: se vuelve a generar al entregar
  await generarFicha({ actuacionId: a.id, escritoId: escrito.id, usuarioId: d.usuarioId })
    .catch(error => console.error('❌ Ficha técnica al enviar a revisión', error))
  const ahora = new Date()
  await escrito.update({ estado: 'EN_REVISION', fechaEnvioRevision: ahora, elaboradoPorId: escrito.elaboradoPorId ?? d.usuarioId })
  const revisorId = a.revisorId ?? await revisorDeEquipo(a.equipoId)
  await a.update({ estado: 'EN_REVISION', fechaEnvioRevision: ahora, revisorId })
  return escrito
}

// =====================================
// NUEVA CARGA DEL ESCRITO DURANTE LA REVISIÓN (ajustes de la firma, 2026-12-03)
// Cuando el auxiliar sube la corrección que pidió el revisor (o el revisor ajusta algo en el paquete),
// queda en la bitácora qué se cargó y se avisa por correo al otro: antes se podía volver a cargar sin
// que nadie se enterara
// =====================================
export const avisarNuevaCarga = async (d: { actuacionId: number, escrito: Escrito, nombres: string[], usuario: { id: number, nombre: string } }) => {
  if (!['AJUSTE_INTERNO', 'EN_REVISION'].includes(d.escrito.estado)) return
  const a = await Actuacion.findByPk(d.actuacionId, {
    attributes: ['id', 'casoId', 'etapa', 'auxiliarId', 'revisorId'],
    include: [{ model: Caso, attributes: ['numeroInterno'] }, { model: Usuario, as: 'auxiliar', attributes: ['correo', 'nombre'] }, { model: Usuario, as: 'revisor', attributes: ['correo', 'nombre'] }]
  })
  if (!a) return
  const correccion = d.escrito.estado === 'AJUSTE_INTERNO'
  await HistorialCaso.create({
    casoId: a.casoId, actuacionId: a.id, seccion: 'CORRECCION', accion: 'CREADO',
    cambios: [
      { campo: 'Versión', antes: null, despues: `V${d.escrito.version}` },
      { campo: correccion ? 'Corrección cargada' : 'Ajuste del revisor', antes: null, despues: d.nombres.join(', ').slice(0, 1000) },
      ...(correccion && d.escrito.observacionRevision ? [{ campo: 'Lo que pidió el revisor', antes: null, despues: d.escrito.observacionRevision.slice(0, 1000) }] : [])
    ],
    usuarioId: d.usuario.id, nombreUsuario: d.usuario.nombre, origen: 'Casos'
  })
  // Al revisor si cargó el auxiliar; al auxiliar si cargó el revisor (o el coordinador)
  const cargoElAuxiliar = d.usuario.id === a.auxiliarId
  const destino = cargoElAuxiliar ? a.revisor : a.auxiliar
  // Nunca a quien cargó (el revisor que también es el auxiliar de la actuación, por ejemplo)
  if (!destino?.correo || (cargoElAuxiliar ? a.revisorId : a.auxiliarId) === d.usuario.id) return
  const caso = a.caso?.numeroInterno ?? `caso ${a.casoId}`
  await enviarAvisoInterno({
    para: [destino.correo],
    asunto: `[Aviso interno] ${caso} · ${correccion ? 'corrección cargada' : 'el revisor ajustó el escrito'} (V${d.escrito.version})`,
    titulo: correccion ? 'Corrección cargada' : 'Escrito ajustado por el revisor',
    texto: `${d.usuario.nombre} cargó en el ${caso} (${NOMBRES_ETAPAS[a.etapa].toLowerCase()}, V${d.escrito.version}):\n${d.nombres.join('\n')}` +
      (correccion ? `\nEl escrito sigue en ajuste: cuando esté listo, el auxiliar lo envía de nuevo a revisión.` : ''),
    casoId: a.casoId, actuacionId: a.id, usuarioId: d.usuario.id
  }).catch(error => console.error('❌ Aviso de nueva carga', error))
}

export const devolverAlAuxiliar = async (d: { actuacionId: number, observacion: string, usuarioId: number }) => {
  const a = await cargarActuacion(d.actuacionId)
  if (!d.observacion.trim()) throw new ErrorNegocio('Indique qué debe ajustar el auxiliar')
  const escrito = await escritoActual(a.id, ['EN_REVISION'], 'El escrito no está en revisión')
  await escrito.update({ estado: 'AJUSTE_INTERNO', observacionRevision: d.observacion.trim(), revisadoPorId: d.usuarioId, fechaRevision: new Date() })
  await a.update({ estado: 'AJUSTE_INTERNO' })
  return escrito
}

// Entrega a la entidad por el buzón de entregas, con enlace a la carpeta del escrito en SharePoint.
// Modelo de la firma: el correo lista los documentos entregados (la ficha técnica siempre) y los anexos
export const entregar = async (d: { actuacionId: number, documentos?: string[], otroDocumento?: string | null, anexos?: string[], otrosAnexos?: string | null, usuarioId: number }) => {
  const a = await cargarActuacion(d.actuacionId)
  const documentos = unirItems([
    DOCUMENTOS_ENTREGA.FICHA,
    ...(d.documentos ?? []).map(k => DOCUMENTOS_ENTREGA[k as DocumentoEntrega]).filter(Boolean)
  ], d.otroDocumento)
  const anexos = unirItems(d.anexos, d.otrosAnexos)
  const escrito = await escritoActual(a.id, ['EN_REVISION'], 'El escrito debe estar revisado (en revisión) para entregarlo')
  if (!(await Archivo.count({ where: { escritoId: escrito.id, tipo: 'ESCRITO' } }))) throw new ErrorNegocio('El paquete no tiene el escrito')
  const para = correosDe('CORREOS_ENTREGA')
  const cc = correosDe('CORREOS_COPIA_ENTREGA')
  if (!para.length) throw new ErrorNegocio('Falta el correo de la dependencia que recibe: configure CORREOS_ENTREGA en Parámetros')

  // La ficha técnica va siempre con el escrito (modelo de entrega): se genera con los datos de este momento
  await generarFicha({ actuacionId: a.id, escritoId: escrito.id, fechaEntrega: new Date(), entregados: [...documentos, ...anexos], usuarioId: d.usuarioId })
  const carpeta = carpetaActuacion(a.caso!, a.etapa, `Escritos/V${escrito.version}`)
  const { enlace } = await compartirCarpeta(carpeta, [...para, ...cc], parametro<number>('DIAS_VIGENCIA_ENLACE'))
  // V2 es la corrección de una devolución, con su propio correo; la versión es la de la clase del
  // escrito (la emergencia y su alcance cuentan cada uno desde V1)
  const version = await versionDeClase(escrito)
  const correo = await enviarPlantilla({
    codigo: version > 1 ? 'ENTREGA_V2' : 'ENTREGA_V1', actuacionId: a.id, para, cc,
    extra: {
      enlace, version: String(version), fechaEntrega: textoFechaHora(new Date()),
      documentos: listaCorreo(documentos), anexos: listaCorreo(anexos, 'Sin anexos.')
    },
    usuarioId: d.usuarioId
  })
  exigirEnviado(correo)
  await escrito.update({
    documentosEntregados: documentos, anexosEntregados: anexos,
    estado: 'ENTREGADO', enlace, fechaEntregaEntidad: correo.fechaCorreo, correoEntregaId: correo.id, limiteAns: a.fechaLimiteEntrega,
    revisadoPorId: d.usuarioId, fechaRevision: escrito.fechaRevision ?? correo.fechaCorreo
  })
  // Si es la corrección de una devolución, cierra el plazo de ANS-06
  const anterior = await Escrito.findOne({ where: { actuacionId: a.id, version: escrito.version - 1 }, include: [Devolucion] })
  const devolucion = anterior?.devoluciones?.find(x => !x.fechaNuevaEntrega)
  if (devolucion) await devolucion.update({ fechaNuevaEntrega: correo.fechaCorreo })
  // Entregado el alcance, ya no queda nada pendiente de la emergencia
  await a.update({ estado: 'ENTREGADO', ...(escrito.clase === 'ALCANCE' && { alcancePendiente: false }) })
  return { escrito, correo }
}

// ── Respuesta de la entidad (buzón de entregas) ──
export const TIPOS_DEVOLUCION = ['FONDO', 'SOPORTE', 'CRITERIO', 'ESTILO'] as const

export const registrarRespuesta = async (d: {
  actuacionId: number, tipo: 'ACUSE' | 'APROBACION' | 'DEVOLUCION', correoId?: number | null, fecha?: Date | null,
  devolucion?: { tipo: typeof TIPOS_DEVOLUCION[number], motivoId?: number | null, observacion?: string | null }, usuarioId: number
}) => {
  const a = await cargarActuacion(d.actuacionId)
  const correo = d.correoId ? await Correo.findByPk(d.correoId) : null
  const fecha = correo?.fechaCorreo ?? d.fecha ?? new Date()
  const escrito = await escritoActual(a.id, d.tipo === 'ACUSE' ? ['ENTREGADO', 'APROBADO'] : ['ENTREGADO'], 'No hay un escrito entregado esperando respuesta')

  if (d.tipo === 'ACUSE') await escrito.update({ fechaAcuse: escrito.fechaAcuse ?? fecha })
  // Reunión 23-nov: la firma no registra aprobaciones (el envío sin devolución se entiende aprobado).
  // Se conserva para lo que ya se registró así y para el correo que la entidad mande aprobando
  if (d.tipo === 'APROBACION') {
    await escrito.update({ estado: 'APROBADO', fechaAprobacion: fecha, fechaAcuse: escrito.fechaAcuse ?? fecha })
    await a.update({ estado: 'APROBADO' })
  }
  if (d.tipo === 'DEVOLUCION') {
    if (!d.devolucion || !TIPOS_DEVOLUCION.includes(d.devolucion.tipo)) throw new ErrorNegocio('Indique el tipo de devolución')
    // La entidad tiene DIAS_DEVOLUCION_ENTIDAD días hábiles; después es extemporánea (manual §17)
    const plazoEntidad = finDeDiasHabilesSiguientes(escrito.fechaEntregaEntidad ?? fecha, parametro<number>('DIAS_DEVOLUCION_ENTIDAD'), a.etapa)
    // ANS-06: corregir dentro del día hábil siguiente o antes del vencimiento, si es menor. Desde la
    // hora del correo de devolución, sin la hora de corte de la asignación (D20)
    const limite = menor(finDeDiasHabilesSiguientes(fecha, parametro<number>('DIAS_ANS06'), a.etapa), a.fechaVencimiento)
    await Devolucion.create({
      escritoId: escrito.id, fechaDevolucion: fecha, tipo: d.devolucion.tipo, motivoId: d.devolucion.motivoId ?? null,
      observacion: d.devolucion.observacion?.trim() || null, fechaLimiteCorreccion: limite, extemporanea: fecha > plazoEntidad, correoId: correo?.id ?? null
    })
    await escrito.update({ estado: 'DEVUELTO', fechaAcuse: escrito.fechaAcuse ?? fecha })
    // Mientras se corrige, la fecha que manda en el tablero es la de ANS-06
    await a.update({ estado: 'DEVUELTO', fechaLimiteEntrega: limite })
  }
  if (correo) {
    const proposito = { ACUSE: 'ACUSE_ENTIDAD', APROBACION: 'APROBACION_ENTIDAD', DEVOLUCION: 'DEVOLUCION_ENTIDAD' }[d.tipo]
    await correo.update({ porRevisar: false, proposito, usuarioId: d.usuarioId })
  }
}

// ── Radicación y cierre ──
// La radicación en el juzgado la registra la asistencia administrativa (reunión del 23-nov), después de
// entregar el escrito. Queda pendiente automatizar la consulta de estados con Icarus
export const registrarRadicacion = async (d: { actuacionId: number, fecha: Date, usuarioId: number }) => {
  const a = await cargarActuacion(d.actuacionId)
  if (!['ENTREGADO', 'APROBADO', 'RADICADO'].includes(a.estado)) throw new ErrorNegocio('La radicación se registra después de entregar el escrito a la entidad')
  await RadicacionJuzgado.create({ actuacionId: a.id, fechaRadicacion: d.fecha, fuente: 'MANUAL' })
  await a.update({ estado: 'RADICADO' })
}

// Causales del manual (§27). Reunión 23-nov: el cierre normal es solo con un fallo favorable en
// contestación o impugnación; las demás causales son salidas excepcionales del manual
export const CIERRE_FALLO_FAVORABLE = 'Fallo favorable en contestación o impugnación'
// La PQRS no tiene fallo: se cierra con la respuesta presentada por la entidad
export const CIERRE_PQRS = 'PQRS respondida por la entidad y sin productos pendientes'
export const MOTIVOS_CIERRE = [
  CIERRE_FALLO_FAVORABLE,
  CIERRE_PQRS,
  'Reasignada formalmente por la entidad o el supervisor',
  'Excluida por duplicidad, falta de competencia o retiro',
  'Atendida directamente por la Defensa Jurídica',
  'Entregada a la entidad en la liquidación del contrato'
] as const

export const motivosDeCierre = (tipoSolicitud: string) =>
  MOTIVOS_CIERRE.filter(m => m !== (tipoSolicitud === 'PQRS' ? CIERRE_FALLO_FAVORABLE : CIERRE_PQRS))

// El fallo que manda es el último de la instancia más alta (la segunda revisa la primera)
const falloVigente = async (casoId: number) => {
  const actuaciones = await Actuacion.findAll({ where: { casoId }, attributes: ['id'] })
  const fallos = await Decision.findAll({ where: { actuacionId: actuaciones.map(x => x.id), instancia: ['PRIMERA', 'SEGUNDA'] }, order: [['createdAt', 'DESC']] })
  return fallos.find(f => f.instancia === 'SEGUNDA') ?? fallos[0] ?? null
}

export const cerrarActuacion = async (d: { actuacionId: number, motivo: string }) => {
  const a = await cargarActuacion(d.actuacionId)
  if (!d.motivo.trim()) throw new ErrorNegocio('Indique la causal de cierre')
  if (!(motivosDeCierre(a.caso!.tipoSolicitud) as readonly string[]).includes(d.motivo.trim())) throw new ErrorNegocio('Escoja una causal de cierre de la lista')
  if (a.alcancePendiente) throw new ErrorNegocio('Falta entregar el escrito completo que sigue al de emergencia')
  if (d.motivo.trim() === CIERRE_FALLO_FAVORABLE) {
    const fallo = await falloVigente(a.casoId)
    if (!fallo) throw new ErrorNegocio('Registre primero el fallo: el cierre se hace con un fallo favorable de primera o segunda instancia')
    if (fallo.favorable !== true) throw new ErrorNegocio(`El fallo de ${fallo.instancia === 'SEGUNDA' ? 'segunda' : 'primera'} instancia registrado no es favorable: el caso sigue abierto`)
  }
  const ahora = new Date()
  await a.update({ estado: 'CERRADA', fechaCierre: ahora })
  // Sin otras actuaciones abiertas, el caso también se cierra con la misma causal
  const abiertas = await Actuacion.count({ where: { casoId: a.casoId, estado: { [Op.ne]: 'CERRADA' } } })
  if (!abiertas) await Caso.update({ estado: 'CERRADO', fechaCierre: ahora, motivoCierre: d.motivo.trim().slice(0, 200) }, { where: { id: a.casoId }, individualHooks: true })
}

// =====================================
// NULIDAD (reunión 18-nov)
// El auxiliar que la recibió revisa el caso y decide en qué etapa queda el radicado. La actuación pasa a
// esa etapa y se reparte de nuevo al equipo que la atiende (puede tocarle a él mismo); sus documentos van
// a la carpeta de la etapa. La fecha de asignación no cambia: el ANS cuenta desde que llegó la nulidad
// =====================================
export const clasificarNulidad = async (d: { actuacionId: number, etapa: Etapa, nota?: string | null, usuario: { id: number, nombre: string } }) => {
  const a = await cargarActuacion(d.actuacionId)
  if (a.etapa !== 'NULIDAD') throw new ErrorNegocio('Esta actuación no es una nulidad por clasificar')
  if (!(ETAPAS_PROCESO as readonly string[]).includes(d.etapa)) throw new ErrorNegocio('Indique la etapa en que queda: contestación, impugnación, cumplimiento, requerimiento previo o desacato')
  const abierta = await Actuacion.findOne({ where: { casoId: a.casoId, etapa: d.etapa, estado: { [Op.ne]: 'CERRADA' }, id: { [Op.ne]: a.id } }, attributes: ['id'] })
  if (abierta) throw new ErrorNegocio(`El caso ya tiene abierta la etapa de ${NOMBRES_ETAPAS[d.etapa].toLowerCase()}: registre la nulidad como nota en esa actuación y cierre esta`)

  const reparto = await repartir(d.etapa)
  await a.update({
    etapa: d.etapa, origenNulidad: true, fechaClasificacion: new Date(),
    // Empieza de nuevo con quien atiende la etapa; si no hay auxiliares en ella, sigue con el actual
    estado: 'POR_ASUMIR', fechaAsumida: null,
    ...(reparto.auxiliarId ? reparto : {}),
    fechaImpugnacion: d.etapa === 'IMPUGNACION' ? a.fechaAsignacion : null
  })
  await Caso.update({ etapaActual: d.etapa }, { where: { id: a.casoId }, individualHooks: true })
  // D12: el cumplimiento atiende los fallos desfavorables que lo esperaban
  if (d.etapa === 'CUMPLIMIENTO') {
    const delCaso = await Actuacion.findAll({ where: { casoId: a.casoId }, attributes: ['id'] })
    await Decision.update({ actuacionCumplimientoId: a.id }, { where: { requiereCumplimiento: true, actuacionCumplimientoId: null, actuacionId: delCaso.map(x => x.id) } })
  }
  await recalcularPlazos(a.id)
  await HistorialCaso.create({
    casoId: a.casoId, actuacionId: a.id, seccion: 'NULIDAD', accion: 'MODIFICADO',
    cambios: [{ campo: 'Queda en', antes: 'Nulidad', despues: NOMBRES_ETAPAS[d.etapa] }, ...(d.nota?.trim() ? [{ campo: 'Nota', antes: null, despues: d.nota.trim().slice(0, 2000) }] : [])],
    usuarioId: d.usuario.id, nombreUsuario: d.usuario.nombre, origen: 'Casos'
  })

  // Los documentos que llegaron con la nulidad pasan a la carpeta de la etapa (SharePoint va aparte:
  // si falla, el archivo queda donde estaba y ligado a la actuación)
  const anterior = `${carpetaCaso(a.caso!)}/${NOMBRES_ETAPAS.NULIDAD}/`
  for (const archivo of await Archivo.findAll({ where: { actuacionId: a.id } })) {
    if (!archivo.proveedor || !archivo.ruta?.startsWith(anterior)) continue
    const sub = archivo.ruta.slice(anterior.length).split('/').slice(0, -1).join('/')
    try {
      await archivo.update(await moverArchivo({ proveedor: archivo.proveedor, ruta: archivo.ruta, itemId: archivo.itemId, webUrl: archivo.webUrl }, `${carpetaCaso(a.caso!)}/${NOMBRES_ETAPAS[d.etapa]}${sub ? `/${sub}` : ''}`))
    } catch (error) {
      console.error('❌ No se pudo mover el documento de la nulidad', archivo.id, error)
    }
  }
  const auxiliar = reparto.auxiliarId ? await Usuario.findByPk(reparto.auxiliarId, { attributes: ['nombre'] }) : null
  return { etapa: d.etapa, auxiliar: auxiliar?.nombre ?? null }
}
