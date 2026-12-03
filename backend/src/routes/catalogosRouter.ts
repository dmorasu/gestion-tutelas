import { Router } from 'express'
import { body, param, query } from 'express-validator'
import { Parametro, DiaNoHabil, Juzgado, Usuario, Rol, MotivoDevolucion, Equipo, PlantillaCorreo, ItemCatalogo } from '../models'
import { CATALOGOS } from '../models/catalogos'
import { manejarErroresEntrada } from '../middleware/validacion'
import { requiereRol } from '../middleware/auth'
import { cargarParametros, parametro, PARAMETROS_BASE } from '../services/parametros'
import { cargarCalendario } from '../services/calendario'
import { ROLES, ETAPAS, ETAPAS_PROCESO, PLANTILLAS, TIPOS_PETICION } from '../services/constantes'
import { MARCADORES, PLANTILLAS_BASE, vistaPrevia, enviarPrueba } from '../services/buzon/correosSalida'
import type { CodigoPlantilla } from '../services/constantes'
import { responderError, ErrorNegocio } from '../utils/errores'
import { generarContrasenaTemporal } from '../utils/politicaContrasena'
import { cifrarContrasena } from '../utils/contrasenas'
import { desbloquearCuenta, minutosBloqueoCuenta } from '../utils/intentosLogin'

const router = Router()
const administran = requiereRol(ROLES.COORDINADOR)

// ── Parámetros (supuestos de las dudas pendientes) ──
// D21: si el ámbito de PQRS está activo y los tipos de petición (para los formularios)
router.get('/pqrs', (_req, res) => {
  res.json({ activo: parametro<boolean>('AMBITO_PQRS_ACTIVO'), tiposPeticion: TIPOS_PETICION })
})

router.get('/parametros', async (_req, res) => {
  res.json(await Parametro.findAll({ order: [['duda', 'ASC NULLS LAST'], ['clave', 'ASC']] }))
})

router.put('/parametros/:clave', administran, param('clave').isIn(Object.keys(PARAMETROS_BASE)), body('valor').exists(), manejarErroresEntrada, async (req, res) => {
  try {
    const p = await Parametro.findOne({ where: { clave: String(req.params.clave) } })
    if (!p) throw new ErrorNegocio('Parámetro no existe', 404)
    // Mismo tipo que el valor original (texto, número, sí/no, lista u objeto)
    const base = PARAMETROS_BASE[p.clave as keyof typeof PARAMETROS_BASE].valor
    const tipo = (v: unknown) => (Array.isArray(v) ? 'lista' : typeof v)
    if (tipo(base) !== tipo(req.body.valor)) throw new ErrorNegocio(`El valor debe ser de tipo ${tipo(base)}`)
    if (typeof base === 'string' && /^\d{2}:\d{2}$/.test(base) && !/^([01]\d|2[0-3]):[0-5]\d$/.test(req.body.valor)) throw new ErrorNegocio('Hora no válida (HH:MM)')
    await p.update({ valor: req.body.valor, confirmado: !!req.body.confirmado })
    await cargarParametros(true)
    res.json(p)
  } catch (error) {
    responderError(res, error)
  }
})

// ── Días no hábiles (D3) ──
router.get('/dias-no-habiles', async (_req, res) => {
  res.json(await DiaNoHabil.findAll({ order: [['fecha', 'ASC']] }))
})

router.post('/dias-no-habiles', administran, body('fecha').isISO8601(), body('etapas').optional().isArray(), body('medioDia').optional().isBoolean(), manejarErroresEntrada, async (req, res) => {
  try {
    const [dia] = await DiaNoHabil.upsert({
      fecha: String(req.body.fecha).slice(0, 10), descripcion: req.body.descripcion ?? null, etapas: req.body.etapas ?? [], medioDia: req.body.medioDia === true
    })
    await cargarCalendario(true)
    res.status(201).json(dia)
  } catch (error) {
    responderError(res, error)
  }
})

router.delete('/dias-no-habiles/:id', administran, param('id').isInt(), manejarErroresEntrada, async (req, res) => {
  await DiaNoHabil.destroy({ where: { id: Number(req.params.id) } })
  await cargarCalendario(true)
  res.json({ ok: true })
})

