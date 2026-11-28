"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { alreadyUsedMessage } from "@/lib/door-check-in-format"
import { CheckCircle, XCircle, AlertTriangle, Loader2, Undo2 } from "lucide-react"

type Props = {
  ticketId: string
  qrCode: string
  initialStatus: string
  verifiedAt: string | null
  attendeeName: string | null
  buyerName: string
  tierName: string | null
}

export function TicketDoorCheckIn({ ticketId, qrCode, initialStatus, verifiedAt, attendeeName, buyerName, tierName }: Props) {
  const [status, setStatus] = useState(initialStatus)
  const [usedAt, setUsedAt] = useState(verifiedAt)
  const [message, setMessage] = useState<string | null>(null)
  const [type, setType] = useState<"success" | "error" | "warning" | null>(null)
  const [loading, setLoading] = useState(false)
  const [confirmRevert, setConfirmRevert] = useState(false)

  const name = attendeeName || buyerName
  const isUsed = status === "used"
  const canEnter = status === "confirmed"

  async function checkIn() {
    if (loading) return
    setLoading(true)
    setMessage(null)
    setConfirmRevert(false)
    try {
      const response = await fetch("/api/verify-ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "check_in", qrCode }),
        cache: "no-store",
      })
      const payload = await response.json().catch(() => null)
      if (response.status === 401) {
        setType("error")
        setMessage("Tenés que iniciar sesión para dar el ingreso.")
        return
      }
      if (response.status === 403) {
        setType("error")
        setMessage(payload?.error || "No tenés permiso para registrar el ingreso de este evento.")
        return
      }
      if (!response.ok && !payload?.type) {
        setType("error")
        setMessage(payload?.error || "No se pudo registrar el ingreso.")
        return
      }
      setType(payload.type)
      setMessage(payload.message)
      if (payload.ticket?.status) setStatus(payload.ticket.status)
      if (payload.ticket?.verified_at) setUsedAt(payload.ticket.verified_at)
    } catch {
      setType("error")
      setMessage("No se pudo registrar el ingreso. Intentá de nuevo.")
    } finally {
      setLoading(false)
    }
  }

  async function revertCheckIn() {
    if (loading) return
    setLoading(true)
    setMessage(null)
    try {
      const response = await fetch("/api/verify-ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "undo_check_in", ticketId }),
        cache: "no-store",
      })
      const payload = await response.json().catch(() => null)
      if (response.status === 401) {
        setType("error")
        setMessage("Tenés que iniciar sesión para revertir el ingreso.")
        return
      }
      if (response.status === 403) {
        setType("error")
        setMessage(payload?.error || "No tenés permiso para revertir el ingreso de este evento.")
        return
      }
      if (!response.ok || payload?.type === "error") {
        setType("error")
        setMessage(payload?.error || payload?.message || "No se pudo revertir el ingreso.")
        return
      }
      setStatus("confirmed")
      setUsedAt(null)
      setConfirmRevert(false)
      setType("success")
      setMessage(payload?.message || "Se revirtió el ingreso. La entrada volvió a quedar confirmada.")
    } catch {
      setType("error")
      setMessage("No se pudo revertir el ingreso. Intentá de nuevo.")
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="mb-6 rounded-2xl border bg-card p-4 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Control de acceso</p>
      <p className="mt-1 text-lg font-semibold leading-tight">{name}</p>
      {tierName && <p className="text-sm text-muted-foreground">{tierName}</p>}

      {isUsed ? (
        <div className="mt-4 rounded-2xl bg-amber-500 p-5 text-center text-neutral-950">
          <AlertTriangle className="mx-auto h-10 w-10" />
          <p className="mt-2 text-2xl font-black">YA INGRESÓ</p>
          <p className="mt-1 text-sm">{message && type !== "error" ? message : alreadyUsedMessage(usedAt)}</p>
          {confirmRevert ? (
            <div className="mt-4 space-y-2">
              <p className="text-sm font-medium">¿Revertir el ingreso de {name}? La entrada va a volver a quedar habilitada.</p>
              <div className="flex gap-2">
                <Button type="button" variant="secondary" className="flex-1" onClick={() => setConfirmRevert(false)} disabled={loading}>Cancelar</Button>
                <Button type="button" className="flex-1 bg-neutral-950 text-white hover:bg-neutral-800" onClick={() => void revertCheckIn()} disabled={loading}>
                  {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Undo2 className="mr-2 h-4 w-4" />}
                  Sí, revertir
                </Button>
              </div>
            </div>
          ) : (
            <Button type="button" variant="secondary" className="mt-4 w-full" onClick={() => setConfirmRevert(true)} disabled={loading}>
              <Undo2 className="mr-2 h-4 w-4" />
              Revertir ingreso
            </Button>
          )}
        </div>
      ) : type === "success" && canEnter ? (
        <div className="mt-4 rounded-2xl bg-green-600 p-5 text-center text-white">
          <CheckCircle className="mx-auto h-10 w-10" />
          <p className="mt-2 text-2xl font-black">INGRESO REVERTIDO</p>
          <p className="mt-1 text-sm opacity-90">{message}</p>
        </div>
      ) : type === "warning" ? (
        <div className="mt-4 rounded-2xl bg-amber-500 p-5 text-center text-neutral-950">
          <AlertTriangle className="mx-auto h-10 w-10" />
          <p className="mt-2 text-2xl font-black">ATENCIÓN</p>
          <p className="mt-1 text-sm">{message}</p>
        </div>
      ) : type === "error" && !canEnter ? (
        <div className="mt-4 rounded-2xl bg-red-600 p-5 text-center text-white">
          <XCircle className="mx-auto h-10 w-10" />
          <p className="mt-2 text-2xl font-black">NO VÁLIDA</p>
          <p className="mt-1 text-sm opacity-90">{message}</p>
        </div>
      ) : null}

      {canEnter && (
        <Button type="button" size="lg" className="mt-4 h-14 w-full text-base" onClick={() => void checkIn()} disabled={loading}>
          {loading ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : <CheckCircle className="mr-2 h-5 w-5" />}
          Dar ingreso
        </Button>
      )}

      {!canEnter && !isUsed && status === "cancelled" && (
        <p className="mt-3 text-sm text-destructive">Esta entrada fue cancelada.</p>
      )}
      {!canEnter && !isUsed && status !== "cancelled" && (
        <p className="mt-3 text-sm text-amber-700 dark:text-amber-400">La entrada está pendiente de confirmación. No sirve para ingresar hasta que el organizador la apruebe.</p>
      )}
      {type === "error" && <p className="mt-3 text-sm text-destructive">{message}</p>}
    </section>
  )
}
