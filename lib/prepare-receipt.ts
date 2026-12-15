import { compressReceipt } from "@/lib/compress-image"
import {
  RECEIPT_CONTENT_TYPES,
  RECEIPT_EMPTY_MESSAGE,
  RECEIPT_MAX_BYTES,
  RECEIPT_UNSUPPORTED_MESSAGE,
  receiptKindFromNameOrType,
  receiptTooLargeMessage,
} from "@/lib/receipt-files"

export type PreparedReceipt = { ok: true; file: File } | { ok: false; error: string }

// Deja el comprobante listo para subir desde el navegador: valida el tipo,
// achica las fotos (así no pasan el límite de ~4,5 MB de Vercel) y devuelve
// un error claro si no se puede.
export async function prepareReceiptFile(file: File): Promise<PreparedReceipt> {
  if (file.size === 0) return { ok: false, error: RECEIPT_EMPTY_MESSAGE }
  const kind = receiptKindFromNameOrType(file.name, file.type)
  if (!kind) return { ok: false, error: RECEIPT_UNSUPPORTED_MESSAGE }

  if (kind === "pdf") {
    if (file.size > RECEIPT_MAX_BYTES) return { ok: false, error: receiptTooLargeMessage(file.size) }
    return { ok: true, file: file.type === "application/pdf" ? file : new File([file], file.name || "comprobante.pdf", { type: "application/pdf" }) }
  }

  const typed = file.type ? file : new File([file], file.name || "comprobante", { type: RECEIPT_CONTENT_TYPES[kind] })
  try {
    const compressed = await compressReceipt(typed)
    // Una captura chica puede pesar menos sin recomprimir.
    if (kind !== "heic" && file.size <= compressed.size && file.size <= RECEIPT_MAX_BYTES) return { ok: true, file: typed }
    if (compressed.size <= RECEIPT_MAX_BYTES) return { ok: true, file: compressed }
    return { ok: false, error: receiptTooLargeMessage(compressed.size) }
  } catch {
    // El navegador no pudo leer la imagen (por ejemplo, una foto HEIC en Chrome
    // o Android). Si entra en el límite, se sube tal cual y el servidor la acepta.
    if (typed.size <= RECEIPT_MAX_BYTES) return { ok: true, file: typed }
    return {
      ok: false,
      error: kind === "heic"
        ? "No pudimos procesar esta foto (HEIC) y pesa más de 4 MB. Sacale una captura de pantalla al comprobante y subí esa."
        : receiptTooLargeMessage(typed.size),
    }
  }
}

// Lee el error de la API de subida sin romperse si la respuesta no es JSON
// (por ejemplo, el 413 de Vercel cuando el archivo es demasiado pesado).
export async function readUploadError(response: Response, fallback: string): Promise<string> {
  if (response.status === 413) return "El archivo es demasiado pesado (máximo 4 MB). Probá con una captura de pantalla del comprobante."
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null
  if (body && typeof body.error === "string" && body.error) return body.error
  return `${fallback} (error ${response.status}). Probá de nuevo en unos minutos.`
}
