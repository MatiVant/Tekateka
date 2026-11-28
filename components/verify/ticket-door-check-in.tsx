"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { alreadyUsedMessage } from "@/lib/door-check-in-format"
import { CheckCircle, XCircle, AlertTriangle, Loader2 } from "lucide-react"

type Props = {
  qrCode: string
  initialStatus: string
  verifiedAt: string | null
  attendeeName: string | null
  buyerName: string
  tierName: string | null
}

export function TicketDoorCheckIn({ qrCode, initialStatus, verifiedAt, attendeeName, buyerName, tierName }: Props) {
  const [status, setStatus] = useState(initialStatus)
  const [usedAt, setUsedAt] = useState(verifiedAt)
  const [message, setMessage] = useState<string | null>(null)
  const [type, setType] = useState<"success" | "error" | "warning" | null>(null)
  const [loading, setLoading] = useState(false)

  const name = attendeeName || buyerName

  async function checkIn() {
    if (loading) return
    setLoading(true)
    setMessage(null)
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

  const canEnter = status === "confirmed"

  return (
    <section className="mb-6 rounded-2xl border bg-card p-4 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Control de acceso</p>
      <p className="mt-1 text-lg font-semibold leading-tight">{name}</p>
      {tierName && <p className="text-sm text-muted-foreground">{tierName}</p>}

      {type === "success" || status === "used" ? (
        <div className="mt-4 rounded-2xl bg-green-600 p-5 text-center text-white">
          <CheckCircle className="mx-auto h-10 w-10" />
          <p className="mt-2 text-2xl font-black">INGRESO OK</p>
          <p className="mt-1 text-sm opacity-90">{message || alreadyUsedMessage(usedAt)}</p>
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

      {canEnter && type !== "success" && (
        <Button type="button" size="lg" className="mt-4 h-14 w-full text-base" onClick={() => void checkIn()} disabled={loading}>
          {loading ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : <CheckCircle className="mr-2 h-5 w-5" />}
          Dar ingreso
        </Button>
      )}

      {!canEnter && !type && status === "cancelled" && (
        <p className="mt-3 text-sm text-destructive">Esta entrada fue cancelada.</p>
      )}
      {!canEnter && !type && status !== "used" && status !== "cancelled" && (
        <p className="mt-3 text-sm text-amber-700 dark:text-amber-400">La entrada está pendiente de confirmación. No sirve para ingresar hasta que el organizador la apruebe.</p>
      )}
      {type === "error" && canEnter && <p className="mt-3 text-sm text-destructive">{message}</p>}
    </section>
  )
}
