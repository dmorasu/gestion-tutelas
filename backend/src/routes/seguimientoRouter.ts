import { Router } from 'express'
import multer from 'multer'
import { body, param, query } from 'express-validator'
import { Op } from 'sequelize'
import { Alerta, Caso, CorteAlertas, Informe, RadicadoOtroOperador, Usuario, Archivo } from '../models'
import { manejarErroresEntrada } from '../middleware/validacion'
import { requiereRol } from '../middleware/auth'
import { alcanceActuaciones } from '../services/permisosActuacion'
import { tableroDiario, calcularAns } from '../services/indicadores'
import { cierreDelDia } from '../services/cierreDia'
import { productividadDelDia, tiemposDelPeriodo } from '../services/tiempos'
import { esInterna, detectarAlertas, emitirAlerta, descartarAlerta, reenviarAlerta, enviarCorte, reenviarCorte, proximoCorte, NOMBRES_ALERTA } from '../services/alertas'
import { parametro } from '../services/parametros'
import { generarInforme, periodoAnterior } from '../services/informes'
import { cargarArchivoMaestro } from '../services/archivoMaestro'
import { asistenciaDelDia, guardarAsistencia } from '../services/asistencia'
import { ROLES } from '../services/constantes'
import { enBogota } from '../utils/fechaColombia'
import { responderError, ErrorNegocio } from '../utils/errores'

const router = Router()
const coordinan = requiereRol(ROLES.COORDINADOR)
const supervisan = requiereRol(ROLES.COORDINADOR, ROLES.REVISOR, ROLES.ASISTENTE)
// Reunión 18-nov: los asistentes revisan los cortes y envían o reenvían las alertas que lo ameriten
const emiten = requiereRol(ROLES.COORDINADOR, ROLES.ASISTENTE)
const carga = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } })

// Tablero diario: cada perfil ve lo suyo (el auxiliar sus casos; el revisor su equipo; el resto todo)
router.get('/tablero', async (req, res) => {
  try {
    res.json(await tableroDiario(alcanceActuaciones(req)))
  } catch (error) {
    responderError(res, error)
  }
})

// Cierre del día: lo que respondió cada persona y en qué casos (cada perfil, lo que ve)
router.get('/cierre-dia', query('dia').optional().isISO8601(), manejarErroresEntrada, async (req, res) => {
  try {
    res.json(await cierreDelDia(alcanceActuaciones(req), req.query.dia ? String(req.query.dia).slice(0, 10) : undefined))
  } catch (error) {
    responderError(res, error)
  }
})

// Productividad del día de quien consulta (su tablero): elaborados, corregidos, revisados, registros
router.get('/productividad', query('dia').optional().isISO8601(), manejarErroresEntrada, async (req, res) => {
  try {
    const dia = req.query.dia ? String(req.query.dia).slice(0, 10) : enBogota(new Date()).dia
    const propia = (await productividadDelDia(dia, { usuarioIds: [req.usuario!.id] })).get(req.usuario!.id) ?? null
    res.json({ dia, productividad: propia })
  } catch (error) {
    responderError(res, error)
  }
})

// Tiempos de cada paso por etapa, tipo de respuesta y persona (por defecto, el mes en curso)
router.get('/tiempos', supervisan, query('desde').optional().isISO8601(), query('hasta').optional().isISO8601(), manejarErroresEntrada, async (req, res) => {
  try {
    const hoy = enBogota(new Date()).dia
    const desde = String(req.query.desde ?? `${hoy.slice(0, 8)}01`).slice(0, 10)
    const hasta = String(req.query.hasta ?? hoy).slice(0, 10)
    res.json(await tiemposDelPeriodo(desde, hasta))
  } catch (error) {
    responderError(res, error)
  }
})

// ANS de un periodo (por defecto, el mes en curso hasta hoy)
router.get('/ans', supervisan, query('desde').optional().isISO8601(), query('hasta').optional().isISO8601(), manejarErroresEntrada, async (req, res) => {
  try {
    const hoy = enBogota(new Date()).dia
    const desde = String(req.query.desde ?? `${hoy.slice(0, 8)}01`).slice(0, 10)
    const hasta = String(req.query.hasta ?? hoy).slice(0, 10)
    res.json({ desde, hasta, indicadores: await calcularAns(desde, hasta) })
  } catch (error) {
    responderError(res, error)
  }
})

// ── Alertas ──
router.get('/alertas', supervisan, async (req, res) => {
  try {
    const estado = String(req.query.estado || 'PENDIENTE')
    const alertas = await Alerta.findAll({
      where: estado === 'TODAS' ? {} : { estado },
      include: [{ model: Caso, attributes: ['id', 'numeroInterno', 'radicado'] }, { model: Usuario, attributes: ['nombre'] }, { model: CorteAlertas, attributes: ['id', 'dia', 'hora', 'automatico'] }],
      order: [['fechaDeteccion', estado === 'PENDIENTE' ? 'ASC' : 'DESC']],
      limit: 300
    })
    // Si es interna (equipo de la firma) o va al cliente, según el parámetro ALERTAS_INTERNAS
    res.json({ alertas: alertas.map(a => ({ ...a.toJSON(), interna: esInterna(a.tipo) })), nombres: NOMBRES_ALERTA })
  } catch (error) {
    responderError(res, error)
  }
})

router.post('/alertas/detectar', supervisan, async (_req, res) => {
  try {
    res.json({ nuevas: await detectarAlertas() })
  } catch (error) {
    responderError(res, error)
  }
})

router.post('/alertas/:id/emitir', emiten, param('id').isInt(), manejarErroresEntrada, async (req, res) => {
  try {
    res.json(await emitirAlerta({ alertaId: Number(req.params.id), usuarioId: req.usuario!.id, nota: req.body.nota }))
  } catch (error) {
    responderError(res, error)
  }
})

