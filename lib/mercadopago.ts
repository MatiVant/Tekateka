import { createHmac, timingSafeEqual } from "crypto"
import { createClient } from "@/lib/supabase/admin"
import { sendConfirmedTicketEmail } from "@/lib/send-confirmed-ticket-email"
import { redactForLog } from "@/lib/mask-personal-data"

/** Recargo que Tekateka suma al comprador para cubrir costos de MP (no es marketplace_fee). */
export const MERCADOPAGO_BUYER_FEE_RATE = 0.1

export type MercadoPagoPaymentStatus = "approved" | "pending" | "rejected" | "refunded"

type TicketAmountFields = {
  final_price?: number | string | null
  charged_amount?: number | string | null
  net_amount?: number | string | null
  platform_fee_amount?: number | string | null
  payment_fee_amount?: number | string | null
}

export function getPublicSiteUrl(request?: Request) {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/$/, "")
  if (configured) return configured
  if (request) return new URL(request.url).origin
  return "https://tekateka.com.ar"
}

export function roundMoney(value: number) {
  return Math.round(value * 100) / 100
}

/** Total estable para Checkout Pro: base (neto + comisión plataforma) + recargo MP, sin duplicar el 10%. */
export function computeMercadoPagoPreferenceTotal(tickets: TicketAmountFields[]) {
  let baseTotal = 0
  let feeTotal = 0

  for (const ticket of tickets) {
    const net = Number(ticket.net_amount)
    const platformFee = Number(ticket.platform_fee_amount ?? 0)
    const storedFee = Number(ticket.payment_fee_amount ?? 0)
    const charged = Math.max(0, Number(ticket.charged_amount ?? ticket.final_price ?? 0))

    let base: number
    if (Number.isFinite(net) && net >= 0) {
      base = roundMoney(net + (Number.isFinite(platformFee) ? Math.max(0, platformFee) : 0))
    } else if (storedFee > 0 && charged > storedFee) {
      // charged_amount ya incluye el recargo MP de un checkout previo
      base = roundMoney(charged - storedFee)
    } else {
      base = roundMoney(charged)
    }

    const fee = storedFee > 0 ? roundMoney(storedFee) : roundMoney(base * MERCADOPAGO_BUYER_FEE_RATE)
    baseTotal += base
    feeTotal += fee
  }

  return {
    baseTotal: roundMoney(baseTotal),
    feeTotal: roundMoney(feeTotal),
    preferenceTotal: roundMoney(baseTotal + feeTotal),
  }
}

export function mapMercadoPagoStatus(mpStatus: string): {
  paymentStatus: MercadoPagoPaymentStatus
  confirmTicket: boolean
} {
  switch (mpStatus) {
    case "approved":
      return { paymentStatus: "approved", confirmTicket: true }
    case "refunded":
    case "charged_back":
      return { paymentStatus: "refunded", confirmTicket: false }
    case "rejected":
    case "cancelled":
      return { paymentStatus: "rejected", confirmTicket: false }
    case "pending":
    case "in_process":
    case "in_mediation":
    default:
      return { paymentStatus: "pending", confirmTicket: false }
  }
}

/**
 * Valida x-signature de webhooks de Mercado Pago.
 * El data.id debe preferirse desde el query param `data.id` (docs oficiales).
 */
export function validateMercadoPagoWebhookSignature(input: {
  xSignature: string | null
  xRequestId: string | null
  dataId: string | null
  secret: string
  maxAgeMs?: number
}) {
  const secret = input.secret.trim()
  if (!secret) return false

  const signature = input.xSignature?.trim() ?? ""
  if (!signature) return false

  const parts = Object.fromEntries(
    signature
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const idx = part.indexOf("=")
        if (idx <= 0) return ["", ""] as const
        return [part.slice(0, idx).trim().toLowerCase(), part.slice(idx + 1).trim()] as const
      })
      .filter(([key, value]) => key && value),
  )

  const ts = parts.ts
  const v1 = parts.v1
  if (!ts || !v1) return false

  const manifestParts: string[] = []
  const dataId = (input.dataId ?? "").trim()
  if (dataId) manifestParts.push(`id:${dataId.toLowerCase()}`)
  const requestId = (input.xRequestId ?? "").trim()
  if (requestId) manifestParts.push(`request-id:${requestId}`)
  manifestParts.push(`ts:${ts}`)
  const manifest = `${manifestParts.join(";")};`

  const expected = createHmac("sha256", secret).update(manifest).digest("hex")
  const expectedBuf = Buffer.from(expected, "utf8")
  const receivedBuf = Buffer.from(v1, "utf8")
  if (expectedBuf.length !== receivedBuf.length || !timingSafeEqual(expectedBuf, receivedBuf)) return false

  const tsNumber = Number(ts)
  if (!Number.isFinite(tsNumber)) return false
  // MP documenta ejemplos en segundos; algunos clientes envían milisegundos.
  const eventMs = tsNumber > 1_000_000_000_000 ? tsNumber : tsNumber * 1000
  const maxAgeMs = input.maxAgeMs ?? 5 * 60 * 1000
  if (Math.abs(Date.now() - eventMs) > maxAgeMs) return false

  return true
}