// ── Juzgados ──
router.get('/juzgados', async (_req, res) => {
  res.json(await Juzgado.findAll({ where: { activo: true }, order: [['nombre', 'ASC']] }))
})

router.post('/juzgados', requiereRol(ROLES.COORDINADOR, ROLES.ASISTENTE), body('nombre').isString().trim().notEmpty(), manejarErroresEntrada, async (req, res) => {
  try {
    const correos = (req.body.correos ?? []).map((c: string) => String(c).trim().toLowerCase()).filter(Boolean)
    res.status(201).json(await Juzgado.create({ nombre: req.body.nombre, ciudad: req.body.ciudad ?? null, codigoDespacho: req.body.codigoDespacho || null, correos }))
  } catch (error) {
    responderError(res, error)
  }
})

router.get('/motivos-devolucion', async (_req, res) => {
  res.json(await MotivoDevolucion.findAll({ where: { activo: true }, order: [['nombre', 'ASC']] }))
})

// ── Catálogos editables: derechos, tipos de respuesta, matriz de insumos (reunión 18-nov) y peticiones (23-nov) ──
// Los formularios piden solo los activos; Configuración los pide todos (?todos=1)
router.get('/items', query('catalogo').isIn(CATALOGOS), manejarErroresEntrada, async (req, res) => {
  try {
    res.json(await ItemCatalogo.findAll({
      where: { catalogo: String(req.query.catalogo), ...(req.query.todos === '1' ? {} : { activo: true }) },
      order: [['grupo', 'ASC NULLS FIRST'], ['orden', 'ASC'], ['id', 'ASC']]
    }))
  } catch (error) {
    responderError(res, error)
  }
})

const validarItem = [
  body('nombre').optional().isString().trim().isLength({ min: 1, max: 400 }).withMessage('Escriba el nombre (hasta 400 caracteres)'),
  body('grupo').optional({ values: 'null' }).isString().trim().isLength({ max: 120 }),
  body('clase').optional({ values: 'null' }).isIn(['DOCUMENTO', 'INFORMACION'])
]

router.post('/items', administran, body('catalogo').isIn(CATALOGOS), body('nombre').exists().withMessage('Escriba el nombre'), ...validarItem, manejarErroresEntrada, async (req, res) => {
  try {
    const { catalogo, nombre } = req.body
    // La matriz de insumos siempre va por grupo y clase: así se filtra al pedir datos o insumos
    if (catalogo === 'INSUMO' && !(req.body.grupo?.trim() && req.body.clase)) throw new ErrorNegocio('Indique el grupo y si es documento o información')
    // La petición siempre es de una etapa: el auxiliar solo ve las de la etapa de su actuación
    if (catalogo === 'PETICION' && !(ETAPAS_PROCESO as readonly string[]).includes(req.body.grupo)) throw new ErrorNegocio('Indique la etapa de la petición')
    // Ajustes de la firma (2026-12-03): el tipo de contestación puede ser de una etapa o, sin grupo, de todas
    if (catalogo === 'TIPO_RESPUESTA' && req.body.grupo && !(ETAPAS_PROCESO as readonly string[]).includes(req.body.grupo)) throw new ErrorNegocio('Etapa no válida')
    const orden = (await ItemCatalogo.max<number, ItemCatalogo>('orden', { where: { catalogo } })) ?? 0
    const agrupado = catalogo === 'INSUMO' || catalogo === 'PETICION' || (catalogo === 'TIPO_RESPUESTA' && !!req.body.grupo)
    // Lo crea la firma: no es supuesto
    res.status(201).json(await ItemCatalogo.create({
      catalogo, nombre, grupo: agrupado ? req.body.grupo.trim() : null, clase: catalogo === 'INSUMO' ? req.body.clase : null, orden: orden + 1
    }))
  } catch (error) {
    responderError(res, error)
  }
})

