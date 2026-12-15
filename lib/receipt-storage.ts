import { uploadPublicFile } from "@/lib/supabase/storage-upload"
import {
  RECEIPT_CONTENT_TYPES,
  RECEIPT_EMPTY_MESSAGE,
  RECEIPT_EXTENSIONS,
  RECEIPT_SERVER_MAX_BYTES,
  RECEIPT_UNSUPPORTED_MESSAGE,
  receiptTooLargeMessage,
  safeStorageBaseName,
  type ReceiptKind,
} from "@/lib/receipt-files"

export type StoreReceiptResult = { ok: true; url: string } | { ok: false; status: number; error: string }

const HEIF_BRANDS = ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]

// Detecta el tipo real mirando los primeros bytes (no confía en el MIME del
// navegador, que a veces viene vacío o mal).
async function sniffReceiptKind(file: File): Promise<ReceiptKind | null> {
  const bytes = new Uint8Array(await file.slice(0, 1024).arrayBuffer())
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end))
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg"
  if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") return "png"
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp"
  if (ascii(0, 3) === "GIF") return "gif"
  if (ascii(4, 8) === "ftyp" && HEIF_BRANDS.includes(ascii(8, 12))) return "heic"
  if (String.fromCharCode(...bytes).includes("%PDF")) return "pdf"
  return null
}

function storageErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message)
  return String(error)
}

// Sube un comprobante al bucket "payment-receipts" con un nombre seguro.
// Nunca tira: devuelve un error claro en castellano para mostrarle al comprador.
export async function storeReceiptFile(file: File, prefix: string): Promise<StoreReceiptResult> {
  if (file.size === 0) return { ok: false, status: 400, error: RECEIPT_EMPTY_MESSAGE }
  if (file.size > RECEIPT_SERVER_MAX_BYTES) return { ok: false, status: 413, error: receiptTooLargeMessage(file.size) }

  const kind = await sniffReceiptKind(file)
  if (!kind) return { ok: false, status: 415, error: RECEIPT_UNSUPPORTED_MESSAGE }

  const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "receipt"
  const path = `receipts/${safePrefix}-${Date.now()}-${safeStorageBaseName(file.name)}.${RECEIPT_EXTENSIONS[kind]}`

  try {
    const url = await uploadPublicFile("payment-receipts", path, file, { contentType: RECEIPT_CONTENT_TYPES[kind] })
    return { ok: true, url }
  } catch (error) {
    const message = storageErrorMessage(error)
    console.error("[receipts] No se pudo subir el comprobante:", kind, file.size, message)
    if (/mime|content.?type/i.test(message)) {
      return { ok: false, status: 415, error: "Este tipo de archivo no está habilitado para comprobantes. Probá con una captura (JPG o PNG) o un PDF." }
    }
    if (/too large|exceed|maximum allowed size|payload/i.test(message)) {
      return { ok: false, status: 413, error: receiptTooLargeMessage(file.size) }
    }
    return { ok: false, status: 503, error: "STORAGE_UPLOAD_UNAVAILABLE" }
  }
}
