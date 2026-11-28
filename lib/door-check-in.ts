import type { SupabaseClient } from "@supabase/supabase-js"
import { fetchAttendeeNamesByIds, fetchAttendeeNamesForEvent } from "@/lib/attendee-name"
import { alreadyUsedMessage, normalizeQrCode } from "@/lib/door-check-in-format"

export { alreadyUsedMessage, normalizeQrCode } from "@/lib/door-check-in-format"

export type DoorTicketView = {
  id: string
  buyer_name: string
  attendee_name: string | null
  buyer_email: string
  qr_code: string
  status: string
  purchased_at: string
  verified_at: string | null
  tier_name: string | null
  events: { id?: string; title: string; event_date: string; venue: string }
}

export type DoorCheckResult = {
  type: "success" | "error" | "warning"
  message: string
  ticket?: DoorTicketView
  httpStatus?: number
}

export type DoorListTicket = {
  id: string
  buyer_name: string | null
  attendee_name: string | null
  buyer_email: string | null
  status: string
  purchased_at: string | null
  verified_at: string | null
  tier_name: string | null
}

export type DoorSale = {
  id: string
  quantity: number
  unit_price: number
  buyer_name: string | null
  buyer_note: string | null
  created_at: string
}

const TICKET_SELECT =
  "id, event_id, buyer_name, buyer_email, qr_code, status, purchased_at, verified_at, ticket_tiers(name), events(id, title, event_date, venue, organizer_id)"

function first<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null
  return Array.isArray(value) ? value[0] ?? null : value
}

function toView(
  ticket: {
    id: string
    buyer_name: string
    buyer_email: string
    qr_code: string
    status: string
    purchased_at: string
    verified_at?: string | null
    ticket_tiers?: { name: string | null } | { name: string | null }[] | null
    events?: { id?: string; title: string; event_date: string; venue: string } | { id?: string; title: string; event_date: string; venue: string }[] | null
  },
  attendeeName: string | null,
  status = ticket.status,
): DoorTicketView | null {
  const event = first(ticket.events)
  if (!event) return null
  return {
    id: ticket.id,
    buyer_name: ticket.buyer_name,
    attendee_name: attendeeName,
    buyer_email: ticket.buyer_email,
    qr_code: ticket.qr_code,
    status,
    purchased_at: ticket.purchased_at,
    verified_at: ticket.verified_at ?? null,
    tier_name: first(ticket.ticket_tiers)?.name ?? null,
    events: { id: event.id, title: event.title, event_date: event.event_date, venue: event.venue },
  }
}

function blockedResult(view: DoorTicketView): DoorCheckResult | null {
  if (view.status === "used") {
    return { type: "warning", message: alreadyUsedMessage(view.verified_at), ticket: view }
  }
  if (view.status === "cancelled") {
    return { type: "error", message: "Esta entrada fue cancelada.", ticket: view }
  }
  if (view.status !== "confirmed") {
    return {
      type: "warning",
      message: "La entrada está pendiente de confirmación. No sirve para ingresar hasta que el organizador la apruebe.",
      ticket: view,
    }
  }
  return null
}

async function loadTicket(
  supabase: SupabaseClient,
  { qrCode, ticketId, eventId }: { qrCode?: string; ticketId?: string; eventId?: string | null },
) {
  let query = supabase.from("tickets").select(TICKET_SELECT)
  if (ticketId) query = query.eq("id", ticketId)
  else if (qrCode) query = query.eq("qr_code", normalizeQrCode(qrCode))
  else return null
  if (eventId) query = query.eq("event_id", eventId)
  const { data, error } = await query.maybeSingle()
  if (error) throw error
  if (!data) return null
  const attendeeNames = await fetchAttendeeNamesByIds(supabase, [data.id])
  return toView(data, attendeeNames[data.id] ?? null)
}

