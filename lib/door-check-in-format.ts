export function normalizeQrCode(raw: string) {
  const value = raw.trim()
  if (!value) return value
  try {
    const url = new URL(value)
    const pathMatch = url.pathname.match(/\/ticket\/([^/]+)/i)
    return decodeURIComponent(pathMatch?.[1] ?? url.searchParams.get("qr") ?? url.searchParams.get("code") ?? value).trim()
  } catch {
    const pathMatch = value.match(/\/ticket\/([^/?#]+)/i)
    return decodeURIComponent(pathMatch?.[1] ?? value).trim()
  }
}

export function alreadyUsedMessage(verifiedAt: string | null | undefined) {
  if (!verifiedAt) return "Esta entrada ya fue utilizada anteriormente."
  const when = new Date(verifiedAt)
  if (Number.isNaN(when.getTime())) return "Esta entrada ya fue utilizada anteriormente."
  const formatted = when.toLocaleString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Argentina/Buenos_Aires",
  })
  return `Esta entrada ya ingresó el ${formatted}.`
}
