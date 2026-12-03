"use client"

import Link from "next/link"
import { useState, useTransition } from "react"
import { toast } from "react-toastify"
import { ArrowRightCircle, Gavel } from "lucide-react"
import { abrirCumplimiento, actualizarActuacion, continuarProceso, marcarSancion, pasoActuacion } from "../../acciones"
import { CRITICIDADES, ETAPAS, INSTANCIAS, SENTIDOS, fechaHora, isoDesdeLocal } from "@/src/lib/formato"

export type DecisionFila = {
  id: number, instancia: string, sentido: string, fechaDecision: string | null, fechaNotificacion: string | null, notificadaPorCorreo: boolean,
  favorable: boolean | null, fechaVenceImpugnacion: string | null, requiereCumplimiento: boolean, actuacionCumplimientoId: number | null,
  sancionAtribuible: boolean
}

type Props = {
  casoId: number, actuacionId: number, etapa: string, decisiones: DecisionFila[]
  // Fallos de las otras actuaciones del caso: en impugnación, el de primera que se impugna; en desacato, el que se cumple
  delCaso: (DecisionFila & { etapa: string })[]
  // Lo que se registra en cada instancia de esta etapa (backend: FALLOS_POR_ETAPA)
  sentidos: Record<string, string[]>
  // Desacato: el sentido de la gestión (parámetro SENTIDOS_GESTION_DESACATO)
  sentidoGestion: string | null, sentidosGestion: string[]
  origenImpugnacion: string | null
  // Etapas abiertas del caso: no se ofrece pasar a una que ya está abierta
  etapasAbiertas: string[]
  puedeRegistrar: boolean, puedeContinuar: boolean, coordina: boolean
}

const ETAPAS_SIGUIENTES = ["IMPUGNACION", "CUMPLIMIENTO", "REQUERIMIENTO_PREVIO", "DESACATO"]

const Resultado = ({ favorable }: { favorable: boolean | null }) => favorable === null ? null : (
  <span className={favorable ? "rounded-full bg-emerald-50 px-2 py-px text-xs text-emerald-700" : "rounded-full bg-red-50 px-2 py-px text-xs text-red-700"}>
    {favorable ? "Favorable" : "Desfavorable"}
  </span>
)

// El sentido sin repetir el resultado ("Favorable · Favorable")
const sentidoDe = (d: DecisionFila) => (["FAVORABLE", "DESFAVORABLE"].includes(d.sentido) ? null : SENTIDOS[d.sentido] ?? d.sentido)