// Renombrar, cambiar de grupo, confirmar el supuesto o apagar. No se borran: los casos guardan la
// referencia y el informe de tiempos los sigue agrupando aunque ya no se usen
router.put('/items/:id', administran, param('id').isInt(), ...validarItem, body('activo').optional().isBoolean(), body('supuesto').optional().isBoolean(), manejarErroresEntrada, async (req, res) => {
  try {
    const item = await ItemCatalogo.findByPk(Number(req.params.id))
    if (!item) throw new ErrorNegocio('El ítem no existe', 404)
    const cambios: Record<string, unknown> = {}
    for (const campo of ['nombre', 'activo', 'supuesto'] as const) if (campo in req.body) cambios[campo] = req.body[campo]
    if (item.catalogo === 'INSUMO') for (const campo of ['grupo', 'clase'] as const) if (req.body[campo]) cambios[campo] = req.body[campo]
    if (item.catalogo === 'TIPO_RESPUESTA' && 'grupo' in req.body) {
      if (req.body.grupo && !(ETAPAS_PROCESO as readonly string[]).includes(req.body.grupo)) throw new ErrorNegocio('Etapa no válida')
      cambios.grupo = req.body.grupo || null
    }
    if (item.catalogo === 'PETICION' && req.body.grupo) {
      if (!(ETAPAS_PROCESO as readonly string[]).includes(req.body.grupo)) throw new ErrorNegocio('Indique la etapa de la petición')
      cambios.grupo = req.body.grupo
    }
    // Editarlo a mano es confirmarlo
    if (cambios.nombre !== undefined) cambios.supuesto = false
    await item.update(cambios)
    res.json(item)
  } catch (error) {
    responderError(res, error)
  }
})

// ── Usuarios y perfiles ──
router.get('/usuarios', async (req, res) => {
  const usuarios = await Usuario.findAll({
    attributes: ['id', 'nombre', 'correo', 'activo', 'capacidadDiaria', 'ultimoIngreso', 'debeCambiarContrasena', 'equipoId', 'equiposAdicionales'],
    include: [{ model: Rol, attributes: ['codigo', 'nombre'], through: { attributes: [] } }, { model: Equipo, attributes: ['id', 'nombre'] }],
    order: [['nombre', 'ASC']]
  })
  // El administrador ve qué cuentas están bloqueadas por intentos fallidos
  const esAdmin = (req.roles ?? []).includes(ROLES.ADMIN)
  res.json(usuarios.map(u => ({ ...u.toJSON(), ...(esAdmin && { minutosBloqueo: minutosBloqueoCuenta(u.correo) }) })))
})

router.get('/roles', async (_req, res) => {
  res.json(await Rol.findAll({ order: [['id', 'ASC']] }))
})

// Sin registro público: el administrador crea el usuario con una contraseña temporal que se le
// muestra una sola vez para entregarla; el usuario la cambia al primer ingreso
router.post('/usuarios', requiereRol(ROLES.ADMIN),
  body('correo').isEmail().withMessage('Correo no válido'),
  body('nombre').isString().trim().notEmpty().withMessage('Falta el nombre'),
  body('roles').optional().isArray(),
  manejarErroresEntrada,
  async (req, res) => {
    try {
      const correo = String(req.body.correo).trim().toLowerCase()
      if (await Usuario.findOne({ where: { correo } })) throw new ErrorNegocio('Ya existe un usuario con ese correo')
      const temporal = generarContrasenaTemporal()
      const usuario = await Usuario.create({ correo, nombre: req.body.nombre, contrasena: await cifrarContrasena(temporal), debeCambiarContrasena: true })
      if (Array.isArray(req.body.roles) && req.body.roles.length) await usuario.$set('roles', await Rol.findAll({ where: { codigo: req.body.roles } }))
      res.status(201).json({ id: usuario.id, contrasenaTemporal: temporal })
    } catch (error) {
      responderError(res, error)
    }
  })

// Olvidó la contraseña: el administrador le da una temporal nueva (y se cierran sus sesiones)
router.post('/usuarios/:id/restablecer-contrasena', requiereRol(ROLES.ADMIN), param('id').isInt(), manejarErroresEntrada, async (req, res) => {
  try {
    const usuario = await Usuario.findByPk(Number(req.params.id))
    if (!usuario) throw new ErrorNegocio('Usuario no existe', 404)
    const temporal = generarContrasenaTemporal()
    await usuario.update({ contrasena: await cifrarContrasena(temporal), debeCambiarContrasena: true, versionSesion: usuario.versionSesion + 1 })
    desbloquearCuenta(usuario.correo)
    res.json({ contrasenaTemporal: temporal })
  } catch (error) {
    responderError(res, error)
  }
})

