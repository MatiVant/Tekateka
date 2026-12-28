"use client"

import { useEffect, useRef, useState } from "react"

/**
 * Al volver de Checkout Pro, consulta /api/mercadopago/verify con el payment_id
 * real de Mercado Pago (nunca confía solo en ?payment=success).
 */
export function MercadoPagoReturnVerifier({
  externalReference,
}: {
  externalReference?: string | null
}) {
  const started = useRef(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    if (started.current) return
    started.current = true

    const params = new URLSearchParams(window.location.search)
    const payment = params.get("payment")
    const paymentId = params.get("payment_id") || params.get("collection_id")
    const reference = params.get("external_reference") || externalReference || ""

    if (payment !== "success" && payment !== "pending") return
    if (!paymentId || !reference) {
      if (payment === "success") setMessage("Pago recibido. Estamos confirmando tu compra.")
      return
    }

    void fetch("/api/mercadopago/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paymentId, externalReference: reference }),
    })
      .then(async (response) => {
        const result = await response.json().catch(() => null)
        if (!response.ok) {
          setMessage("Recibimos tu pago y lo estamos confirmando. Revisá tu email en unos minutos.")
          return
        }
        if (result?.status === "approved") {
          setMessage("Pago confirmado. Te enviamos las entradas por email.")
          window.location.reload()
          return
        }
        if (result?.status === "pending") {
          setMessage("El pago quedó pendiente en Mercado Pago. Vas a poder seguir el estado en Mis entradas.")
          return
        }
        setMessage("Estamos confirmando tu pago con Mercado Pago.")
      })
      .catch(() => {
        setMessage("Recibimos tu pago y lo estamos confirmando. Revisá tu email en unos minutos.")
      })
  }, [externalReference])

  if (!message) return null
  return <p className="mt-4 rounded-md bg-emerald-500/10 p-3 text-sm text-emerald-800">{message}</p>
}
