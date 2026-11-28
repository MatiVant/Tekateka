import { NextResponse } from "next/server"
import { requireAuth } from "@/lib/auth"
import { hasSuperadminAccess } from "@/lib/superadmin-access"
import { createClient as createAdminClient } from "@/lib/supabase/admin"
import { listDoorTickets, normalizeQrCode, performDoorCheckIn, undoDoorCheckIn } from "@/lib/door-check-in"

export const dynamic = "force-dynamic"

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ACTIONS = ["check_in", "list_all", "undo_check_in"] as const
type Action = (typeof ACTIONS)[number]

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

async function canManageEvent(userId: string, email: string | null, role: string | null | undefined, eventId: string) {
  if (hasSuperadminAccess(email, role)) return true
  const supabase = createAdminClient()
  const { data } = await supabase.from("events").select("id").eq("id", eventId).eq("organizer_id", userId).maybeSingle()
  return Boolean(data)
}

async function eventIdForTicket(ticketId?: string | null, qrCode?: string | null) {
  const supabase = createAdminClient()
  let query = supabase.from("tickets").select("event_id")
  if (ticketId) query = query.eq("id", ticketId)
  else if (qrCode) query = query.eq("qr_code", qrCode)
  else return null
  const { data } = await query.maybeSingle()
  return data?.event_id ?? null
}

export async function POST(request: Request) {
  const { authorized, user, profile } = await requireAuth(["organizer", "superadmin"])
  if (!user) return json({ error: "No autenticado" }, 401)
  if (!authorized) return json({ error: "No tenés permiso para registrar ingresos" }, 403)

  const body = await request.json().catch(() => null)
  const action = (body?.action ?? "check_in") as Action
  if (!ACTIONS.includes(action)) return json({ error: "Acción inválida" }, 400)

  const eventId = typeof body?.eventId === "string" && UUID_PATTERN.test(body.eventId) ? body.eventId : null
  const ticketId = typeof body?.ticketId === "string" && UUID_PATTERN.test(body.ticketId) ? body.ticketId : null
  const qrCode = typeof body?.qrCode === "string" ? body.qrCode.trim() : ""

  if (action === "list_all") {
    if (!eventId) return json({ error: "Falta el evento" }, 400)
    if (!(await canManageEvent(user.id, user.email ?? null, profile?.role, eventId))) {
      return json({ error: "No tenés permiso para este evento" }, 403)
    }
    try {
      const result = await listDoorTickets(createAdminClient(), eventId)
      return json(result)
    } catch {
      return json({ error: "No se pudo cargar la lista de entradas" }, 500)
    }
  }

  try {
    const supabase = createAdminClient()

    if (action === "undo_check_in") {
      if (!ticketId) return json({ error: "Entrada inválida" }, 400)
      const ticketEventId = await eventIdForTicket(ticketId)
      if (!ticketEventId || (eventId && ticketEventId !== eventId)) {
        return json({ error: "No encontramos esa entrada para este evento" }, 404)
      }
      if (!(await canManageEvent(user.id, user.email ?? null, profile?.role, ticketEventId))) {
        return json({ error: "No tenés permiso para este evento" }, 403)
      }
      const result = await undoDoorCheckIn(supabase, { ticketId, eventId: ticketEventId })
      return json(result, result.httpStatus ?? 200)
    }

    if (ticketId && qrCode) return json({ error: "Datos inválidos" }, 400)
    if (!ticketId && (!qrCode || qrCode.length > 500)) return json({ error: "Ingresá el código de la entrada" }, 400)

    if (eventId) {
      if (!(await canManageEvent(user.id, user.email ?? null, profile?.role, eventId))) {
        return json({ error: "No tenés permiso para este evento" }, 403)
      }
    } else {
      // Página pública de la entrada: primero identificamos el evento y recién ahí chequeamos permiso, antes de dar ingreso.
      const ticketEventId = await eventIdForTicket(ticketId, ticketId ? null : normalizeQrCode(qrCode))
      if (!ticketEventId) return json({ type: "error", message: "Código QR no válido." }, 404)
      if (!(await canManageEvent(user.id, user.email ?? null, profile?.role, ticketEventId))) {
        return json({ error: "No tenés permiso para registrar el ingreso de este evento" }, 403)
      }
    }

    const result = await performDoorCheckIn(supabase, {
      qrCode: ticketId ? undefined : qrCode,
      ticketId: ticketId ?? undefined,
      eventId,
      verifiedBy: user.id,
    })
    return json(result, result.httpStatus ?? 200)
  } catch {
    return json({ error: "No se pudo verificar la entrada" }, 500)
  }
}
