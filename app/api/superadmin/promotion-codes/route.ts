import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/admin"
import { requireSuperadmin } from "@/lib/auth"

export const dynamic = "force-dynamic"

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Lista los códigos de compra de un evento (solo superadmin, cualquier evento).
export async function GET(request: Request) {
  const { authorized, user } = await requireSuperadmin()
  if (!user) return NextResponse.json({ error: "No autorizado" }, { status: 401 })
  if (!authorized) return NextResponse.json({ error: "No tenés permiso para ver códigos" }, { status: 403 })

  const eventId = (new URL(request.url).searchParams.get("eventId") ?? "").trim()
  if (!UUID_PATTERN.test(eventId)) return NextResponse.json({ error: "Evento inválido" }, { status: 400 })

  const { data, error } = await createClient()
    .from("promotion_codes")
    .select("id, event_id, code, promotion_type, discount_value, description, category, max_uses, current_uses, valid_from, valid_until, is_active, created_at")
    .eq("event_id", eventId)
    .order("created_at", { ascending: false })

  if (error) {
    console.error("[superadmin-promo] listar:", error.code, error.message)
    return NextResponse.json({ error: "No se pudieron cargar los códigos" }, { status: 500 })
  }
  return NextResponse.json({ codes: data ?? [] })
}