router.post('/usuarios/:id/desbloquear', requiereRol(ROLES.ADMIN), param('id').isInt(), manejarErroresEntrada, async (req, res) => {
  const usuario = await Usuario.findByPk(Number(req.params.id), { attributes: ['correo'] })
  if (usuario) desbloquearCuenta(usuario.correo)
  res.json({ ok: true })
})

router.put('/usuarios/:id', requiereRol(ROLES.ADMIN), param('id').isInt(), body('roles').optional().isArray(), manejarErroresEntrada, async (req, res) => {
  try {
    const usuario = await Usuario.findByPk(Number(req.params.id))
    if (!usuario) throw new ErrorNegocio('Usuario no existe', 404)
    if (usuario.id === req.usuario!.id && req.body.activo === false) throw new ErrorNegocio('No puede desactivarse a sí mismo')
    await usuario.update({
      ...('activo' in req.body && { activo: !!req.body.activo }),
      ...('capacidadDiaria' in req.body && { capacidadDiaria: req.body.capacidadDiaria ? Number(req.body.capacidadDiaria) : null }),
      ...('equipoId' in req.body && { equipoId: req.body.equipoId ? Number(req.body.equipoId) : null })
    })
    if (Array.isArray(req.body.roles)) {
      const roles = await Rol.findAll({ where: { codigo: req.body.roles } })
      await usuario.$set('roles', roles)
    }
    // Al desactivarlo o cambiarle los perfiles se cierra su sesión
    await usuario.increment('versionSesion')
    res.json({ ok: true })
  } catch (error) {
    responderError(res, error)
  }
})

// ── Equipos: un revisor y sus auxiliares, con las etapas que atienden ──
router.get('/equipos', async (_req, res) => {
  const equipos = await Equipo.findAll({
    include: [{
      model: Usuario, attributes: ['id', 'nombre', 'activo'], where: { activo: true }, required: false,
      include: [{ model: Rol, attributes: ['codigo'], through: { attributes: [] } }]
    }],
    order: [['nombre', 'ASC']]
  })
  res.json(equipos)
})

// La nulidad no es de ningún equipo: se reparte entre todos los auxiliares hasta que se clasifica
const validarEtapas = body('etapas').optional().isArray().custom((etapas: string[]) => etapas.every(e => e !== 'NULIDAD' && (ETAPAS as readonly string[]).includes(e))).withMessage('Etapa no válida')

router.post('/equipos', administran, body('nombre').isString().trim().notEmpty().withMessage('Falta el nombre'), validarEtapas, manejarErroresEntrada, async (req, res) => {
  try {
    if (await Equipo.findOne({ where: { nombre: req.body.nombre } })) throw new ErrorNegocio('Ya existe un equipo con ese nombre')
    res.status(201).json(await Equipo.create({ nombre: req.body.nombre, etapas: req.body.etapas ?? [] }))
  } catch (error) {
    responderError(res, error)
  }
})

router.put('/equipos/:id', administran, param('id').isInt(), validarEtapas, manejarErroresEntrada, async (req, res) => {
  try {
    const equipo = await Equipo.findByPk(Number(req.params.id))
    if (!equipo) throw new ErrorNegocio('El equipo no existe', 404)
    await equipo.update({
      ...('nombre' in req.body && { nombre: String(req.body.nombre).trim() }),
      ...('etapas' in req.body && { etapas: req.body.etapas }),
      ...('activo' in req.body && { activo: !!req.body.activo })
    })
    res.json(equipo)
  } catch (error) {
    responderError(res, error)
  }
})

