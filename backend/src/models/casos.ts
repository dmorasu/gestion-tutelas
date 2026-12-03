import { Table, Column, Model, DataType, ForeignKey, BelongsTo, HasMany, Default, Unique, AllowNull, Index } from 'sequelize-typescript'
import { Usuario, Equipo } from './usuarios'
import { Juzgado, MotivoDevolucion } from './catalogos'
import type { Criticidad, Etapa, EstadoActuacion, TipoSolicitud, UnidadTermino } from '../services/constantes'

// =====================================
// CASO: un radicado. Agrupa las actuaciones de todas sus etapas.
// =====================================
@Table({ tableName: 'casos' })
export class Caso extends Model {
  // Judicial de 23 dígitos; en una PQRS, el radicado de la entidad (alfanumérico)
  @Unique
  @AllowNull(false)
  @Column(DataType.STRING(40))
  declare radicado: string

  // Número interno de la firma (GPA-AAAA-NNNNN). Va en el acuse de la asignación: el cliente puede
  // usarlo cuando no tenga el radicado a mano (correo del cliente, punto 3.3)
  @Unique
  @Column(DataType.STRING(20))
  declare numeroInterno: string | null

  @AllowNull(false)
  @Column(DataType.STRING(25))
  declare tipoSolicitud: TipoSolicitud

  @ForeignKey(() => Juzgado)
  @Column(DataType.INTEGER)
  declare juzgadoId: number | null

  @BelongsTo(() => Juzgado)
  declare juzgado?: Juzgado

  @Default('ACCIONADO')
  @Column(DataType.STRING(15))
  declare calidadEntidad: string

  // Etapa con la que llegó la primera vez: no cambia (fila 13 del Excel)
  @AllowNull(false)
  @Column(DataType.STRING(25))
  declare etapaInicial: Etapa

  // Etapa de la actuación abierta más reciente (fila 14)
  @AllowNull(false)
  @Column(DataType.STRING(25))
  declare etapaActual: Etapa

  @Default('ABIERTO')
  @Column(DataType.STRING(10))
  declare estado: 'ABIERTO' | 'CERRADO'

  @Column(DataType.DATE)
  declare fechaCierre: Date | null

  @Column(DataType.STRING(200))
  declare motivoCierre: string | null

  // Derechos involucrados (tutela) o cumplimiento exigido (acción de cumplimiento)
  @Column(DataType.TEXT)
  declare derechosInvolucrados: string | null

  @Column(DataType.TEXT)
  declare observaciones: string | null

  // Reunión 18-nov: el auxiliar resume los hechos de la tutela y marca los derechos (catálogo DERECHO).
  // Van en la ficha técnica y en el correo de insumos
  @Column(DataType.TEXT)
  declare resumenHechos: string | null

  @Default([])
  @AllowNull(false)
  @Column(DataType.ARRAY(DataType.INTEGER))
  declare derechosIds: number[]

  // D24: tutela por un derecho de petición sin responder. Se crea la PQRS ligada, se responde y en la
  // contestación se pide al juez hecho superado
  @Default(false)
  @AllowNull(false)
  @Column(DataType.BOOLEAN)
  declare porDerechoPeticion: boolean

  // En la PQRS ligada: la tutela de la que nace
  @ForeignKey(() => Caso)
  @Column(DataType.INTEGER)
  declare casoRelacionadoId: number | null

  // El archivo maestro de la entidad asigna este radicado a otro operador (ANS-13)
  @Default(false)
  @Column(DataType.BOOLEAN)
  declare deOtroOperador: boolean

  // Reunión 18-nov: el radicado se factura una sola vez, en el mes de su primera asignación (la de la
  // etapa con la que llegó, sea contestación, requerimiento o desacato). Las actuaciones siguientes
  // del mismo radicado van incluidas en ese pago
  @Column(DataType.DATE)
  declare fechaFacturacion: Date | null

  // Radicados de los casos que se unieron a este (eran el mismo proceso): los correos y las
  // asignaciones que lleguen con ellos siguen encontrando este caso
  @Default([])
  @AllowNull(false)
  @Column(DataType.ARRAY(DataType.STRING(40)))
  declare radicadosAlternos: string[]

