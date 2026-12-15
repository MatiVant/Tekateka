"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { prepareReceiptFile, readUploadError } from "@/lib/prepare-receipt"
import { RECEIPT_ACCEPT, RECEIPT_FORMATS_HINT } from "@/lib/receipt-files"
import { Loader2 } from "lucide-react"

export function ResumeReceiptUpload({ token }: { token: string }) {
  const [file, setFile] = useState<File | null>(null)
  const [notes, setNotes] = useState("")
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!file) return
    setLoading(true)
    setMessage(null)
    try {
      const prepared = await prepareReceiptFile(file)
      if (!prepared.ok) throw new Error(prepared.error)
      const formData = new FormData()
      formData.append("file", prepared.file)
      formData.append("token", token)
      formData.append("notes", notes)
      const response = await fetch("/api/upload-receipt", { method: "POST", body: formData })
      if (!response.ok) throw new Error(await readUploadError(response, "No se pudo enviar el comprobante"))
      setMessage("Comprobante enviado. El organizador revisará tu transferencia.")
    } catch (error) {
      const text = error instanceof Error ? error.message : "No se pudo enviar el comprobante"
      setMessage(text === "STORAGE_UPLOAD_UNAVAILABLE"
        ? "No pudimos guardar el comprobante en este momento. Probá de nuevo en unos minutos o mandalo a consultas@tekateka.com.ar."
        : error instanceof TypeError ? "No hay conexión o se cortó la subida. Revisá tu internet y probá de nuevo." : text)
    } finally {
      setLoading(false)
    }
  }

  return <form onSubmit={submit} className="mt-6 space-y-3 rounded-lg border bg-muted/30 p-4"><div><p className="font-semibold">Enviar comprobante</p><p className="text-sm text-muted-foreground">Subí una foto, captura o PDF de la transferencia. {RECEIPT_FORMATS_HINT}</p></div><Input type="file" accept={RECEIPT_ACCEPT} required onChange={(event) => setFile(event.target.files?.[0] || null)} /><Input placeholder="Nota opcional" value={notes} onChange={(event) => setNotes(event.target.value)} /><Button type="submit" disabled={!file || loading}>{loading ? <><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Enviando...</> : "Enviar comprobante"}</Button>{message && <p className="text-sm" role="status">{message}</p>}</form>
}
