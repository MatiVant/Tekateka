import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/admin"
import {
  computeMercadoPagoPreferenceTotal,
  createCheckoutPreference,
  getProducerAccessToken,
  getPublicSiteUrl,
} from "@/lib/mercadopago"
import { checkRateLimit, getClientIdentifier, RATE_LIMITS, rateLimitMessage } from "@/lib/rate-limit"

export async function POST(request: Request) {
  const identifier = getClientIdentifier(request)
  const rateLimit = await checkRateLimit(identifier, "/api/mercadopago/checkout", RATE_LIMITS.checkout)

  if (!rateLimit.success) {
    return NextResponse.json({ error: rateLimitMessage(rateLimit.resetAt, 60) }, { status: 429 })
  }

  const { ticketId, ticketIds } = await request.json().catch(() => ({}))
  const ids = Array.isArray(ticketIds) && ticketIds.length ? ticketIds : ticketId ? [ticketId] : []
  if (!ids.length || ids.length > 10) return NextResponse.json({ error: "Tickets inválidos" }, { status: 400 })

  const supabase = createClient()
  const { data: tickets } = await supabase
    .from("tickets")
    .select("id, buyer_name, buyer_email, final_price, charged_amount, net_amount, platform_fee_amount, payment_fee_amount, payment_resume_expires_at, event_id, events!inner(title, organizer_id)")
    .in("id", ids)

  if (!tickets?.length || tickets.length !== ids.length) return NextResponse.json({ error: "Tickets no encontrados" }, { status: 404 })
  if (tickets.some((item) => Number(item.final_price) < 0)) return NextResponse.json({ error: "Importe inválido" }, { status: 400 })

  const firstTicket = tickets[0]
  const event = Array.isArray(firstTicket.events) ? firstTicket.events[0] : firstTicket.events
  if (tickets.some((item) => item.event_id !== firstTicket.event_id)) {
    return NextResponse.json({ error: "Los tickets deben pertenecer al mismo evento" }, { status: 400 })
  }

  // Activación controlada: Checkout Pro solo para eventos del superadmin (Mati) hasta habilitar al resto.
  const { data: organizer } = await supabase.from("profiles").select("role").eq("id", event.organizer_id).maybeSingle()
  if (organizer?.role !== "superadmin") {
    return NextResponse.json({ error: "Mercado Pago está temporalmente disponible solo para superadmin" }, { status: 403 })
  }

  const accessToken = await getProducerAccessToken(event.organizer_id)
  if (!accessToken) {
    return NextResponse.json({ error: "El productor no conectó Mercado Pago o debe reconectar su cuenta" }, { status: 409 })
  }

  const { baseTotal, feeTotal, preferenceTotal } = computeMercadoPagoPreferenceTotal(tickets)
  if (preferenceTotal <= 0) return NextResponse.json({ error: "Importe inválido" }, { status: 400 })

  const siteUrl = getPublicSiteUrl(request)
  const expiresAt = tickets
    .map((ticket) => ticket.payment_resume_expires_at)
    .filter(Boolean)
    .sort()
    .at(0) as string | undefined

  const preference = await createCheckoutPreference({
    accessToken,
    title: event.title,
    unitPrice: preferenceTotal,
    payerName: firstTicket.buyer_name,
    payerEmail: firstTicket.buyer_email,
    externalReference: ids.join(","),
    notificationUrl: `${siteUrl}/api/mercadopago/webhook`,
    backUrls: {
      success: `${siteUrl}/events/${firstTicket.event_id}?payment=success`,
      pending: `${siteUrl}/events/${firstTicket.event_id}?payment=pending`,
      failure: `${siteUrl}/events/${firstTicket.event_id}?payment=failure`,
    },
    expiresAt: expiresAt ?? null,
  })

  if (!preference?.init_point) {
    return NextResponse.json({ error: "No se pudo crear el checkout de Mercado Pago" }, { status: 502 })
  }

  // Actualizar por entrada para no pisar importes individuales con el total del grupo.
  await Promise.all(
    tickets.map(async (ticket) => {
      const amounts = computeMercadoPagoPreferenceTotal([ticket])
      return supabase
        .from("tickets")
        .update({
          payment_provider: "mercadopago",
          mercado_pago_reference: String(preference.id),
          payment_id: null,
          payment_status: "pending",
          payment_method: "mercado_pago",
          charged_amount: amounts.preferenceTotal,
          payment_fee_amount: amounts.feeTotal,
        })
        .eq("id", ticket.id)
    }),
  )

  return NextResponse.json({
    initPoint: preference.init_point,
    preferenceId: preference.id,
    amount: preferenceTotal,
    fee: feeTotal,
    base: baseTotal,
  })
}