  // Números internos de esos casos unidos (el cliente pudo haber respondido citándolos)
  @Default([])
  @AllowNull(false)
  @Column(DataType.ARRAY(DataType.STRING(20)))
  declare numerosInternosAlternos: string[]

  @ForeignKey(() => Usuario)
  @Column(DataType.INTEGER)
  declare registradoPorId: number | null

  @BelongsTo(() => Usuario, 'registradoPorId')
  declare registradoPor?: Usuario

  @HasMany(() => Parte)
  declare partes?: Parte[]

  @HasMany(() => Actuacion)
  declare actuaciones?: Actuacion[]
}

// Accionantes y demás partes. Varias por caso (D18)
@Table({ tableName: 'partes' })
export class Parte extends Model {
  @ForeignKey(() => Caso)
  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare casoId: number

  @BelongsTo(() => Caso, { onDelete: 'CASCADE' })
  declare caso?: Caso

  @Default('ACCIONANTE')
  @Column(DataType.STRING(20))
  declare rol: 'ACCIONANTE' | 'VINCULADO' | 'APODERADO'

  @Column(DataType.STRING(10))
  declare tipoDocumento: string | null

  @Index
  @Column(DataType.STRING(30))
  declare numeroDocumento: string | null

  @AllowNull(false)
  @Column(DataType.STRING(200))
  declare nombre: string
}

// =====================================
// ACTUACIÓN: una etapa del caso (acción, impugnación, cumplimiento, requerimiento, desacato).
// Cada bloque de la hoja "Seguimiento Acciones" es una actuación con los mismos campos.
// =====================================
@Table({ tableName: 'actuaciones' })
export class Actuacion extends Model {
  @ForeignKey(() => Caso)
  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare casoId: number

  @BelongsTo(() => Caso, { onDelete: 'CASCADE' })
  declare caso?: Caso

  @AllowNull(false)
  @Column(DataType.STRING(25))
  declare etapa: Etapa

  @Default('POR_ASUMIR')
  @Column(DataType.STRING(20))
  declare estado: EstadoActuacion

  // Nivel de riesgo (manual §13): el del asunto de la asignación o el calculado, el que sea mayor
  @Default('ORDINARIO')
  @Column(DataType.STRING(10))
  declare criticidad: Criticidad

  @Column(DataType.STRING(10))
  declare criticidadFuente: 'ASUNTO' | 'CALCULADA' | 'MANUAL' | null

  // Hora de llegada del correo de la entidad: protege el ANS aunque se registre después
  @AllowNull(false)
  @Column(DataType.DATE)
  declare fechaAsignacion: Date

  // La misma, corrida por la hora de corte y los días no hábiles (D1). Desde aquí cuentan los ANS
  @Column(DataType.DATE)
  declare fechaAsignacionEfectiva: Date | null

  // Notificación de la acción, del fallo impugnado, del requerimiento o de la apertura del desacato
  @Column(DataType.DATE)
  declare fechaNotificacion: Date | null

  // Término que da el juez (D4)
  @Column(DataType.INTEGER)
  declare terminoValor: number | null

  @Column(DataType.STRING(20))
  declare terminoUnidad: UnidadTermino | null

  // Vencimiento que informa la entidad en la asignación ([Vence: fecha y hora] del asunto).
  // Si está, manda sobre el cálculo con el término (manual §12.1)
  @Column(DataType.DATE)
  declare fechaVencimientoInformada: Date | null

  // Vencimiento del término judicial: el informado o el calculado con notificación y término
  @Column(DataType.DATE)
  declare fechaVencimiento: Date | null

  // Hasta cuándo hay que entregar el escrito para cumplir el ANS (lo menor entre el ANS y el vencimiento)
  @Column(DataType.DATE)
  declare fechaLimiteEntrega: Date | null

  @ForeignKey(() => Usuario)
  @Column(DataType.INTEGER)
  declare auxiliarId: number | null

  @BelongsTo(() => Usuario, 'auxiliarId')
  declare auxiliar?: Usuario

