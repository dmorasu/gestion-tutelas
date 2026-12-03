"use client"

import { useState } from "react"

export type ItemFicha = { id: number, nombre: string, activo?: boolean, grupo?: string | null }
export type DatosFicha = { resumenHechos: string | null, derechosIds: number[], tipoRespuestaId: number | null, loQueSePide: string | null }

// =====================================
// FICHA TÉCNICA AL ENVIAR A REVISIÓN (reunión del 23-nov y ajustes del 2026-12-03)
// El auxiliar completa aquí lo que va en la ficha: los derechos involucrados y, frente a los hechos,
// el tipo de contestación (un solo campo: antes "petición al despacho" y "tipo de respuesta" eran lo
// mismo). La lista viene filtrada por la etapa desde Catálogos; la precisión es opcional
// =====================================
export default function FichaRevision({ inicial, derechos, tiposRespuesta, pendiente, enviar, cancelar }: {
  inicial: DatosFicha, derechos: ItemFicha[], tiposRespuesta: ItemFicha[], pendiente: boolean,
  enviar: (ficha: DatosFicha) => void, cancelar: () => void
}) {
  const [derechosIds, setDerechos] = useState(inicial.derechosIds)
  const alternar = (id: number) => setDerechos(m => (m.includes(id) ? m.filter(x => x !== id) : [...m, id]))

  return (
    <form
      action={d => enviar({
        resumenHechos: String(d.get("resumenHechos") ?? "").trim() || null,
        derechosIds,
        tipoRespuestaId: Number(d.get("tipoRespuestaId")) || null,
        loQueSePide: String(d.get("loQueSePide") ?? "").trim() || null
      })}
      className="space-y-3 rounded-lg border border-slate-200 p-3"
    >
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Ficha técnica</p>
      <div>
        <p className="etiqueta">Derechos involucrados</p>
        <div className="flex flex-wrap gap-1.5">
          {derechos.filter(d => d.activo !== false || derechosIds.includes(d.id)).map(d => (
            <button key={d.id} type="button" className="opcion" aria-pressed={derechosIds.includes(d.id)} onClick={() => alternar(d.id)}>{d.nombre}</button>
          ))}
        </div>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <label className="etiqueta" htmlFor="ficha-hechos">Resumen de los hechos</label>
          <textarea id="ficha-hechos" name="resumenHechos" required rows={6} maxLength={4000} defaultValue={inicial.resumenHechos ?? ""} className="campo" />
        </div>
        <div>
          <label className="etiqueta" htmlFor="ficha-tipo">Tipo de contestación</label>
          <select id="ficha-tipo" name="tipoRespuestaId" defaultValue={inicial.tipoRespuestaId ?? ""} className="campo">
            <option value="">Escoja el tipo…</option>
            {tiposRespuesta.filter(t => t.activo !== false || t.id === inicial.tipoRespuestaId).map(t => <option key={t.id} value={t.id}>{t.nombre}</option>)}
          </select>
          <textarea name="loQueSePide" rows={3} maxLength={4000} defaultValue={inicial.loQueSePide ?? ""} className="campo mt-2" placeholder="Precisión (opcional)" />
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={cancelar} className="boton-secundario">Cancelar</button>
        <button disabled={pendiente} className="boton-primario">Generar ficha y enviar a revisión</button>
      </div>
    </form>
  )
}
