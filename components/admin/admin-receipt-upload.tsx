"use client"

import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { FileUp, Loader2 } from "lucide-react"
import { useToast } from "@/hooks/use-toast"
import { prepareReceiptFile, readUploadError } from "@/lib/prepare-receipt"
import { RECEIPT_ACCEPT } from "@/lib/receipt-files"

export function AdminReceiptUpload({ ticketId, compact = false }: { ticketId: string; compact?: boolean }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [loading, setLoading] = useState(false)
  const { toast } = useToast()

  async function upload(file: File) {
    setLoading(true)
    try {
      const prepared = await prepareReceiptFile(file)
      if (!prepared.ok) throw new Error(prepared.error)
      const formData = new FormData()
      formData.append("ticketId", ticketId)
      formData.append("file", prepared.file)
      const response = await fetch("/api/admin/upload-receipt", { method: "POST", body: formData })
      if (!response.ok) throw new Error(await readUploadError(response, "No se pudo cargar el comprobante"))
      toast({ title: "Comprobante cargado", description: "La entrada quedó pendiente de revisión." })
      window.location.reload()
    } catch (error) {
      toast({ title: "No se pudo cargar", description: error instanceof Error ? error.message : "Intentá nuevamente.", variant: "destructive" })
    } finally {
      setLoading(false)
      if (inputRef.current) inputRef.current.value = ""
    }
  }

  return <>
    <input ref={inputRef} type="file" accept={RECEIPT_ACCEPT} className="sr-only" onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file) }} />
    <Button
      variant={compact ? "ghost" : "outline"}
      size={compact ? "icon-sm" : "sm"}
      className={compact ? "shrink-0 text-destructive hover:text-destructive" : "w-full"}
      onClick={() => inputRef.current?.click()}
      disabled={loading}
      title="Cargar comprobante"
      aria-label="Cargar comprobante"
    >
      {loading ? <Loader2 className={`${compact ? "h-4 w-4" : "mr-2 h-4 w-4"} animate-spin`} /> : <FileUp className={compact ? "h-4 w-4" : "mr-2 h-4 w-4"} />}
      {!compact && "Cargar comprobante"}
    </Button>
  </>
}