router.post('/alertas/:id/reenviar', emiten, param('id').isInt(), manejarErroresEntrada, async (req, res) => {
  try {
    res.json(await reenviarAlerta({ alertaId: Number(req.params.id), usuarioId: req.usuario!.id, nota: req.body.nota }))
  } catch (error) {
    responderError(res, error)
  }
})

// Cortes: los últimos enviados y cuándo sale el próximo
router.get('/alertas/cortes', supervisan, async (_req, res) => {
  try {
    const cortes = await CorteAlertas.findAll({ include: [{ model: Usuario, attributes: ['nombre'] }], order: [['createdAt', 'DESC']], limit: 60 })
    res.json({
      cortes,
      proximo: parametro<boolean>('ENVIO_AUTOMATICO_ALERTAS') ? proximoCorte() : null,
      destinatarios: parametro<string[]>('CORREOS_ALERTAS').filter(Boolean)
    })
  } catch (error) {
    responderError(res, error)
  }
})

// Corte a mano: sale ya con todas las pendientes (por ejemplo, si el worker no está corriendo)
router.post('/alertas/cortes', emiten, async (req, res) => {
  try {
    const corte = await enviarCorte({ hora: null, usuarioId: req.usuario!.id })
    if (corte.estado === 'ERROR') throw new ErrorNegocio(`No se pudo enviar el corte: ${corte.error}`)
    res.json(corte)
  } catch (error) {
    responderError(res, error)
  }
})

router.post('/alertas/cortes/:id/reenviar', emiten, param('id').isInt(), manejarErroresEntrada, async (req, res) => {
  try {
    res.json(await reenviarCorte({ corteId: Number(req.params.id), usuarioId: req.usuario!.id }))
  } catch (error) {
    responderError(res, error)
  }
})

router.post('/alertas/:id/descartar', emiten, param('id').isInt(), body('motivo').isString(), manejarErroresEntrada, async (req, res) => {
  try {
    await descartarAlerta({ alertaId: Number(req.params.id), motivo: req.body.motivo, usuarioId: req.usuario!.id })
    res.json({ ok: true })
  } catch (error) {
    responderError(res, error)
  }
})

// ── Informes ──
router.get('/informes', supervisan, async (_req, res) => {
  try {
    const informes = await Informe.findAll({
      include: [{ model: Usuario, attributes: ['nombre'] }, { model: Archivo, attributes: ['id', 'nombre', 'proveedor', 'webUrl'] }],
      order: [['desde', 'DESC'], ['createdAt', 'DESC']],
      limit: 100
    })
    res.json({ informes, sugerido: { SEMANAL: periodoAnterior('SEMANAL'), MENSUAL: periodoAnterior('MENSUAL') } })
  } catch (error) {
    responderError(res, error)
  }
})

router.post('/informes', coordinan, body('tipo').isIn(['SEMANAL', 'MENSUAL']), body('desde').isISO8601(), manejarErroresEntrada, async (req, res) => {
  try {
    res.status(201).json(await generarInforme({ tipo: req.body.tipo, desde: String(req.body.desde).slice(0, 10), usuarioId: req.usuario!.id }))
  } catch (error) {
    responderError(res, error)
  }
})

// ── Archivo maestro de otros operadores ──
router.get('/archivo-maestro', supervisan, async (req, res) => {
  try {
    // Judicial (solo dígitos) o PQRS (alfanumérico normalizado)
    const q = String(req.query.q ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
    const [total, muestra, ultima, marcados, pqrs] = await Promise.all([
      RadicadoOtroOperador.count(),
      RadicadoOtroOperador.findAll({ where: q.length >= 4 ? { radicado: { [Op.like]: `%${q}%` } } : {}, order: [['radicado', 'ASC']], limit: 100 }),
      RadicadoOtroOperador.findOne({ order: [['createdAt', 'DESC']], attributes: ['archivoMaestro', 'createdAt'] }),
      Caso.findAll({ where: { deOtroOperador: true }, attributes: ['id', 'numeroInterno', 'radicado', 'estado'], limit: 200 }),
      RadicadoOtroOperador.count({ where: { tipo: 'PQRS' } })
    ])
    res.json({ total, pqrs, muestra, ultima, marcados })
  } catch (error) {
    responderError(res, error)
  }
})

router.post('/archivo-maestro', coordinan, carga.single('archivo'), async (req, res) => {
  try {
    if (!req.file) throw new ErrorNegocio('Adjunte el archivo maestro')
    const nombre = Buffer.from(req.file.originalname, 'latin1').toString('utf8')
    res.json(await cargarArchivoMaestro(req.file.buffer, nombre, String(req.body.operador ?? '').trim() || null))
  } catch (error) {
    responderError(res, error)
  }
})

// ── Asistencia diaria (D27, ANS-11) ──
const registranAsistencia = requiereRol(ROLES.COORDINADOR, ROLES.ASISTENTE)
router.get('/asistencia', registranAsistencia, query('fecha').optional().isISO8601(), manejarErroresEntrada, async (req, res) => {
  try {
    res.json(await asistenciaDelDia(String(req.query.fecha ?? enBogota(new Date()).dia).slice(0, 10)))
  } catch (error) {
    responderError(res, error)
  }
})

router.put('/asistencia', registranAsistencia, body('fecha').isISO8601(), body('registros').isArray({ min: 1 }), manejarErroresEntrada, async (req, res) => {
  try {
    res.json(await guardarAsistencia({ fecha: String(req.body.fecha).slice(0, 10), registros: req.body.registros, usuarioId: req.usuario!.id }))
  } catch (error) {
    responderError(res, error)
  }
})

export default router