export async function getProducerAccessToken(producerId: string) {
  const supabase = createClient()
  const { data: connection } = await supabase
    .from("mercadopago_connections")
    .select("access_token, refresh_token, expires_at")
    .eq("producer_id", producerId)
    .maybeSingle()

  if (!connection?.access_token) return null
  if (!connection.expires_at || new Date(connection.expires_at).getTime() > Date.now() + 60_000) {
    return connection.access_token as string
  }
  if (!connection.refresh_token) return null

  const clientId = process.env.MERCADOPAGO_CLIENT_ID
  const clientSecret = process.env.MERCADOPAGO_CLIENT_SECRET
  if (!clientId || !clientSecret) return null

  const response = await fetch("https://api.mercadopago.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
      refresh_token: connection.refresh_token,
    }),
  })
  if (!response.ok) {
    console.error("[mercadopago] No se pudo refrescar el access_token", { producerId, status: response.status })
    return null
  }

  const token = await response.json()
  await supabase
    .from("mercadopago_connections")
    .update({
      access_token: token.access_token,
      refresh_token: token.refresh_token ?? connection.refresh_token,
      expires_at: token.expires_in ? new Date(Date.now() + token.expires_in * 1000).toISOString() : null,
      updated_at: new Date().toISOString(),
    })
    .eq("producer_id", producerId)

  return token.access_token as string
}

export async function createCheckoutPreference(input: {
  accessToken: string
  title: string
  unitPrice: number
  payerName: string
  payerEmail: string
  externalReference: string
  notificationUrl: string
  backUrls: { success: string; pending: string; failure: string }
  expiresAt?: string | null
  marketplaceFee?: number | null
}) {
  const body: Record<string, unknown> = {
    items: [
      {
        title: input.title.slice(0, 256),
        quantity: 1,
        unit_price: roundMoney(input.unitPrice),
        currency_id: "ARS",
      },
    ],
    payer: {
      name: input.payerName,
      email: input.payerEmail,
    },
    external_reference: input.externalReference,
    notification_url: input.notificationUrl,
    back_urls: input.backUrls,
    auto_return: "approved",
    binary_mode: false,
  }

  if (input.expiresAt) {
    const expires = new Date(input.expiresAt)
    if (Number.isFinite(expires.getTime()) && expires.getTime() > Date.now() + 60_000) {
      body.expires = true
      body.expiration_date_to = expires.toISOString()
    }
  }

  if (typeof input.marketplaceFee === "number" && input.marketplaceFee > 0) {
    body.marketplace_fee = roundMoney(input.marketplaceFee)
  }

  const response = await fetch("https://api.mercadopago.com/checkout/preferences", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const detail = await response.text().catch(() => "")
    console.error("[mercadopago] Error creando preferencia", { status: response.status, detail: detail.slice(0, 500) })
    return null
  }

  return (await response.json()) as { id: string; init_point?: string; sandbox_init_point?: string }
}

type ApplyPaymentResult = {
  ok: boolean
  paymentStatus: MercadoPagoPaymentStatus
  mpStatus: string
  emailSent: boolean
  alreadyProcessed: boolean
}

/**
 * Confirma/actualiza entradas según un pago consultado a la API de MP.
 * Idempotente: no desconfirma un aprobado, no reenvía mail si ya salió.
 */