  // Todo escrito lo revisa el revisor del equipo antes de entregarlo (roles del cliente)
  @ForeignKey(() => Usuario)
  @Column(DataType.INTEGER)
  declare revisorId: number | null

  @BelongsTo(() => Usuario, 'revisorId')
  declare revisor?: Usuario

  @ForeignKey(() => Equipo)
  @Column(DataType.INTEGER)
  declare equipoId: number | null

  @BelongsTo(() => Equipo)
  declare equipo?: Equipo

  @Default(false)
  @Column(DataType.BOOLEAN)
  declare requiereInsumos: boolean

  // D6: la asignación llegó sin sus insumos mínimos y se pidieron los datos faltantes. Mientras
  // tanto el ANS no corre; cuando llegan, cuenta desde fechaDatosCompletos
  @Default(false)
  @AllowNull(false)
  @Column(DataType.BOOLEAN)
  declare datosFaltantesPendientes: boolean

  @Column(DataType.DATE)
  declare fechaDatosCompletos: Date | null

  // Lo que se pidió como datos faltantes (matriz de insumos, grupo general, u "otros") y si llegó.
  // La confirmación de recibido lista lo que llegó
  @Default([])
  @AllowNull(false)
  @Column(DataType.JSONB)
  declare datosSolicitados: { nombre: string, recibido: boolean }[]

  // Tipo de respuesta del escrito (catálogo TIPO_RESPUESTA): agrupa los tiempos y activa reglas como
  // la del escrito de emergencia
  @Column(DataType.INTEGER)
  declare tipoRespuestaId: number | null

  @Column(DataType.DATE)
  declare fechaAsumida: Date | null

  // El auxiliar envió el paquete al revisor (la última vez)
  @Column(DataType.DATE)
  declare fechaEnvioRevision: Date | null

  // Lo que se pide al juez (tipificado por etapa)
  @Column(DataType.TEXT)
  declare loQueSePide: string | null

  // Petición al despacho (reunión del 23-nov): las solicitudes de la etapa, del catálogo PETICION.
  // Las marca el auxiliar al enviar a revisión y van en la ficha técnica; loQueSePide queda como precisión libre
  @Default([])
  @AllowNull(false)
  @Column(DataType.ARRAY(DataType.INTEGER))
  declare peticionIds: number[]

  // Se entregó un escrito de emergencia y falta el escrito completo que lo sigue (alcance de la
  // contestación o respuesta del requerimiento o del desacato). Mientras tanto la actuación no se cierra
  @Default(false)
  @AllowNull(false)
  @Column(DataType.BOOLEAN)
  declare alcancePendiente: boolean

  // Impugnación: quién impugna y cuándo la pidió la entidad (ANS-03)
  @Column(DataType.STRING(15))
  declare origenImpugnacion: 'ACCIONANTE' | 'ACCIONADO' | null

  // Desacato (ajustes de la firma, 2026-12-03): qué gestión se atiende (requerimiento, apertura del
  // incidente, pruebas, sanción…). Lista en el parámetro SENTIDOS_GESTION_DESACATO
  @Column(DataType.STRING(120))
  declare sentidoGestion: string | null

  @Column(DataType.DATE)
  declare fechaImpugnacion: Date | null

  // Llegó como nulidad y el auxiliar la clasificó en esta etapa (reunión 18-nov)
  @Default(false)
  @AllowNull(false)
  @Column(DataType.BOOLEAN)
  declare origenNulidad: boolean

  @Column(DataType.DATE)
  declare fechaClasificacion: Date | null

  // PQRS (D23): general (15 días hábiles), documentos e información (10) o consulta (30)
  @Column(DataType.STRING(15))
  declare tipoPeticion: string | null

  // Cumplimiento: responsable (entidad, PST, ambos, otro)
  @Column(DataType.STRING(15))
  declare responsableCumplimiento: string | null

  // Actuación de la que nace (la impugnación nace de la acción, el desacato del cumplimiento...)
  @ForeignKey(() => Actuacion)
  @Column(DataType.INTEGER)
  declare actuacionOrigenId: number | null

  @Column(DataType.DATE)
  declare fechaCierre: Date | null

  @HasMany(() => SolicitudInsumo)
  declare insumos?: SolicitudInsumo[]

