import Link from "next/link"
import clsx from "clsx"
import { ArrowLeft, Briefcase, FileText, Info, Mail, NotebookPen, type LucideIcon } from "lucide-react"
import { obtener } from "@/src/lib/api"
import { obtenerSesion } from "@/src/auth/dal"
import { tieneRol } from "@/src/auth/permisos"
import { ESTADOS_ACTUACION, ETAPAS, TIPOS_SOLICITUD, fechaHora, radicado, tiempoRestante, yaEntregada } from "@/src/lib/formato"
import Seccion from "@/components/ui/Seccion"
import Dato from "@/components/ui/Dato"
import Criticidad from "@/components/ui/Criticidad"
import Semaforo from "@/components/ui/Semaforo"
import Avatar from "@/components/ui/Avatar"
import PanelActuacion, { type ActuacionDetalle, type Responsable } from "./PanelActuacion"
import type { ArchivoCaso } from "./PanelTrabajo"
import HistorialCaso, { type EventoCaso } from "./componentes/HistorialCaso"
import DocumentosCaso, { type DocumentoCaso } from "./componentes/DocumentosCaso"
import CorreosCaso, { type CorreoCaso } from "./componentes/CorreosCaso"
import PqrsLigada, { type CasoRelacionado } from "./componentes/PqrsLigada"
import CasosRelacionados, { type Vinculo } from "./componentes/CasosRelacionados"
import HechosDerechos from "./componentes/HechosDerechos"
import type { ItemMatriz } from "./componentes/Matriz"

type Detalle = {
  caso: {
    id: number, radicado: string, numeroInterno: string | null, tipoSolicitud: string, calidadEntidad: string, etapaInicial: string, etapaActual: string, estado: string,
    derechosInvolucrados: string | null, observaciones: string | null, deOtroOperador: boolean, createdAt: string, motivoCierre: string | null,
    porDerechoPeticion: boolean, casoRelacionadoId: number | null, radicadosAlternos: string[], numerosInternosAlternos: string[], fechaFacturacion: string | null,
    resumenHechos: string | null, derechosIds: number[],
    juzgado: { nombre: string } | null, registradoPor: { nombre: string } | null,
    partes: { id: number, rol: string, tipoDocumento: string | null, numeroDocumento: string | null, nombre: string }[]
    actuaciones: ActuacionDetalle[]
  }
  correos: CorreoCaso[]
  archivos: (ArchivoCaso & DocumentoCaso)[]
  motivosCierre: string[]
  sentidos: Record<string, Record<string, string[]>>
  sentidosGestion: string[]
  relacionados: CasoRelacionado[]
  vinculos: Vinculo[]
  documentosEntrega: Record<string, string>
  documentoDeEscrito: Record<string, string>
  tiposRelacion: Record<string, string>
  notas: number
  tiposPeticion: Record<string, string>
  envio: string
  redirigeA: string | null
  almacen: string
}
type Usuario = { id: number, nombre: string, activo: boolean, equipoId: number | null, equiposAdicionales?: number[], roles: { codigo: string }[] }

type Pestana = "actuacion" | "informacion" | "documentos" | "correos" | "historial"