// =====================================
// FALLOS Y CONTINUIDAD DEL PROCESO (D12, D13 y ajustes de la firma del 2026-12-03)
// Cada etapa registra lo suyo: la contestación, el fallo de primera; la impugnación, si la primera fue
// favorable o desfavorable y la segunda (revoca y niega, revoca y ampara…); el desacato, el sentido de
// la gestión y la decisión del incidente. Con el fallo, el proceso pasa a la etapa siguiente en el
// mismo caso y se reparte al equipo de esa etapa
// =====================================
export default function Fallos({ casoId, actuacionId, etapa, decisiones, delCaso, sentidos, sentidoGestion, sentidosGestion, origenImpugnacion, etapasAbiertas, puedeRegistrar, puedeContinuar, coordina }: Props) {
  const [pendiente, iniciar] = useTransition()
  const [abierto, setAbierto] = useState<"" | "fallo" | "continuar">("")
  const primeraDelCaso = [...delCaso, ...decisiones].filter(d => d.instancia === "PRIMERA").at(-1) ?? null
  // En impugnación no se registra de nuevo la primera si ya está en el caso
  const instancias = Object.keys(sentidos).filter(i => !(etapa === "IMPUGNACION" && i === "PRIMERA" && primeraDelCaso))
  const [instancia, setInstancia] = useState(instancias[0] ?? "")
  const ultimo = [...delCaso, ...decisiones].filter(d => d.instancia !== "DESACATO").at(-1) ?? null
  // Lo más común después de un fallo desfavorable de la contestación es impugnar
  const sugerida = etapa === "ACCION" && ultimo?.favorable === false ? "IMPUGNACION" : etapa === "REQUERIMIENTO_PREVIO" ? "DESACATO" : ""
  const disponibles = ETAPAS_SIGUIENTES.filter(e => !etapasAbiertas.includes(e))
  const [siguiente, setSiguiente] = useState(disponibles.includes(sugerida) ? sugerida : disponibles[0] ?? "")

  const ejecutar = (fn: () => Promise<{ ok: boolean, errores?: string[] }>, mensaje: string) => iniciar(async () => {
    const r = await fn()
    if (!r.ok) return void toast.error(r.errores?.join(". "))
    toast.success(mensaje)
    setAbierto("")
  })

  const registrar = (d: FormData) => ejecutar(() => pasoActuacion(casoId, actuacionId, "decision", {
    instancia, sentido: d.get("sentido"), fechaDecision: d.get("fechaDecision") || null,
    fechaNotificacion: isoDesdeLocal(String(d.get("fechaNotificacion") ?? "")), notificadaPorCorreo: d.get("porCorreo") === "on"
  }), "Fallo registrado")

  const continuar = (d: FormData) => ejecutar(() => continuarProceso(casoId, {
    etapa: siguiente,
    fechaAsignacion: isoDesdeLocal(String(d.get("fechaAsignacion") ?? "")) || null,
    fechaVencimiento: isoDesdeLocal(String(d.get("fechaVencimiento") ?? "")) || null,
    criticidad: d.get("criticidad") || null,
    origenImpugnacion: siguiente === "IMPUGNACION" ? d.get("origenImpugnacion") : null,
    nota: String(d.get("nota") ?? "").trim() || null
  }), `El proceso pasó a ${ETAPAS[siguiente]?.toLowerCase()} y se repartió`)

  const abrir = (decisionId: number) => {
    if (!confirm("¿Abrir el cumplimiento sin esperar la asignación por correo? La asignación queda con la hora de ahora.")) return
    ejecutar(() => abrirCumplimiento(casoId, decisionId), "Cumplimiento abierto")
  }

  const sancion = (d: DecisionFila) => {
    const nuevo = !d.sancionAtribuible
    if (!confirm(nuevo ? "¿Marcar la sanción como atribuible a la entrega tardía? El caso no causa remuneración." : "¿Quitar la marca de sanción atribuible?")) return
    ejecutar(() => marcarSancion(casoId, d.id, nuevo), nuevo ? "Marcado sin remuneración" : "Marca quitada")
  }

  const titulo = etapa === "IMPUGNACION" ? "Impugnación" : etapa === "DESACATO" ? "Desacato" : "Fallos"
  const fallodeDesacato = etapa === "DESACATO" ? [...delCaso].reverse().find(d => d.instancia === "SEGUNDA") ?? [...delCaso].reverse().find(d => d.instancia === "PRIMERA") ?? null : null

  return (
    <section className="tarjeta overflow-hidden text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-700"><Gavel size={15} className="text-slate-400" />{titulo}</h3>
        <div className="flex flex-wrap gap-2">
          {puedeRegistrar && instancias.length > 0 && (
            <button className="boton-secundario py-1.5 text-xs" onClick={() => setAbierto(abierto === "fallo" ? "" : "fallo")}>Registrar fallo</button>
          )}
          {puedeContinuar && disponibles.length > 0 && (
            <button className="boton-primario py-1.5 text-xs" onClick={() => setAbierto(abierto === "continuar" ? "" : "continuar")}>
              <ArrowRightCircle size={13} />Pasar a otra etapa
            </button>
          )}
        </div>
      </div>
      <div className="space-y-3 p-5">
        {/* VISTA DE LA IMPUGNACIÓN: el fallo que se impugna y quién impugna */}
        {etapa === "IMPUGNACION" && (
          <dl className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3 sm:grid-cols-2">
            <div>
              <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Fallo de primera instancia</dt>
              <dd className="mt-1 flex flex-wrap items-center gap-2">
                {primeraDelCaso ? <>{sentidoDe(primeraDelCaso) && <span>{sentidoDe(primeraDelCaso)}</span>}<Resultado favorable={primeraDelCaso.favorable} /></> : <span className="text-xs text-amber-700">Sin registrar: indique si fue favorable o desfavorable</span>}
              </dd>
              {primeraDelCaso?.fechaVenceImpugnacion && <dd className="mt-0.5 text-xs text-slate-500">Impugnar hasta {fechaHora(primeraDelCaso.fechaVenceImpugnacion)}</dd>}
            </div>
            <div>
              <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Quién impugna</dt>
              <dd className="mt-1">{origenImpugnacion === "ACCIONANTE" ? "El accionante: se responde (descorre)" : "La entidad"}</dd>
            </div>
          </dl>
        )}

        {/* VISTA DEL DESACATO: la gestión que se atiende y el fallo que se cumple */}
        {etapa === "DESACATO" && (
          <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3 sm:grid-cols-2">
            <div>
              <label className="text-[11px] font-medium uppercase tracking-wide text-slate-400" htmlFor="sentido-gestion">Sentido de la gestión</label>
              {puedeRegistrar ? (
                <select id="sentido-gestion" defaultValue={sentidoGestion ?? ""} disabled={pendiente} className="campo mt-1"
                  onChange={e => ejecutar(() => actualizarActuacion(casoId, actuacionId, { sentidoGestion: e.target.value || null }), "Sentido de la gestión guardado")}>
                  <option value="">Sin definir</option>
                  {[...new Set([...sentidosGestion, ...(sentidoGestion ? [sentidoGestion] : [])])].map(s => <option key={s}>{s}</option>)}
                </select>
              ) : <p className="mt-1">{sentidoGestion ?? <span className="text-xs text-amber-700">Sin definir</span>}</p>}
            </div>
            <div>
              <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Fallo que se cumple</p>
              {fallodeDesacato
                ? <p className="mt-1 flex flex-wrap items-center gap-2">{INSTANCIAS[fallodeDesacato.instancia]}{sentidoDe(fallodeDesacato) && ` · ${sentidoDe(fallodeDesacato)}`}<Resultado favorable={fallodeDesacato.favorable} /></p>
                : <p className="mt-1 text-xs text-slate-500">No hay un fallo registrado en el caso</p>}
            </div>
          </div>
        )}

        {abierto === "fallo" && (
          <form action={registrar} className="grid gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-2">
            <div>
              <label className="etiqueta">Instancia</label>
              <select value={instancia} onChange={e => setInstancia(e.target.value)} className="campo">
                {instancias.map(k => <option key={k} value={k}>{INSTANCIAS[k] ?? k}</option>)}
              </select>
            </div>
            <div>
              <label className="etiqueta">{etapa === "IMPUGNACION" && instancia === "PRIMERA" ? "Resultado" : "Sentido"}</label>
              <select key={instancia} name="sentido" required className="campo">
                {(sentidos[instancia] ?? []).map(s => <option key={s} value={s}>{SENTIDOS[s] ?? s}</option>)}
              </select>
            </div>
            <div><label className="etiqueta">Fecha del fallo</label><input type="date" name="fechaDecision" className="campo" /></div>
            <div><label className="etiqueta">Notificación</label><input type="datetime-local" name="fechaNotificacion" className="campo" /></div>
            <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" name="porCorreo" /> Notificado por correo electrónico</label>
            <div className="sm:col-span-2 flex justify-end"><button disabled={pendiente} className="boton-primario">Registrar</button></div>
          </form>
        )}

        {abierto === "continuar" && (
          <form action={continuar} className="grid gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="etiqueta">Pasa a</label>
              <div className="flex flex-wrap gap-1.5">
                {disponibles.map(e => (
                  <button key={e} type="button" className="opcion" aria-pressed={siguiente === e} onClick={() => setSiguiente(e)}>{ETAPAS[e]}</button>
                ))}
              </div>
            </div>
            {siguiente === "IMPUGNACION" && (
              <div>
                <label className="etiqueta">Quién impugna</label>
                <select name="origenImpugnacion" defaultValue={ultimo?.favorable ? "ACCIONANTE" : "ACCIONADO"} className="campo">
                  <option value="ACCIONADO">La entidad</option>
                  <option value="ACCIONANTE">El accionante (se responde: descorre)</option>
                </select>
              </div>
            )}
            <div>
              <label className="etiqueta">Vence</label>
              <input type="datetime-local" name="fechaVencimiento" className="campo" />
            </div>
            <div>
              <label className="etiqueta">Asignada el</label>
              <input type="datetime-local" name="fechaAsignacion" className="campo" title="Vacío: ahora" />
            </div>
            <div>
              <label className="etiqueta">Criticidad</label>
              <select name="criticidad" defaultValue="" className="campo">
                <option value="">La calcula la app</option>
                {Object.entries(CRITICIDADES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="etiqueta">Nota para la bitácora</label>
              <input name="nota" maxLength={4000} className="campo" />
            </div>
            <div className="sm:col-span-2 flex justify-end gap-2">
              <button type="button" className="boton-secundario" onClick={() => setAbierto("")}>Cancelar</button>
              <button disabled={pendiente || !siguiente} className="boton-primario">Pasar y repartir</button>
            </div>
          </form>
        )}

        {decisiones.length === 0 && etapa !== "IMPUGNACION" && etapa !== "DESACATO" && <p className="text-slate-500">Sin fallos registrados.</p>}
        {decisiones.map(d => (
          <div key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-slate-200 px-3 py-2">
            <span className="font-semibold">{INSTANCIAS[d.instancia] ?? d.instancia}</span>
            {sentidoDe(d) && <span>{sentidoDe(d)}</span>}
            <Resultado favorable={d.favorable} />
            {d.fechaDecision && <span className="text-xs text-slate-500">Fallo {d.fechaDecision.split("-").reverse().join("/")}</span>}
            {d.fechaNotificacion && <span className="text-xs text-slate-500">Notificado {fechaHora(d.fechaNotificacion)}{d.notificadaPorCorreo ? " por correo" : ""}</span>}
            {d.fechaVenceImpugnacion && <span className="text-xs text-slate-500">Impugnar hasta {fechaHora(d.fechaVenceImpugnacion)}</span>}
            {d.requiereCumplimiento && (
              d.actuacionCumplimientoId
                ? <Link href={`/casos/${casoId}?tab=actuacion&actuacion=${d.actuacionCumplimientoId}`} className="text-xs enlace">Ver el cumplimiento</Link>
                : (
                  <span className="flex items-center gap-2 text-xs text-amber-700">
                    Memorial de cumplimiento pendiente de asignación
                    {coordina && <button disabled={pendiente} className="enlace" onClick={() => abrir(d.id)}>Abrir ahora</button>}
                  </span>
                )
            )}
            {d.sancionAtribuible && <span className="rounded-full bg-red-50 px-2 py-px text-xs text-red-700">Sin remuneración</span>}
            {coordina && d.favorable === false && (
              <button disabled={pendiente} className="ml-auto text-xs enlace" onClick={() => sancion(d)}>
                {d.sancionAtribuible ? "Quitar sanción atribuible" : "Sanción atribuible a entrega tardía"}
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}