  @HasMany(() => Escrito)
  declare escritos?: Escrito[]

  @HasMany(() => RadicacionJuzgado)
  declare radicaciones?: RadicacionJuzgado[]

  @HasMany(() => Decision, 'actuacionId')
  declare decisiones?: Decision[]
}

@Table({ tableName: 'solicitudes_insumos' })
export class SolicitudInsumo extends Model {
  @ForeignKey(() => Actuacion)
  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare actuacionId: number

  @BelongsTo(() => Actuacion, { onDelete: 'CASCADE' })
  declare actuacion?: Actuacion

  @AllowNull(false)
  @Column(DataType.TEXT)
  declare descripcion: string

  // Insumo mínimo para empezar a contar el ANS (D6)
  @Default(true)
  @Column(DataType.BOOLEAN)
  declare minimo: boolean

  // Ítem de la matriz de insumos del que sale (null = escrito a mano) y si es documento o información
  @Column(DataType.INTEGER)
  declare itemCatalogoId: number | null

  @Column(DataType.STRING(12))
  declare clase: 'DOCUMENTO' | 'INFORMACION' | null

  // Hora de envío del correo de solicitud (automática)
  @Column(DataType.DATE)
  declare fechaSolicitud: Date | null

  // Hasta cuándo tiene el cliente para entregarlo: 2 días hábiles, el mismo día si es crítico (§11)
  @Column(DataType.DATE)
  declare fechaLimite: Date | null

  // Hora de llegada de la respuesta de la entidad (automática, por el hilo)
  @Column(DataType.DATE)
  declare fechaRecepcion: Date | null

  // Hilo del correo para emparejar la respuesta
  @Column(DataType.STRING(255))
  declare conversationId: string | null
}

// Escrito (contestación, impugnación, cumplimiento, respuesta a requerimiento, desacato).
// Cada entrega a la entidad es una versión: la 2 en adelante son correcciones de una devolución
@Table({ tableName: 'escritos' })
export class Escrito extends Model {
  @ForeignKey(() => Actuacion)
  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare actuacionId: number

  @BelongsTo(() => Actuacion, { onDelete: 'CASCADE' })
  declare actuacion?: Actuacion

  @Default(1)
  @Column(DataType.INTEGER)
  declare version: number

  @AllowNull(false)
  @Column(DataType.STRING(30))
  declare tipo: string

  // PRINCIPAL: el escrito de la etapa. EMERGENCIA: el que sale antes, mientras llegan los insumos
  // (reunión del 23-nov). ALCANCE: el escrito completo que sigue a una emergencia
  @Default('PRINCIPAL')
  @AllowNull(false)
  @Column(DataType.STRING(12))
  declare clase: 'PRINCIPAL' | 'EMERGENCIA' | 'ALCANCE'

  // BORRADOR: el auxiliar lo está armando. EN_REVISION: con el revisor. AJUSTE_INTERNO: el revisor lo devolvió al auxiliar.
  // ENTREGADO, DEVUELTO o APROBADO: según la respuesta de la entidad
  @Default('BORRADOR')
  @Column(DataType.STRING(15))
  declare estado: 'BORRADOR' | 'EN_REVISION' | 'AJUSTE_INTERNO' | 'ENTREGADO' | 'DEVUELTO' | 'APROBADO'

  // Enlace al paquete (escrito y anexos) en el repositorio autorizado: se entrega por enlace,
  // no por adjunto (correo del cliente, punto 3.2, y manual §23)
  @Column(DataType.STRING(1000))
  declare enlace: string | null

  @ForeignKey(() => Usuario)
  @Column(DataType.INTEGER)
  declare elaboradoPorId: number | null

  @Column(DataType.DATE)
  declare fechaEnvioRevision: Date | null

  @ForeignKey(() => Usuario)
  @Column(DataType.INTEGER)
  declare revisadoPorId: number | null

  @Column(DataType.DATE)
  declare fechaRevision: Date | null

  // Lo que pidió corregir el revisor (devolución interna, no cuenta para ANS-05)
  @Column(DataType.TEXT)
  declare observacionRevision: string | null

