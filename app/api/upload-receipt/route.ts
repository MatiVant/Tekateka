import { createHash } from "node:crypto"
import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/admin"
import { storeReceiptFile } from "@/lib/receipt-storage"

export async function POST(request: Request) {
  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return NextResponse.json({ error: "No se pudo leer el archivo. Probá de nuevo." }, { status: 400 })
  }
  const token = String(formData.get("token") || "")
  const file = formData.get("file")
  const notes = String(formData.get("notes") || "").trim()
  if (!token || !(file instanceof File)) return NextResponse.json({ error: "Falta el comprobante" }, { status: 400 })
  const supabase = createClient()
  const hash = createHash("sha256").update(token).digest("hex")
  const { data: tickets } = await supabase.from("tickets").select("id, payment_resume_expires_at, payment_method").eq("payment_resume_token_hash", hash)
  if (!tickets?.length || tickets.some((ticket) => (ticket.payment_resume_expires_at && new Date(ticket.payment_resume_expires_at) < new Date()) || !["transfer", "transferencia"].includes(String(ticket.payment_method).toLowerCase()))) return NextResponse.json({ error: "Enlace no válido o vencido" }, { status: 403 })

  const stored = await storeReceiptFile(file, tickets[0].id)
  if (!stored.ok) return NextResponse.json({ error: stored.error }, { status: stored.status })

  const { error } = await supabase.from("tickets").update({ payment_receipt_url: stored.url, payment_notes: notes || null, payment_status: "submitted" }).eq("payment_resume_token_hash", hash).in("payment_method", ["transfer", "transferencia"])
  if (error) {
    console.error("[receipts] No se pudo guardar el comprobante en la entrada:", error.code, error.message)
    return NextResponse.json({ error: "Subimos el archivo pero no pudimos guardarlo en tu compra. Probá de nuevo." }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
