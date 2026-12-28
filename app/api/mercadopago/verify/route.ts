import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/admin"
import {
  applyMercadoPagoPayment,
  fetchMercadoPagoPayment,
  getProducerAccessToken,
  searchMercadoPagoPaymentByExternalReference,
} from "@/lib/mercadopago"
import { requireAuth } from "@/lib/auth"

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}))
  const paymentIdFromClient = typeof body.paymentId === "string" && body.paymentId.trim() ? body.paymentId.trim() : null
  const rawIds: unknown[] = Array.isArray(body.ticketIds) ? body.ticketIds : body.ticketId ? [body.ticketId] : []
  const ids: string[] = [
    ...new Set(rawIds.filter((id: unknown): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id))),
  ]

  let authUserId: string | null = null
  let authRole: string | null = null

  // Sin paymentId de MP, solo organizadores/superadmin (panel).
  // Con paymentId, se consulta la API de MP y solo se aplican tickets del external_reference real.
  if (!paymentIdFromClient) {
    const { authorized, user, profile } = await requireAuth(["organizer", "superadmin"])
    if (!authorized || !user) return NextResponse.json({ error: "No autorizado" }, { status: 401 })
    if (!ids.length) return NextResponse.json({ error: "Entrada inválida" }, { status: 400 })
    authUserId = user.id
    authRole = profile?.role ?? null
  }

  let seedIds = ids
  if (!seedIds.length && typeof body.externalReference === "string") {
    seedIds = body.externalReference
      .split(",")
      .map((value: string) => value.trim())
      .filter((id: string) => /^[0-9a-f-]{36}$/i.test(id))
  }

  if (!seedIds.length) {
    return NextResponse.json({ error: "Entrada inválida" }, { status: 400 })
  }

  const supabase = createClient()
  const { data: tickets } = await supabase
    .from("tickets")
    .select("id, event_id, payment_id, mercado_pago_reference, events!inner(organizer_id)")
    .in("id", seedIds)

  if (!tickets?.length) {
    return NextResponse.json({ error: "Entrada no encontrada" }, { status: 404 })
  }

  const firstTicket = tickets[0]
  const event = Array.isArray(firstTicket.events) ? firstTicket.events[0] : firstTicket.events
  if (tickets.some((ticket) => ticket.event_id !== firstTicket.event_id)) {
    return NextResponse.json({ error: "Las entradas deben ser de la misma compra" }, { status: 400 })
  }

  if (!paymentIdFromClient && authRole !== "superadmin" && event.organizer_id !== authUserId) {
    return NextResponse.json({ error: "No autorizado" }, { status: 403 })
  }

  const accessToken = await getProducerAccessToken(event.organizer_id)
  if (!accessToken) return NextResponse.json({ error: "Mercado Pago no está conectado" }, { status: 409 })

  let payment =
    (paymentIdFromClient ? await fetchMercadoPagoPayment(accessToken, paymentIdFromClient) : null) ||
    (firstTicket.payment_id ? await fetchMercadoPagoPayment(accessToken, firstTicket.payment_id) : null)

  if (!payment) {
    payment =
      (await searchMercadoPagoPaymentByExternalReference(accessToken, seedIds.join(","))) ||
      (await searchMercadoPagoPaymentByExternalReference(accessToken, firstTicket.id))
  }

  if (!payment) {
    return NextResponse.json({
      status: "not_found",
      message: "Mercado Pago todavía no informó un pago para esta entrada.",
    })
  }

  const ticketIdsFromPayment = String(payment.external_reference || "")
    .split(",")
    .map((value) => value.trim())
    .filter((id) => /^[0-9a-f-]{36}$/i.test(id))

  if (!ticketIdsFromPayment.length) {
    return NextResponse.json({
      status: "not_found",
      message: "El pago de Mercado Pago no referencia entradas de Tekateka.",
    })
  }

  if (ids.length && ids.some((id) => !ticketIdsFromPayment.includes(id))) {
    return NextResponse.json({ error: "El pago no corresponde a estas entradas" }, { status: 409 })
  }

  const result = await applyMercadoPagoPayment({
    ticketIds: ticketIdsFromPayment,
    paymentId: String(payment.id),
    mpStatus: payment.status,
    producerId: event.organizer_id,
    payment,
  })

  if (!result.ok) {
    return NextResponse.json({ error: "No se pudo actualizar la entrada" }, { status: 500 })
  }

  return NextResponse.json({
    status: result.paymentStatus,
    paymentId: String(payment.id),
    mpStatus: result.mpStatus,
    emailSent: result.emailSent,
    alreadyProcessed: result.alreadyProcessed,
  })
}
