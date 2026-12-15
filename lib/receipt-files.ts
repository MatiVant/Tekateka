// Reglas compartidas (navegador y servidor) para los comprobantes de pago.
// Sin imports de servidor.

// Tope del archivo final que se manda al servidor. Las funciones de Vercel
// cortan el cuerpo del pedido en ~4,5 MB, así que el límite real queda debajo.
export const RECEIPT_MAX_BYTES = 4 * 1024 * 1024
export const RECEIPT_SERVER_MAX_BYTES = Math.floor(4.4 * 1024 * 1024)

// Sin ".heic" a propósito: si el input lo pide, Safari en iPhone deja de
// convertir las fotos HEIC a JPG al elegirlas.
export const RECEIPT_ACCEPT = "image/*,application/pdf,.pdf"
export const RECEIPT_FORMATS_HINT = "Foto, captura (JPG, PNG, HEIC) o PDF, hasta 4 MB."

export type ReceiptKind = "pdf" | "jpeg" | "png" | "webp" | "heic" | "gif"

export const RECEIPT_CONTENT_TYPES: Record<ReceiptKind, string> = {
  pdf: "application/pdf",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  gif: "image/gif",
}

export const RECEIPT_EXTENSIONS: Record<ReceiptKind, string> = {
  pdf: "pdf",
  jpeg: "jpg",
  png: "png",
  webp: "webp",
  heic: "heic",
  gif: "gif",
}

export const RECEIPT_UNSUPPORTED_MESSAGE =
  "Ese archivo no es una imagen ni un PDF. Subí una foto o captura (JPG, PNG, HEIC) o un PDF del comprobante."
export const RECEIPT_EMPTY_MESSAGE = "El archivo está vacío. Probá elegirlo de nuevo."

// Tipo según el MIME que informa el navegador o, si viene vacío, la extensión.
export function receiptKindFromNameOrType(name: string, type: string): ReceiptKind | null {
  const mime = (type || "").toLowerCase()
  const ext = (name || "").toLowerCase().split(".").pop() ?? ""
  if (mime === "application/pdf" || mime === "application/x-pdf" || ext === "pdf") return "pdf"
  if (mime === "image/jpeg" || mime === "image/jpg" || mime === "image/pjpeg" || ext === "jpg" || ext === "jpeg") return "jpeg"
  if (mime === "image/png" || ext === "png") return "png"
  if (mime === "image/webp" || ext === "webp") return "webp"
  if (mime.startsWith("image/heic") || mime.startsWith("image/heif") || ext === "heic" || ext === "heif") return "heic"
  if (mime === "image/gif" || ext === "gif") return "gif"
  return null
}

// Supabase Storage solo acepta claves con A-Z a-z 0-9 y unos pocos signos:
// tildes, ñ, emojis o el espacio especial de las capturas de iPhone/Mac hacen
// fallar la subida con "Invalid key". Se deja solo ASCII seguro.
export function safeStorageBaseName(name: string, fallback = "comprobante"): string {
  const base = (name || "").replace(/\.[^./\\]+$/, "")
  const clean = base
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 60)
  return clean || fallback
}

export function receiptTooLargeMessage(bytes: number) {
  const mb = (bytes / 1024 / 1024).toLocaleString("es-AR", { maximumFractionDigits: 1 })
  return `El archivo pesa ${mb} MB y el máximo es 4 MB. Probá con una captura de pantalla del comprobante o un PDF más liviano.`
}