export default async function CasoPage({ params, searchParams }: { params: Promise<{ id: string }>, searchParams: Promise<{ tab?: string, actuacion?: string }> }) {
  const { id } = await params
  const filtros = await searchParams
  const sesion = await obtenerSesion()
  const gestiona = tieneRol(sesion.roles, ["ASISTENTE", "COORDINADOR"])
  const coordina = tieneRol(sesion.roles, ["COORDINADOR"])
  const tab = (["actuacion", "informacion", "documentos", "correos", "historial"].includes(filtros.tab ?? "") ? filtros.tab : "actuacion") as Pestana
  const [{ caso, correos, archivos, motivosCierre, sentidos, sentidosGestion, relacionados, vinculos, tiposRelacion, notas, tiposPeticion, envio, redirigeA, almacen, documentosEntrega, documentoDeEscrito }, historial, usuarios, derechos, tiposRespuesta, matriz] = await Promise.all([
    obtener<Detalle>(`/casos/${id}`),
    tab === "historial" ? obtener<EventoCaso[]>(`/casos/${id}/historial`).catch(() => null) : Promise.resolve(null),
    obtener<Usuario[]>("/catalogos/usuarios"),
    // Catálogos (reunión 18-nov), con los apagados para mostrar lo que ya estaba elegido
    obtener<{ id: number, nombre: string, activo: boolean }[]>("/catalogos/items?catalogo=DERECHO&todos=1"),
    obtener<{ id: number, nombre: string, activo: boolean, grupo: string | null }[]>("/catalogos/items?catalogo=TIPO_RESPUESTA&todos=1"),
    obtener<ItemMatriz[]>("/catalogos/items?catalogo=INSUMO")
  ])
  const esRevisor = tieneRol(sesion.roles, ["REVISOR"])
  // Mismas reglas que el backend (services/permisosActuacion): el botón solo aparece si el paso se puede
  // Una persona puede estar en varios equipos (sesion.equipos: el principal y los adicionales)
  const deMiEquipo = (a: ActuacionDetalle) => !!a.equipo && sesion.equipos.includes(a.equipo.id)
  const revisa = (a: ActuacionDetalle) => coordina || (esRevisor && (a.revisorId === sesion.id || deMiEquipo(a)))
  const trabaja = (a: ActuacionDetalle) => gestiona || a.auxiliarId === sesion.id || revisa(a)
  // Insumos: solo el auxiliar de la actuación o su revisor (como en services/permisosActuacion)
  const pideInsumos = (a: ActuacionDetalle) => a.auxiliarId === sesion.id || (esRevisor && (a.revisorId === sesion.id || deMiEquipo(a)))
  // Reasignar (como services/permisosActuacion): el coordinador, todo; el revisor, entre los auxiliares de su equipo
  const reasigna = (a: ActuacionDetalle) => coordina ? "TODO" as const : esRevisor && deMiEquipo(a) ? "EQUIPO" as const : null
  const enEquipo = (u: Usuario, equipoId: number) => u.equipoId === equipoId || (u.equiposAdicionales ?? []).includes(equipoId)
  const delRol = (codigo: string): Responsable[] => usuarios.filter(u => u.activo && u.roles.some(r => r.codigo === codigo)).map(u => ({ id: u.id, nombre: u.nombre }))

  // La actuación que se mira: la elegida o la abierta más reciente
  const actuaciones = caso.actuaciones
  const abiertas = actuaciones.filter(a => a.estado !== "CERRADA")
  const actual = actuaciones.find(a => a.id === Number(filtros.actuacion)) ?? abiertas[abiertas.length - 1] ?? actuaciones[actuaciones.length - 1]
  const enlace = (cambios: { tab?: Pestana, actuacion?: number }) =>
    `/casos/${caso.id}?${new URLSearchParams({ tab: cambios.tab ?? tab, ...(cambios.actuacion ?? actual?.id ? { actuacion: String(cambios.actuacion ?? actual?.id) } : {}) })}`

  const pestanas: { clave: Pestana, nombre: string, Icono: LucideIcon, insignia?: number | string | false }[] = [
    { clave: "actuacion", nombre: "Actuación", Icono: Briefcase },
    { clave: "informacion", nombre: "Información", Icono: Info, insignia: vinculos.some(v => v.estado === "SUGERIDA") && "Por revisar" },
    { clave: "documentos", nombre: "Documentos", Icono: FileText, insignia: archivos.length > 0 && archivos.length },
    { clave: "correos", nombre: "Correos", Icono: Mail, insignia: correos.some(c => c.porRevisar) ? "Por revisar" : correos.length > 0 && correos.length },
    // Bitácora: las notas de las personas y los movimientos del caso en una sola línea de tiempo
    { clave: "historial", nombre: "Bitácora", Icono: NotebookPen, insignia: notas > 0 && notas }
  ]
  const accionantes = caso.partes.filter(p => p.rol === "ACCIONANTE")
  // Reunión 18-nov: avisar al auxiliar, antes de trabajar, que el caso puede existir ya o que el
  // accionante figura en otro radicado (para valorar la temeridad)
  const porRevisar = vinculos.filter(v => v.estado === "SUGERIDA")
  const temeridad = vinculos.filter(v => v.estado === "CONFIRMADA" && v.tipo === "TEMERIDAD")
  const puedeRelacionar = gestiona || actuaciones.some(a => trabaja(a))

  return (
    <div className="space-y-6 pt-2">
      {/* ENCABEZADO */}
      <div>
        <Link href="/casos" className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-600"><ArrowLeft size={14} /> Volver a casos</Link>
        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-xl font-semibold text-slate-800">Caso {caso.numeroInterno ?? "sin número"}</h1>
              <span className={clsx("rounded-full px-2.5 py-0.5 text-xs font-semibold", caso.estado === "ABIERTO" ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200" : "bg-slate-100 text-slate-600")}>
                {caso.estado === "ABIERTO" ? "Abierto" : "Cerrado"}
              </span>
              {actual && <Criticidad valor={actual.criticidad} />}
            </div>
            <p className="mt-1 font-mono text-sm text-slate-600">{radicado(caso.radicado)}</p>
            <p className="mt-1 text-sm text-slate-500">
              {TIPOS_SOLICITUD[caso.tipoSolicitud]} · {caso.juzgado?.nombre ?? "Juzgado sin identificar"}
              {accionantes.length > 0 && ` · ${accionantes.map(p => p.nombre).join(", ")}`}
            </p>
            <p className="mt-1 text-xs text-slate-400">Registrado por {caso.registradoPor?.nombre ?? "—"} el {fechaHora(caso.createdAt)}</p>
          </div>
        </div>
      </div>

      {caso.deOtroOperador && (
        <p className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">El archivo maestro asigna este radicado a otro operador (ANS-13). Suspenda la elaboración hasta que el supervisor defina el operador.</p>
      )}
      {(porRevisar.length > 0 || temeridad.length > 0) && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {porRevisar.length > 0 && (
            <p>
              Antes de trabajarlo, revise {porRevisar.length === 1 ? "este caso" : "estos casos"}:{" "}
              {porRevisar.map((v, i) => (
                <span key={v.id}>{i > 0 && ", "}<Link href={`/casos/${v.otro.id}`} className="font-semibold underline">{v.otro.numeroInterno}</Link> ({(tiposRelacion[v.tipo] ?? v.tipo).toLowerCase()})</span>
              ))}.{" "}
              <Link href={enlace({ tab: "informacion" })} className="underline">Confirmar o descartar</Link>
            </p>
          )}
          {temeridad.length > 0 && (
            <p className={clsx(porRevisar.length > 0 && "mt-1")}>
              Posible temeridad con {temeridad.map((v, i) => <span key={v.id}>{i > 0 && ", "}<Link href={`/casos/${v.otro.id}`} className="font-semibold underline">{v.otro.numeroInterno}</Link></span>)}.
            </p>
          )}
        </div>
      )}
      {envio === "PRUEBA" && (
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-900">Modo prueba: todos los correos y enlaces salen solo a {redirigeA}.</p>
      )}
      {(envio === "SIMULADO" || almacen === "LOCAL") && (
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          {envio === "SIMULADO" && "Envío de correos simulado: se registran pero no salen. "}
          {almacen === "LOCAL" && "SharePoint sin configurar: los documentos quedan en la carpeta local de desarrollo."}
        </p>
      )}

      {/* ACTUACIONES DEL CASO (si hay más de una) */}
      {actuaciones.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {actuaciones.map(a => (
            <Link key={a.id} href={enlace({ actuacion: a.id })}
              className={clsx("rounded-lg border px-3 py-2 text-xs transition", a.id === actual?.id ? "border-slate-800 bg-slate-800 text-white" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50")}>
              <span className="font-semibold">{ETAPAS[a.etapa]}</span> · {ESTADOS_ACTUACION[a.estado]}
            </Link>
          ))}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* COLUMNA PRINCIPAL */}
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <nav className="flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-sm" aria-label="Secciones del caso">
            {pestanas.map(({ clave, nombre, Icono, insignia }) => (
              <Link key={clave} href={enlace({ tab: clave })} aria-current={tab === clave ? "page" : undefined}
                className={clsx("inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition",
                  tab === clave ? "bg-slate-100 text-slate-900" : "text-slate-500 hover:bg-slate-50 hover:text-slate-700")}>
                <Icono size={15} />
                {nombre}
                {insignia ? (
                  <span className={clsx("rounded-full px-1.5 py-px text-[10px]", insignia === "Por revisar" ? "bg-amber-100 text-amber-700" : "bg-slate-200 text-slate-600")}>{insignia}</span>
                ) : null}
              </Link>
            ))}
          </nav>

          {tab === "actuacion" && actual && puedeRelacionar && caso.estado !== "CERRADO" && (!caso.resumenHechos || !caso.derechosIds.length) && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-900">
              Falta registrar {!caso.resumenHechos && !caso.derechosIds.length ? "el resumen de los hechos y los derechos" : !caso.resumenHechos ? "el resumen de los hechos" : "los derechos"}: van en la ficha técnica y en el correo de insumos.{" "}
              <Link href={enlace({ tab: "informacion" })} className="font-semibold underline">Registrarlos</Link>
            </p>
          )}
          {tab === "actuacion" && actual && (
            <PanelActuacion
              key={actual.id}
              casoId={caso.id}
              actuacion={actual}
              gestiona={gestiona}
              coordina={coordina}
              usuarioId={sesion.id}
              reasigna={reasigna(actual)}
              auxiliares={reasigna(actual) === "EQUIPO" && actual.equipo ? usuarios.filter(u => u.activo && enEquipo(u, actual.equipo!.id) && u.roles.some(r => r.codigo === "AUXILIAR")).map(u => ({ id: u.id, nombre: u.nombre })) : delRol("AUXILIAR")}
              revisores={delRol("REVISOR")}
              archivos={archivos.filter(x => x.actuacionId === actual.id)}
              puedeTrabajar={trabaja(actual)}
              puedeRevisar={revisa(actual)}
              puedePedirInsumos={pideInsumos(actual)}
              // Tipos de contestación de todas las etapas (grupo vacío) y los de esta etapa
              tiposRespuesta={tiposRespuesta.filter(t => !t.grupo || t.grupo === actual.etapa)}
              matriz={matriz}
              documentosEntrega={documentosEntrega}
              documentoDeEscrito={documentoDeEscrito}
              puedeCerrar={gestiona || revisa(actual)}
              motivosCierre={motivosCierre}
              sentidos={sentidos}
              sentidosGestion={sentidosGestion}
              decisionesCaso={actuaciones.filter(x => x.id !== actual.id).flatMap(x => (x.decisiones ?? []).map(d => ({ ...d, etapa: x.etapa })))}
              etapasAbiertas={abiertas.map(x => x.etapa)}
              porDerechoPeticion={caso.porDerechoPeticion}
              caso={{ resumenHechos: caso.resumenHechos, derechosIds: caso.derechosIds }}
              derechos={derechos}
              puedeRadicar={gestiona}
            />
          )}

          {tab === "informacion" && (
            <>
              {/* Lo que registra el auxiliar al leer la tutela va primero: lo piden la ficha y el correo de insumos */}
              <Seccion titulo="Hechos y derechos">
                <HechosDerechos casoId={caso.id} resumen={caso.resumenHechos} derechosIds={caso.derechosIds} derechos={derechos} puedeEditar={puedeRelacionar && caso.estado !== "CERRADO"} />
              </Seccion>

              <Seccion titulo="Datos del caso">
                <dl className="grid gap-x-6 gap-y-5 sm:grid-cols-3">
                  <Dato etiqueta="Número interno" valor={<span className="font-semibold text-slate-900">{caso.numeroInterno}</span>} />
                  <Dato etiqueta="Radicado" valor={<span className="font-mono">{radicado(caso.radicado)}</span>} className="sm:col-span-2" />
                  <Dato etiqueta="Tipo" valor={TIPOS_SOLICITUD[caso.tipoSolicitud]} />
                  <Dato etiqueta="Juzgado" valor={caso.juzgado?.nombre} className="sm:col-span-2" />
                  <Dato etiqueta="Calidad de la entidad" valor={caso.calidadEntidad.charAt(0) + caso.calidadEntidad.slice(1).toLowerCase()} />
                  <Dato etiqueta="Etapas" valor={caso.etapaInicial === caso.etapaActual ? ETAPAS[caso.etapaActual] : `Llegó en ${ETAPAS[caso.etapaInicial].toLowerCase()} · hoy en ${ETAPAS[caso.etapaActual].toLowerCase()}`} />
                  <Dato etiqueta="Se factura en" valor={caso.fechaFacturacion ? new Date(caso.fechaFacturacion).toLocaleDateString("es-CO", { month: "long", year: "numeric", timeZone: "America/Bogota" }) : null} />
                  {caso.radicadosAlternos.length > 0 && (
                    <Dato etiqueta="Radicados unidos" valor={<span className="font-mono">{caso.radicadosAlternos.map(radicado).join(", ")}</span>} className="sm:col-span-3" />
                  )}
                  {/* El texto libre de antes solo si el caso aún no tiene los derechos del catálogo */}
                  {!caso.derechosIds.length && caso.derechosInvolucrados && <Dato etiqueta="Derechos (registro anterior)" valor={caso.derechosInvolucrados} className="sm:col-span-3" />}
                  {caso.observaciones && <Dato etiqueta="Observaciones" valor={<span className="whitespace-pre-line">{caso.observaciones}</span>} className="sm:col-span-3" />}
                  {caso.motivoCierre && <Dato etiqueta="Causal de cierre" valor={caso.motivoCierre} className="sm:col-span-3" />}
                </dl>
              </Seccion>

              <div className="grid gap-6 xl:grid-cols-2">
                <Seccion titulo="Partes" acciones={caso.partes.length > 0 ? <span className="chip border-slate-200 bg-slate-50 text-slate-600">{caso.partes.length}</span> : null}>
                  {caso.partes.length === 0 ? <p className="text-xs text-slate-500">Sin partes registradas.</p> : (
                    <ul className="space-y-3">
                      {caso.partes.map(p => (
                        <li key={p.id} className="flex items-center gap-3">
                          <Avatar nombre={p.nombre} tamano="sm" apagado={p.rol !== "ACCIONANTE"} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-slate-800">{p.nombre}</p>
                            <p className="text-xs text-slate-500">{[p.tipoDocumento, p.numeroDocumento].filter(Boolean).join(" ") || "Sin documento"}</p>
                          </div>
                          <span className="chip border-slate-200 bg-slate-50 text-slate-600">{p.rol.charAt(0) + p.rol.slice(1).toLowerCase()}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Seccion>
                <Seccion titulo={caso.tipoSolicitud === "PQRS" ? "Tutela relacionada" : "PQRS ligada"}>
                  <PqrsLigada casoId={caso.id} esPqrs={caso.tipoSolicitud === "PQRS"} relacionados={relacionados} tiposPeticion={tiposPeticion} puedeCrear={gestiona && caso.estado !== "CERRADO"} />
                </Seccion>
              </div>

              <Seccion titulo="Casos relacionados" acciones={porRevisar.length > 0 ? <span className="chip border-amber-200 bg-amber-50 text-amber-700">{porRevisar.length} por revisar</span> : null}>
                <CasosRelacionados casoId={caso.id} vinculos={vinculos} tipos={tiposRelacion} puedeDecidir={puedeRelacionar} coordina={coordina} />
              </Seccion>
            </>
          )}

          {tab === "documentos" && (
            <Seccion titulo="Documentos del expediente">
              <DocumentosCaso
                actuaciones={actuaciones.map(a => ({ id: a.id, etapa: a.etapa, escritos: a.escritos.map(e => ({ id: e.id, version: e.version })) }))}
                documentos={archivos}
                puedeSubir={idActuacion => { const a = actuaciones.find(x => x.id === idActuacion); return !!a && a.estado !== "CERRADA" && trabaja(a) }}
              />
            </Seccion>
          )}

          {tab === "correos" && (
            <Seccion titulo="Correos del caso">
              <CorreosCaso
                casoId={caso.id}
                correos={correos}
                actuaciones={abiertas.filter(trabaja).map(a => ({ id: a.id, etapa: a.etapa, nombre: ETAPAS[a.etapa] }))}
                puedeEscribir={abiertas.some(trabaja)}
              />
            </Seccion>
          )}

          {tab === "historial" && (
            <Seccion titulo="Bitácora del caso">
              <HistorialCaso eventos={historial} casoId={caso.id} puedeEscribir={gestiona || actuaciones.some(trabaja)}
                etapas={actuaciones.map(a => ({ id: a.id, nombre: ETAPAS[a.etapa] }))} actuacionInicial={actual?.id ?? null} />
            </Seccion>
          )}
        </div>

        {/* COLUMNA LATERAL: responsables y, fuera de la pestaña de actuación (que ya los muestra), los plazos */}
        {actual && (
          <aside className="space-y-6">
            {tab !== "actuacion" && (
              <Seccion titulo={`Plazos · ${ETAPAS[actual.etapa]}`}>
                <dl className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-600">{ESTADOS_ACTUACION[actual.estado]}</span>
                    {actual.semaforo && <Semaforo valor={actual.semaforo} />}
                  </div>
                  <Dato etiqueta="Límite de entrega (ANS)" valor={actual.fechaLimiteEntrega
                    ? <><b className="text-slate-900">{fechaHora(actual.fechaLimiteEntrega)}</b>{!yaEntregada(actual.estado) && <span className="block text-slate-500">{tiempoRestante(actual.fechaLimiteEntrega)}</span>}</>
                    : actual.requiereInsumos ? "Suspendido mientras llegan los insumos" : null} />
                  <Dato etiqueta={actual.fechaVencimientoInformada ? "Vence (informado por la entidad)" : "Vencimiento judicial"} valor={fechaHora(actual.fechaVencimiento)} />
                </dl>
              </Seccion>
            )}
            <Seccion titulo="Responsables">
              <ul className="space-y-4">
                {[["Auxiliar jurídico", actual.auxiliar?.nombre], ["Revisor", actual.revisor?.nombre]].map(([rol, nombre]) => (
                  <li key={rol} className="flex items-center gap-3">
                    <Avatar nombre={nombre ?? "?"} apagado={!nombre} />
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{rol}</p>
                      <p className={clsx("truncate text-sm", nombre ? "font-medium text-slate-800" : "text-amber-700")}>{nombre ?? "Sin asignar"}</p>
                    </div>
                  </li>
                ))}
              </ul>
              {actual.equipo && <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">Equipo <span className="font-medium text-slate-700">{actual.equipo.nombre}</span></p>}
            </Seccion>
          </aside>
        )}
      </div>
    </div>
  )
}