  @Column(DataType.DATE)
  declare fechaEntregaEntidad: Date | null

  // Fecha límite del ANS al momento de entregar: los indicadores se miden contra ella, no contra
  // la de hoy (una devolución posterior la cambia)
  @Column(DataType.DATE)
  declare limiteAns: Date | null

  // Acuse o aprobación de la entidad. Sin acuse el mismo día hábil, la constancia de envío vale como recibo (§17)
  @Column(DataType.DATE)
  declare fechaAcuse: Date | null

  @Column(DataType.DATE)
  declare fechaAprobacion: Date | null

  // Correo con el que salió la entrega: su hilo empareja el acuse o la devolución
  @Column(DataType.INTEGER)
  declare correoEntregaId: number | null

  // Lo que se entregó (modelo de entrega de la firma): tipos de documento y anexos de la matriz
  @Default([])
  @AllowNull(false)
  @Column(DataType.JSONB)
  declare documentosEntregados: string[]

  @Default([])
  @AllowNull(false)
  @Column(DataType.JSONB)
  declare anexosEntregados: string[]

  // Se adjunta respuesta a un derecho de petición (se relaciona con PQRS)
  @Default(false)
  @Column(DataType.BOOLEAN)
  declare adjuntaRespuestaDP: boolean

  @HasMany(() => Devolucion)
  declare devoluciones?: Devolucion[]
}

@Table({ tableName: 'devoluciones' })
export class Devolucion extends Model {
  @ForeignKey(() => Escrito)
  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare escritoId: number

  @BelongsTo(() => Escrito, { onDelete: 'CASCADE' })
  declare escrito?: Escrito

  @AllowNull(false)
  @Column(DataType.DATE)
  declare fechaDevolucion: Date

  // Clasificación del manual (§17): fondo, falta de soporte, criterio institucional o estilo.
  // ANS-05 cuenta solo las de fondo; las de estilo no reinician el proceso
  @Default('SIN_CLASIFICAR')
  @Column(DataType.STRING(15))
  declare tipo: 'FONDO' | 'SOPORTE' | 'CRITERIO' | 'ESTILO' | 'SIN_CLASIFICAR'

  // Correo de la entidad con la devolución (capturado del buzón de entregas)
  @Column(DataType.INTEGER)
  declare correoId: number | null

  // Llegó después de los días hábiles que tiene la entidad para devolver (manual §17)
  @Default(false)
  @Column(DataType.BOOLEAN)
  declare extemporanea: boolean

  @ForeignKey(() => MotivoDevolucion)
  @Column(DataType.INTEGER)
  declare motivoId: number | null

  @BelongsTo(() => MotivoDevolucion)
  declare motivo?: MotivoDevolucion

  @Column(DataType.TEXT)
  declare observacion: string | null

  // Plazo para corregir (ANS-06) y cuándo se entregó la corrección
  @Column(DataType.DATE)
  declare fechaLimiteCorreccion: Date | null

  @Column(DataType.DATE)
  declare fechaNuevaEntrega: Date | null
}

// La entidad radica el escrito en el juzgado (D17): por constancia en el buzón o marcado a mano
@Table({ tableName: 'radicaciones_juzgado' })
export class RadicacionJuzgado extends Model {
  @ForeignKey(() => Actuacion)
  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare actuacionId: number

  @BelongsTo(() => Actuacion, { onDelete: 'CASCADE' })
  declare actuacion?: Actuacion

  @AllowNull(false)
  @Column(DataType.DATE)
  declare fechaRadicacion: Date

  @Default('MANUAL')
  @Column(DataType.STRING(10))
  declare fuente: 'CORREO' | 'MANUAL'

  @Column(DataType.INTEGER)
  declare correoId: number | null
}

@Table({ tableName: 'decisiones' })
export class Decision extends Model {
  @ForeignKey(() => Actuacion)
  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare actuacionId: number

  @BelongsTo(() => Actuacion, { foreignKey: 'actuacionId', onDelete: 'CASCADE' })
  declare actuacion?: Actuacion

  @AllowNull(false)
  @Column(DataType.STRING(10))
  declare instancia: 'PRIMERA' | 'SEGUNDA' | 'DESACATO'