export async function applyMercadoPagoPayment(input: {
  ticketIds: string[]
  paymentId: string
  mpStatus: string
  producerId: string
  payment?: {
    transaction_amount?: number
    transaction_details?: { net_received_amount?: number }
    currency_id?: string
    payer?: { email?: string }
    date_approved?: string
    date_created?: string
    money_release_date?: string
  }
}): Promise<ApplyPaymentResult> {
  const supabase = createClient()
  const mapped = mapMercadoPagoStatus(input.mpStatus)
  const ticketIds = [...new Set(input.ticketIds.filter(Boolean))]
  if (!ticketIds.length) {
    return { ok: false, paymentStatus: mapped.paymentStatus, mpStatus: input.mpStatus, emailSent: false, alreadyProcessed: false }
  }

  const { data: matchingTickets, error: loadError } = await supabase
    .from("tickets")
    .select("id, event_id, status, payment_status, purchase_group_id, events!inner(organizer_id)")
    .in("id", ticketIds)

  if (loadError || !matchingTickets?.length || matchingTickets.length !== ticketIds.length) {
    console.error("[mercadopago] Tickets no encontrados para el pago", { paymentId: input.paymentId, ticketIds, error: redactForLog(loadError) })
    return { ok: false, paymentStatus: mapped.paymentStatus, mpStatus: input.mpStatus, emailSent: false, alreadyProcessed: false }
  }

  const eventIds = new Set(matchingTickets.map((ticket) => ticket.event_id))
  if (eventIds.size !== 1) {
    return { ok: false, paymentStatus: mapped.paymentStatus, mpStatus: input.mpStatus, emailSent: false, alreadyProcessed: false }
  }

  const organizerIds = new Set(
    matchingTickets.map((ticket) => {
      const event = Array.isArray(ticket.events) ? ticket.events[0] : ticket.events
      return event?.organizer_id
    }),
  )
  if (organizerIds.size !== 1 || !organizerIds.has(input.producerId)) {
    return { ok: false, paymentStatus: mapped.paymentStatus, mpStatus: input.mpStatus, emailSent: false, alreadyProcessed: false }
  }

  const alreadyApproved = matchingTickets.every(
    (ticket) => ticket.status === "confirmed" && ticket.payment_status === "approved",
  )
  const shouldSendConfirmedEmail =
    mapped.confirmTicket && matchingTickets.some((ticket) => ticket.status !== "confirmed" || ticket.payment_status !== "approved")

  const { error: processError } = await supabase.rpc("process_mercadopago_payment", {
    p_ticket_ids: ticketIds,
    p_payment_id: String(input.paymentId),
    p_payment_status: mapped.paymentStatus,
  })

  if (processError) {
    // Fallback si el RPC todavía no está desplegado en Supabase: update directo idempotente.
    console.error("[mercadopago] RPC process_mercadopago_payment falló, usando fallback", redactForLog(processError))
    const updatePayload: Record<string, unknown> = {
      payment_id: String(input.paymentId),
      payment_provider: "mercadopago",
      payment_status: mapped.paymentStatus,
      payment_method: "mercado_pago",
    }
    if (mapped.confirmTicket) {
      updatePayload.status = "confirmed"
      updatePayload.paid_at = new Date().toISOString()
    }

    let syncQuery = supabase.from("tickets").update(updatePayload).in("id", ticketIds).neq("status", "cancelled")
    // No degradar un aprobado por una notificación vieja de pending/rejected.
    if (!mapped.confirmTicket) {
      syncQuery = syncQuery.neq("payment_status", "approved")
    }

    const { error: syncError } = await syncQuery
    if (syncError) {
      console.error("[mercadopago] No se pudo sincronizar tickets", redactForLog(syncError))
      return { ok: false, paymentStatus: mapped.paymentStatus, mpStatus: input.mpStatus, emailSent: false, alreadyProcessed: false }
    }
  }

  const eventId = matchingTickets[0].event_id
  if (mapped.confirmTicket) {
    const { data: existingMovement } = await supabase
      .from("platform_movements")
      .select("id")
      .eq("event_id", eventId)
      .eq("movement_type", "payment_approved")
      .contains("metadata", { payment_id: String(input.paymentId) })
      .maybeSingle()

    if (!existingMovement && input.payment) {
      const grossAmount = Number(input.payment.transaction_amount ?? 0)
      const netAmount = Number(input.payment.transaction_details?.net_received_amount ?? grossAmount)
      const feeAmount = Math.max(0, grossAmount - netAmount)
      const { error: movementError } = await supabase.from("platform_movements").insert({
        event_id: eventId,
        organizer_id: input.producerId,
        ticket_id: matchingTickets[0].id,
        movement_type: "payment_approved",
        amount: grossAmount,
        metadata: {
          payment_id: String(input.paymentId),
          gross_amount: grossAmount,
          net_received_amount: netAmount,
          fee_amount: feeAmount,
          currency: input.payment.currency_id ?? null,
          payer_email: input.payment.payer?.email ?? null,
          payment_date: input.payment.date_approved ?? input.payment.date_created ?? null,
          money_release_date: input.payment.money_release_date ?? null,
        },
      })
      if (movementError && movementError.code !== "23505") {
        console.error("[mercadopago] No se pudo registrar movimiento", redactForLog(movementError))
      }
    }
  }

  let emailSent = false
  if (shouldSendConfirmedEmail) {
    const emailResult = await sendConfirmedTicketEmail(ticketIds)
    emailSent = Boolean(emailResult.sent)
  }

  return {
    ok: true,
    paymentStatus: mapped.paymentStatus,
    mpStatus: input.mpStatus,
    emailSent,
    alreadyProcessed: alreadyApproved,
  }
}

export async function fetchMercadoPagoPayment(accessToken: string, paymentId: string) {
  const response = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  })
  if (!response.ok) return null
  return (await response.json()) as {
    id: string | number
    status: string
    external_reference?: string | null
    transaction_amount?: number
    transaction_details?: { net_received_amount?: number }
    currency_id?: string
    payer?: { email?: string }
    date_approved?: string
    date_created?: string
    money_release_date?: string
  }
}

export async function searchMercadoPagoPaymentByExternalReference(accessToken: string, externalReference: string) {
  const response = await fetch(
    `https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(externalReference)}&sort=date_created&criteria=desc&limit=1`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    },
  )
  if (!response.ok) return null
  const payload = await response.json()
  return (payload.results?.[0] as Awaited<ReturnType<typeof fetchMercadoPagoPayment>>) ?? null
}
