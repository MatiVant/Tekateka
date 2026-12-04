"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/admin"
import { requireSuperadmin } from "@/lib/auth"
import { parsePromotionCodeValues } from "@/lib/promotion-codes"

export type PromotionActionResult = { ok: true } | { ok: false; error: string }

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const FIXED_PRICE_DISABLED = "Los códigos de precio fijo todavía no están activados en la base de datos (falta correr el script 048)."

type DbError = { code?: string; message?: string } | null

// Códigos de compra de CUALQUIER evento, solo para el superadmin. Escribe con la
// service role (la RLS de promotion_codes solo deja escribir al organizador del
// evento), así que el chequeo de rol se hace acá, en el servidor. Nunca tira
// al cliente: devuelve { ok, error }.
function mapDbError(error: DbError): string {
  if (!error) return "No se pudo guardar el código"
  if (error.code === "23505") return "Ya existe un código con ese nombre en este evento"
  if (error.code === "23514" || error.message?.includes("promotion_type_check")) return FIXED_PRICE_DISABLED
  if (error.code === "23503") return "El código ya se usó en entradas: desactivalo en vez de borrarlo"
  return error.message || "No se pudo guardar el código"
}

function revalidate() {
  revalidatePath("/superadmin")
}

export async function createSuperadminPromotionCode(formData: FormData): Promise<PromotionActionResult> {
  const { authorized } = await requireSuperadmin()
  if (!authorized) return { ok: false, error: "No autorizado" }

  try {
    const eventId = String(formData.get("event_id") ?? "").trim()
    if (!UUID_PATTERN.test(eventId)) return { ok: false, error: "Elegí un evento" }
    const parsed = parsePromotionCodeValues(formData)
    if (!parsed.ok) return parsed

    const supabase = createClient()
    const { data: event, error: eventError } = await supabase.from("events").select("id").eq("id", eventId).maybeSingle()
    if (eventError || !event) return { ok: false, error: "No encontramos ese evento" }

    const { error } = await supabase.from("promotion_codes").insert({ event_id: eventId, ...parsed.values, is_active: true })
    if (error) {
      console.error("[superadmin-promo] crear:", error.code, error.message)
      return { ok: false, error: mapDbError(error) }
    }
    revalidate()
    return { ok: true }
  } catch (error) {
    console.error("[superadmin-promo] crear:", error)
    return { ok: false, error: "No se pudo crear el código" }
  }
}

export async function updateSuperadminPromotionCode(formData: FormData): Promise<PromotionActionResult> {
  const { authorized } = await requireSuperadmin()
  if (!authorized) return { ok: false, error: "No autorizado" }

  try {
    const id = String(formData.get("id") ?? "").trim()
    if (!UUID_PATTERN.test(id)) return { ok: false, error: "Código inválido" }
    const parsed = parsePromotionCodeValues(formData)
    if (!parsed.ok) return parsed

    const supabase = createClient()
    const { data, error } = await supabase.from("promotion_codes").update(parsed.values).eq("id", id).select("id")
    if (error) {
      console.error("[superadmin-promo] editar:", error.code, error.message)
      return { ok: false, error: mapDbError(error) }
    }
    if (!data || data.length === 0) return { ok: false, error: "No encontramos ese código" }
    revalidate()
    return { ok: true }
  } catch (error) {
    console.error("[superadmin-promo] editar:", error)
    return { ok: false, error: "No se pudo guardar el código" }
  }
}

export async function setSuperadminPromotionCodeActive(id: string, active: boolean): Promise<PromotionActionResult> {
  const { authorized } = await requireSuperadmin()
  if (!authorized) return { ok: false, error: "No autorizado" }
  if (!UUID_PATTERN.test(id)) return { ok: false, error: "Código inválido" }

  try {
    const { data, error } = await createClient().from("promotion_codes").update({ is_active: Boolean(active) }).eq("id", id).select("id")
    if (error) {
      console.error("[superadmin-promo] activar:", error.code, error.message)
      return { ok: false, error: mapDbError(error) }
    }
    if (!data || data.length === 0) return { ok: false, error: "No encontramos ese código" }
    revalidate()
    return { ok: true }
  } catch (error) {
    console.error("[superadmin-promo] activar:", error)
    return { ok: false, error: "No se pudo cambiar el estado del código" }
  }
}

export async function deleteSuperadminPromotionCode(id: string): Promise<PromotionActionResult> {
  const { authorized } = await requireSuperadmin()
  if (!authorized) return { ok: false, error: "No autorizado" }
  if (!UUID_PATTERN.test(id)) return { ok: false, error: "Código inválido" }

  try {
    const { error } = await createClient().from("promotion_codes").delete().eq("id", id)
    if (error) {
      console.error("[superadmin-promo] borrar:", error.code, error.message)
      return { ok: false, error: mapDbError(error) }
    }
    revalidate()
    return { ok: true }
  } catch (error) {
    console.error("[superadmin-promo] borrar:", error)
    return { ok: false, error: "No se pudo borrar el código" }
  }
}
