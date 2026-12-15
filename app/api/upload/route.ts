import { uploadPublicFile } from "@/lib/supabase/storage-upload"
import { storeReceiptFile } from "@/lib/receipt-storage"
import { safeStorageBaseName } from "@/lib/receipt-files"
import { type NextRequest, NextResponse } from "next/server"

const EVENT_IMAGE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
}

export async function POST(request: NextRequest) {
  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return NextResponse.json({ error: "No se pudo leer el archivo. Probá de nuevo." }, { status: 400 })
  }

  const file = formData.get("file")
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No se recibió ningún archivo" }, { status: 400 })
  }

  // Comprobante de pago de la compra: va al bucket de comprobantes, con nombre seguro.
  if (formData.get("purpose") === "receipt") {
    const result = await storeReceiptFile(file, crypto.randomUUID())
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ url: result.url })
  }

  try {
    const extension = EVENT_IMAGE_EXTENSIONS[file.type]
    if (!extension) {
      return NextResponse.json({ error: "Solo se permiten archivos JPG, PNG, WebP o PDF" }, { status: 400 })
    }
    if (file.size > 5 * 1024 * 1024) {
      return NextResponse.json({ error: "El archivo debe pesar menos de 5 MB" }, { status: 400 })
    }

    const path = `events/${crypto.randomUUID()}-${safeStorageBaseName(file.name, "imagen")}.${extension}`
    const url = await uploadPublicFile("event-images", path, file)

    return NextResponse.json({
      url,
      filename: file.name,
      size: file.size,
      type: file.type,
    })
  } catch (error) {
    console.error("Upload error:", error)
    return NextResponse.json({ error: "STORAGE_UPLOAD_UNAVAILABLE" }, { status: 503 })
  }
}