  @Column(DataType.DATEONLY)
  declare fechaDecision: string | null

  @Column(DataType.DATE)
  declare fechaNotificacion: Date | null

  @AllowNull(false)
  @Column(DataType.STRING(20))
  declare sentido: string

  // Calculado con el parámetro SENTIDOS_FAVORABLES (D13), se guarda para no recalcular reportes
  @Column(DataType.BOOLEAN)
  declare favorable: boolean | null

  // Primera instancia: hasta cuándo se puede impugnar (D5)
  @Column(DataType.DATE)
  declare fechaVenceImpugnacion: Date | null

  // D5: notificada por correo electrónico (Ley 2213 de 2022 puede sumar días al término)
  @Default(false)
  @AllowNull(false)
  @Column(DataType.BOOLEAN)
  declare notificadaPorCorreo: boolean

  // D12: fallo desfavorable que exige memorial de cumplimiento, y la actuación que lo atiende
  // (null mientras la entidad no asigna el cumplimiento)
  @Default(false)
  @AllowNull(false)
  @Column(DataType.BOOLEAN)
  declare requiereCumplimiento: boolean

  @ForeignKey(() => Actuacion)
  @Column(DataType.INTEGER)
  declare actuacionCumplimientoId: number | null

  // D29: sanción en desacato o vulneración por extemporaneidad causada solo por la entrega tardía
  // del escrito, acreditada en el acta de seguimiento: el caso no causa remuneración
  @Default(false)
  @AllowNull(false)
  @Column(DataType.BOOLEAN)
  declare sancionAtribuible: boolean
}

// =====================================
// RELACIÓN ENTRE CASOS (reunión 18-nov)
// Dos radicados que pueden ser el mismo asunto. La app sugiere y una persona decide:
// - MISMO_PROCESO: el mismo proceso con otro radicado (otra instancia o recurso, o mal digitado). Se
//   factura una sola vez (el que llegó primero) y el coordinador puede unirlos en un solo caso
// - TEMERIDAD: el mismo accionante por los mismos hechos en otra tutela. Cada radicado se factura
// - ANTECEDENTE: el accionante figura en otro caso, sin que sea el mismo asunto. Cada radicado se factura
// Se guarda una fila por pareja (casoId es el más antiguo) y se lee en los dos sentidos
// =====================================
export const TIPOS_RELACION = ['MISMO_PROCESO', 'TEMERIDAD', 'ANTECEDENTE'] as const
export type TipoRelacion = typeof TIPOS_RELACION[number]

@Table({ tableName: 'casos_relaciones', indexes: [{ unique: true, fields: ['casoId', 'relacionadoId'] }] })
export class CasoRelacion extends Model {
  @ForeignKey(() => Caso)
  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare casoId: number

  @BelongsTo(() => Caso, { foreignKey: 'casoId', onDelete: 'CASCADE' })
  declare caso?: Caso

  @ForeignKey(() => Caso)
  @AllowNull(false)
  @Column(DataType.INTEGER)
  declare relacionadoId: number

  @BelongsTo(() => Caso, { foreignKey: 'relacionadoId', onDelete: 'CASCADE' })
  declare relacionado?: Caso

  @AllowNull(false)
  @Column(DataType.STRING(20))
  declare tipo: TipoRelacion

  // SUGERIDA por la app, CONFIRMADA o DESCARTADA por una persona. La descartada no se vuelve a sugerir
  @Default('SUGERIDA')
  @AllowNull(false)
  @Column(DataType.STRING(12))
  declare estado: 'SUGERIDA' | 'CONFIRMADA' | 'DESCARTADA'

  // Por qué la sugirió la app (mismo documento, radicado igual salvo la instancia…) o la nota de quien decidió
  @Column(DataType.STRING(300))
  declare motivo: string | null

  @Column(DataType.TEXT)
  declare nota: string | null

  @ForeignKey(() => Usuario)
  @Column(DataType.INTEGER)
  declare decididoPorId: number | null

  @BelongsTo(() => Usuario, 'decididoPorId')
  declare decididoPor?: Usuario

  @Column(DataType.DATE)
  declare fechaDecision: Date | null
}