export async function performDoorCheckIn(
  supabase: SupabaseClient,
  params: { qrCode?: string; ticketId?: string; eventId?: string | null; verifiedBy: string | null },
): Promise<DoorCheckResult> {
  const ticket = await loadTicket(supabase, { qrCode: params.qrCode, ticketId: params.ticketId, eventId: params.eventId })
  if (!ticket) {
    if (params.eventId && (params.qrCode || params.ticketId)) {
      const other = await loadTicket(supabase, { qrCode: params.qrCode, ticketId: params.ticketId })
      if (other) {
        return {
          type: "error",
          message: `Esta entrada es de otro evento: ${other.events.title}.`,
          ticket: other,
        }
      }
    }
    return {
      type: "error",
      message: params.ticketId ? "No encontramos esa entrada para este evento." : "Código QR no válido para este evento.",
      httpStatus: 404,
    }
  }

  const blocked = blockedResult(ticket)
  if (blocked) return blocked

  const now = new Date().toISOString()
  const { data: updatedTicket, error } = await supabase
    .from("tickets")
    .update({ status: "used", verified_at: now, verified_by: params.verifiedBy })
    .eq("id", ticket.id)
    .eq("status", "confirmed")
    .select("id")
    .maybeSingle()
  if (error) throw error
  if (!updatedTicket) {
    const { data: latest } = await supabase.from("tickets").select("status, verified_at").eq("id", ticket.id).maybeSingle()
    if (latest?.status === "used") {
      return {
        type: "warning",
        message: alreadyUsedMessage(latest.verified_at),
        ticket: { ...ticket, status: "used", verified_at: latest.verified_at ?? ticket.verified_at },
      }
    }
    return { type: "error", message: "El estado de la entrada cambió. Volvé a verificarla.", httpStatus: 409 }
  }

  return {
    type: "success",
    message: "Ingreso registrado.",
    ticket: { ...ticket, status: "used", verified_at: now },
  }
}

export async function undoDoorCheckIn(
  supabase: SupabaseClient,
  params: { ticketId: string; eventId?: string | null },
): Promise<DoorCheckResult> {
  let query = supabase
    .from("tickets")
    .update({ status: "confirmed", verified_at: null, verified_by: null })
    .eq("id", params.ticketId)
    .eq("status", "used")
  if (params.eventId) query = query.eq("event_id", params.eventId)
  const { data, error } = await query.select("id, buyer_name, buyer_email, qr_code, status, purchased_at, events(id, title, event_date, venue)").maybeSingle()
  if (error) throw error
  if (!data) {
    return { type: "error", message: "No se pudo deshacer el ingreso. La entrada ya no figura como usada.", httpStatus: 409 }
  }
  const attendeeNames = await fetchAttendeeNamesByIds(supabase, [data.id])
  const ticket = toView({ ...data, verified_at: null, ticket_tiers: null }, attendeeNames[data.id] ?? null, "confirmed")
  return { type: "success", message: "Se deshizo el ingreso. La entrada volvió a quedar confirmada.", ticket: ticket ?? undefined }
}

export async function listDoorTickets(supabase: SupabaseClient, eventId: string): Promise<{ tickets: DoorListTicket[]; doorSales: DoorSale[] }> {
  const [{ data: tickets, error: ticketsError }, { data: doorSales, error: doorSalesError }] = await Promise.all([
    supabase
      .from("tickets")
      .select("id, buyer_name, buyer_email, status, purchased_at, verified_at, ticket_tiers(name)")
      .eq("event_id", eventId)
      .in("status", ["confirmed", "used"])
      .order("status", { ascending: true })
      .order("buyer_name", { ascending: true })
      .order("purchased_at", { ascending: false })
      .limit(1000),
    supabase
      .from("door_sales")
      .select("id, quantity, unit_price, buyer_name, buyer_note, created_at")
      .eq("event_id", eventId)
      .order("created_at", { ascending: false })
      .limit(1000),
  ])
  if (ticketsError) throw ticketsError
  if (doorSalesError) throw doorSalesError
  const attendeeNames = await fetchAttendeeNamesForEvent(supabase, eventId)
  return {
    tickets: (tickets ?? []).map((item: { id: string; buyer_name: string | null; buyer_email: string | null; status: string; purchased_at: string | null; verified_at: string | null; ticket_tiers?: { name: string | null } | { name: string | null }[] | null }) => ({
      id: item.id,
      buyer_name: item.buyer_name,
      attendee_name: attendeeNames[item.id] ?? null,
      buyer_email: item.buyer_email,
      status: item.status,
      purchased_at: item.purchased_at,
      verified_at: item.verified_at,
      tier_name: first(item.ticket_tiers)?.name ?? null,
    })),
    doorSales: doorSales ?? [],
  }
}
