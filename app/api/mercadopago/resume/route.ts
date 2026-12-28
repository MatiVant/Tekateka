import { NextResponse } from "next/server"
import { createHash } from "node:crypto"
import { createClient } from "@/lib/supabase/admin"
import {
  computeMercadoPagoPreferenceTotal,
  createCheckoutPreference,
  getProducerAccessToken,
  getPublicSiteUrl,
} from "@/lib/mercadopago"

export async function POST(request: Request) {
  const { token } = await request.json().catch(() => ({}))
  if (typeof token !== "string" || token.length < 40) {
    return NextResponse.json({ error: "Enlace inválido" }, { status: 400 })
  }

  const supabase = createClient()
  const hash = createHash("sha256").update(token).digest("hex")
  const { data: tickets } = await supabase
    .from("tickets")
    .select("id, buyer_name, buyer_email, final_price, charged_amount, net_amount, platform_fee_amount, payment_fee_amount, event_id, payment_status, payment_resume_expires_at, mercado_pago_reference, events!inner(title, organizer_id)")
    .eq("payment_resume_token_hash", hash)

  if (!tickets?.length) return NextResponse.json({ error: "Este enlace venció o no es válido" }, { status: 410 })
  if (tickets.some((ticket) => ticket.payment_resume_expires_at && new Date(ticket.payment_resume_expires_at) < new Date())) {
    return NextResponse.json({ error: "Este enlace venció o no es válido" }, { status: 410 })
  }
  if (tickets.every((ticket) => ticket.payment_status === "approved" || ticket.payment_status === "confirmed")) {
    return NextResponse.json({ error: "Esta entrada ya está confirmada" }, { status: 409 })
  }

  const firstTicket = tickets[0]
  const event = Array.isArray(firstTicket.events) ? firstTicket.events[0] : firstTicket.events
  if (tickets.some((ticket) => ticket.event_id !== firstTicket.event_id)) {
    return NextResponse.json({ error: "Entradas inconsistentes" }, { status: 409 })
  }

  const { data: organizer } = await supabase.from("profiles").select("role").eq("id", event.organizer_id).maybeSingle()
  if (organizer?.role !== "superadmin") {
    return NextResponse.json({ error: "Mercado Pago está temporalmente disponible solo para superadmin" }, { status: 403 })
  }

  const accessToken = await getProducerAccessToken(event.organizer_id)
  if (!accessToken) {
    return NextResponse.json({ error: "El organizador no tiene Mercado Pago conectado" }, { status: 409 })
  }

  const existingReference = tickets.map((ticket) => ticket.mercado_pago_reference).find(Boolean)
  if (existingReference) {
    const existingResponse = await fetch(
      `https://api.mercadopago.com/checkout/preferences/${encodeURIComponent(String(existingReference))}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    )
    if (existingResponse.ok) {
      const existingPreference = await existingResponse.json()
      if (existingPreference.init_point) {
        return NextResponse.json({ initPoint: existingPreference.init_point, reused: true })
      }
    }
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
    externalReference: tickets.map((ticket) => ticket.id).join(","),
    notificationUrl: `${siteUrl}/api/mercadopago/webhook`,
    backUrls: {
      success: `${siteUrl}/pay/${token}?payment=success`,
      pending: `${siteUrl}/pay/${token}?payment=pending`,
      failure: `${siteUrl}/pay/${token}?payment=failure`,
    },
    expiresAt: expiresAt ?? null,
  })

  if (!preference?.init_point) {
    return NextResponse.json({ error: "No se pudo crear el checkout" }, { status: 502 })
  }

  await Promise.all(
    tickets.map(async (ticket) => {
      const amounts = computeMercadoPagoPreferenceTotal([ticket])
      return supabase
        .from("tickets")
        .update({
          payment_provider: "mercadopago",
          mercado_pago_reference: String(preference.id),
          payment_status: "pending",
          payment_method: "mercado_pago",
          charged_amount: amounts.preferenceTotal,
          payment_fee_amount: amounts.feeTotal,
        })
        .eq("id", ticket.id)
    }),
  )

  return NextResponse.json({ initPoint: preference.init_point, amount: preferenceTotal, fee: feeTotal, base: baseTotal })
}
