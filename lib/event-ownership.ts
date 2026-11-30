import { createClient } from "@/lib/supabase/server"

export const OWNERSHIP_TABLE_DISABLED_MESSAGE =
  "La transferencia de ownership todavía no está habilitada. Falta correr el script 051 en Supabase."

type OwnershipError = { code?: string; message?: string } | null | undefined

// Tabla inexistente, o PostgREST que todavía no la tiene en el schema cache.
export function isMissingOwnershipTable(error: OwnershipError) {
  if (!error) return false
  const code = error.code ?? ""
  if (code === "42P01" || code === "PGRST205") return true
  const message = error.message ?? ""
  return /event_ownership_transfers/i.test(message) && (code === "PGRST204" || /schema cache|does not exist|could not find/i.test(message))
}

export type PendingTransferForEvent = {
  id: string
  proposed_owner_email: string
  created_at: string
}

export type IncomingOwnershipTransfer = {
  id: string
  proposed_owner_email: string
  created_at: string
  events: {
    id: string
    title: string
    event_date: string
  } | null
}

function first<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null
  return Array.isArray(value) ? value[0] ?? null : value
}

export async function getPendingTransfersForEvent(eventId: string): Promise<PendingTransferForEvent | null> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return null

  const { data, error } = await supabase
    .from("event_ownership_transfers")
    .select("id, proposed_owner_email, created_at")
    .eq("event_id", eventId)
    .eq("current_owner_id", user.id)
    .eq("status", "pending")
    .maybeSingle()

  if (error) {
    if (isMissingOwnershipTable(error)) return null
    console.error("[ownership] Error al leer transferencias del evento:", error.code, error.message)
    return null
  }

  return data
}

export async function getPendingTransfers(): Promise<IncomingOwnershipTransfer[]> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return []

  const { data, error } = await supabase
    .from("event_ownership_transfers")
    .select("id, proposed_owner_email, created_at, events:event_id(id, title, event_date)")
    .eq("proposed_owner_id", user.id)
    .eq("status", "pending")
    .order("created_at", { ascending: false })

  if (error) {
    if (isMissingOwnershipTable(error)) return []
    console.error("[ownership] Error al leer transferencias pendientes:", error.code, error.message)
    return []
  }

  return (data ?? []).map((row) => ({
    id: row.id,
    proposed_owner_email: row.proposed_owner_email,
    created_at: row.created_at,
    events: first(row.events),
  }))
}
