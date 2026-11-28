import { NextResponse } from "next/server"
import crypto from "node:crypto"
import { createClient } from "@/lib/supabase/admin"
import { fetchAttendeeNamesByIds } from "@/lib/attendee-name"
import { listDoorTickets, performDoorCheckIn, undoDoorCheckIn } from "@/lib/door-check-in"

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

export async function POST(request: Request) {
  try {
    const body = await request.json()
    const { token, qrCode, action, email, ticketId } = body
    if (typeof token !== "string" || token.length < 40 || token.length > 200) {
      return json({ error: "Datos inválidos" }, 400)
    }

    const tokenHash = crypto.createHash("sha256").update(token).digest("hex")
    const supabase = createClient()
    const { data: link } = await supabase
      .from("ticket_checker_links")
      .select("id, organizer_id, event_id, expires_at, revoked_at")
      .eq("token_hash", tokenHash)
      .maybeSingle()
    if (!link || !link.event_id || link.revoked_at || new Date(link.expires_at).getTime() <= Date.now()) {
      return json({ error: "Link vencido o inválido" }, 401)
    }

    if (action === "door_sale") {
      const quantity = Math.floor(Number(body.quantity))
      const unitPrice = Math.round(Number(body.unitPrice) * 100) / 100
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) return json({ error: "La cantidad debe estar entre 1 y 1.000" }, 400)
      if (!Number.isFinite(unitPrice) || unitPrice < 0) return json({ error: "El precio no es válido" }, 400)
      const { error } = await supabase.from("door_sales").insert({ event_id: link.event_id, quantity, unit_price: unitPrice, buyer_name: typeof body.buyerName === "string" ? body.buyerName.trim().slice(0, 120) || null : null, buyer_note: typeof body.note === "string" ? body.note.trim().slice(0, 500) || null : null, created_by: link.organizer_id })
      if (error) throw error
      return json({ message: "Venta en puerta registrada." })
    }

    if (action === "list_all") {
      const result = await listDoorTickets(supabase, link.event_id)
      return json(result)
    }

    if (action === "undo_check_in") {
      if (typeof ticketId !== "string" || !/^[0-9a-f-]{36}$/i.test(ticketId)) {
        return json({ error: "Entrada inválida" }, 400)
      }
      const result = await undoDoorCheckIn(supabase, { ticketId, eventId: link.event_id })
      return json(result, result.httpStatus ?? 200)
    }

    if (action === "search_by_email") {
      if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        return json({ error: "Ingresá un email válido" }, 400)
      }
      const normalizedEmail = email.trim().toLowerCase()
      const literalEmailPattern = normalizedEmail.replace(/[\\%_]/g, "\\$&")
      const { data: tickets, error } = await supabase
        .from("tickets")
        .select("id, buyer_name, status, purchased_at, events!inner(organizer_id)")
        .eq("event_id", link.event_id)
        .ilike("buyer_email", literalEmailPattern)
        .eq("events.organizer_id", link.organizer_id)
        .order("purchased_at", { ascending: false })
        .limit(20)
      if (error) throw error
      const attendeeNames = await fetchAttendeeNamesByIds(supabase, (tickets ?? []).map((item) => item.id))
      return json({ tickets: (tickets ?? []).map(({ id, buyer_name, status, purchased_at }) => ({ id, buyer_name, attendee_name: attendeeNames[id] ?? null, status, purchased_at })) })
    }

    const isCheckIn = action === "check_in" || action === "manual_check_in" || !action
    if (!isCheckIn) return json({ error: "Acción inválida" }, 400)

    const hasTicketId = typeof ticketId === "string" && /^[0-9a-f-]{36}$/i.test(ticketId)
    const hasQr = typeof qrCode === "string" && Boolean(qrCode.trim()) && qrCode.length <= 500
    if (hasTicketId && hasQr) return json({ error: "Datos inválidos" }, 400)
    if (!hasTicketId && !hasQr) return json({ error: action === "manual_check_in" ? "Entrada inválida" : "Ingresá el código de la entrada" }, 400)

    const result = await performDoorCheckIn(supabase, {
      qrCode: hasTicketId ? undefined : qrCode,
      ticketId: hasTicketId ? ticketId : undefined,
      eventId: link.event_id,
      verifiedBy: null,
    })
    return json(result, result.httpStatus ?? 200)
  } catch {
    return json({ error: "No se pudo verificar la entrada" }, 500)
  }
}
