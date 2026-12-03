"use client"

import { useTransition } from "react"
import { useRouter } from "next/navigation"
import { toast } from "react-toastify"
import { volverAPorRegistrar } from "../acciones"

// Una asignación nueva del mismo radicado (fallo, impugnación, desacato) que llegó en el hilo de una
// actuación ya tomada y quedó como seguimiento: vuelve a la bandeja para registrarla como otra etapa del caso
export default function BotonNuevaActuacion({ correoId }: { correoId: number }) {
  const router = useRouter()
  const [pendiente, iniciar] = useTransition()
  const volver = () => {
    if (!confirm("¿Registrar este correo como una actuación nueva del caso? Deja de contar como seguimiento.")) return
    iniciar(async () => {
      const r = await volverAPorRegistrar(correoId)
      if (!r.ok) return void toast.error(r.errores.join(". "))
      toast.success("Listo: regístrelo como la nueva etapa")
      router.refresh()
    })
  }
  return <button disabled={pendiente} onClick={volver} className="boton-secundario py-1.5">Registrar como nueva actuación del caso</button>
}