// El coordinador arma los equipos. Ajustes de la firma (2026-12-03): una persona puede estar en varios.
// modo AGREGAR la suma a este equipo sin sacarla del suyo; MOVER la deja solo en este; QUITAR la saca
// de este (si era el principal, el siguiente de sus equipos pasa a serlo)
router.put('/equipos/miembro/:usuarioId', administran, param('usuarioId').isInt(), body('modo').optional().isIn(['AGREGAR', 'MOVER', 'QUITAR']), manejarErroresEntrada, async (req, res) => {
  try {
    const usuario = await Usuario.findByPk(Number(req.params.usuarioId))
    if (!usuario) throw new ErrorNegocio('Usuario no existe', 404)
    const equipoId = req.body.equipoId ? Number(req.body.equipoId) : null
    const modo = String(req.body.modo ?? (equipoId ? 'MOVER' : 'QUITAR'))
    if (equipoId && !(await Equipo.findByPk(equipoId))) throw new ErrorNegocio('El equipo no existe', 404)
    const adicionales = usuario.equiposAdicionales ?? []
    if (modo === 'MOVER') await usuario.update({ equipoId, equiposAdicionales: [] })
    else if (modo === 'AGREGAR') {
      if (!equipoId) throw new ErrorNegocio('Indique el equipo')
      if (!usuario.equipoId) await usuario.update({ equipoId })
      else if (usuario.equipoId !== equipoId && !adicionales.includes(equipoId)) await usuario.update({ equiposAdicionales: [...adicionales, equipoId] })
    } else if (!equipoId) await usuario.update({ equipoId: null, equiposAdicionales: [] })
    else if (usuario.equipoId === equipoId) await usuario.update({ equipoId: adicionales[0] ?? null, equiposAdicionales: adicionales.slice(1) })
    else await usuario.update({ equiposAdicionales: adicionales.filter(e => e !== equipoId) })
    res.json({ ok: true })
  } catch (error) {
    responderError(res, error)
  }
})

// ── Plantillas de los correos de salida (las del cliente están pendientes) ──
router.get('/plantillas', async (_req, res) => {
  const filas = await PlantillaCorreo.findAll()
  res.json({
    marcadores: MARCADORES,
    plantillas: Object.entries(PLANTILLAS).map(([codigo, def]) => {
      const fila = filas.find(f => f.codigo === codigo)
      const base = PLANTILLAS_BASE[codigo as CodigoPlantilla]
      return { codigo, ...def, titulo: fila?.titulo || def.titulo, asunto: fila?.asunto ?? base.asunto, cuerpo: fila?.cuerpo ?? base.cuerpo, confirmada: fila?.confirmada ?? false }
    })
  })
})

router.put('/plantillas/:codigo', administran, param('codigo').isIn(Object.keys(PLANTILLAS)),
  body('asunto').isString().trim().notEmpty().withMessage('Falta el asunto'),
  body('cuerpo').isString().trim().notEmpty().withMessage('Falta el cuerpo'),
  manejarErroresEntrada,
  async (req, res) => {
    try {
      const codigo = String(req.params.codigo)
      const [fila] = await PlantillaCorreo.findOrCreate({ where: { codigo }, defaults: { codigo, asunto: req.body.asunto, cuerpo: req.body.cuerpo } })
      await fila.update({ asunto: req.body.asunto, cuerpo: req.body.cuerpo, titulo: String(req.body.titulo ?? '').trim() || null, confirmada: !!req.body.confirmada, editada: true })
      res.json(fila)
    } catch (error) {
      responderError(res, error)
    }
  })

// Vista previa con datos de ejemplo de lo que se está editando (sin guardar)
const textoPlantilla = [body('asunto').isString(), body('cuerpo').isString(), body('titulo').optional({ values: 'null' }).isString()]
router.post('/plantillas/:codigo/vista-previa', param('codigo').isIn(Object.keys(PLANTILLAS)), ...textoPlantilla, manejarErroresEntrada, (req, res) => {
  const { asunto, html } = vistaPrevia(req.params!.codigo as CodigoPlantilla, { asunto: req.body.asunto, cuerpo: req.body.cuerpo, titulo: req.body.titulo })
  res.json({ asunto, html })
})

// La envía de verdad al correo de quien la edita, para verla en Outlook
router.post('/plantillas/:codigo/prueba', administran, param('codigo').isIn(Object.keys(PLANTILLAS)), ...textoPlantilla, manejarErroresEntrada, async (req, res) => {
  try {
    await enviarPrueba(req.params!.codigo as CodigoPlantilla, { asunto: req.body.asunto, cuerpo: req.body.cuerpo, titulo: req.body.titulo }, req.usuario!.correo)
    res.json({ ok: true, para: req.usuario!.correo })
  } catch (error) {
    responderError(res, error)
  }
})

export default router
