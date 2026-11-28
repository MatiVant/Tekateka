// Ubicación del evento para los mails: nombre del lugar y dirección escrita,
// más un link opcional a Google Maps. Sin imports para poder usarlo en
// cualquier lado (server actions, rutas de API y scripts de preview).

type VenueRow = { name?: string | null; address?: string | null; location_url?: string | null }

export type EventLocationInput = {
  venue?: string | null
  location_url?: string | null
  venues?: VenueRow | VenueRow[] | null
}

export type EventLocation = {
  name: string | null
  address: string | null
  mapUrl: string
}

const MAPS_FETCH_HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; Tekateka/1.0; +https://tekateka.com.ar) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml",
  "Accept-Language": "es-AR,es;q=0.9,en;q=0.8",
}

const SHORT_MAPS_HOST = /^(maps\.app\.goo\.gl|goo\.gl)$/i
const MAPS_HOST = /google\.|goo\.gl/i
const RESOLVE_TIMEOUT_MS = 3000
const MAX_REDIRECTS = 4

const clean = (value: string | null | undefined) => {
  const text = (value ?? "").replace(/\s+/g, " ").trim()
  return text.length > 0 ? text : null
}

const isCoordinates = (value: string) => /^@?-?\d{1,3}\.\d+\s*,\s*-?\d{1,3}\.\d+/.test(value)

const decodePart = (value: string) => {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "))
  } catch {
    return value.replace(/\+/g, " ")
  }
}

const isShortMapsUrl = (url: URL) => SHORT_MAPS_HOST.test(url.hostname)

// Una dirección útil tiene calle y número, o al menos una palabra de calle.
// No sirve un nombre de espacio solo ("La lengua del Juglar").
export function looksLikeStreetAddress(value: string) {
  const text = clean(value)
  if (!text || isCoordinates(text)) return false
  if (/\d/.test(text)) return true
  return /\b(avda\.?|avenida|av\.|calle|pasaje|pje\.?|ruta|rta\.?|diagonal|diag\.?|boulevard|boul\.?|bv\.?|camino|plaza|barrio)\b/i.test(text)
}

const pickAddressCandidate = (value: string | null | undefined) => {
  const text = clean(value)
  if (!text || isCoordinates(text)) return null
  return text
}

function stripNameFromAddress(address: string, name: string) {
  const lowerAddress = address.toLocaleLowerCase("es-AR")
  const lowerName = name.toLocaleLowerCase("es-AR")
  if (lowerAddress === lowerName) return null
  if (lowerAddress.startsWith(`${lowerName},`)) return clean(address.slice(name.length + 1))
  return address
}

// Saca la dirección escrita de un link de Google Maps cuando viene en la URL
// (?q=, ?query=, ?destination=, /maps/place/..., /maps/search/..., /maps/dir/...).
// Los links cortos (maps.app.goo.gl) no la traen: para esos usamos resolveShortMapsUrl.
// Ojo: muchas URLs de "lugar" quedan en /place/NombreDelEspacio/@coords, sin la calle.
export function extractAddressFromMapsUrl(rawUrl: string | null | undefined): string | null {
  const url = clean(rawUrl)
  if (!url) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (!MAPS_HOST.test(parsed.hostname)) return null

  for (const key of ["q", "query", "destination", "daddr", "address"]) {
    const value = pickAddressCandidate(parsed.searchParams.get(key))
    if (value) return value
  }

  const match = parsed.pathname.match(/\/maps\/(?:place|search)\/([^/]+)/) ?? parsed.pathname.match(/\/maps\/dir\/[^/]*\/([^/]+)/)
  if (match) {
    const value = pickAddressCandidate(decodePart(match[1]))
    if (value) return value
  }
  return null
}

function resolveRedirectLocation(current: URL, locationHeader: string | null): URL | null {
  const raw = clean(locationHeader)
  if (!raw) return null
  try {
    return new URL(raw, current)
  } catch {
    return null
  }
}

// Los links cortos de "Compartir" redirigen a la URL larga. Seguimos unas pocas
// redirecciones, con timeout corto y un User-Agent de navegador: sin eso, en
// algunos entornos Google responde una página de consentimiento en vez del 302.
// No geocodificamos las coordenadas: una inversa puede devolver un número de
// puerta equivocado (en este espacio, 341 en vez de 343).
export async function resolveShortMapsUrl(rawUrl: string | null | undefined): Promise<string | null> {
  const url = clean(rawUrl)
  if (!url) return null
  let current: URL
  try {
    current = new URL(url)
  } catch {
    return null
  }
  if (!isShortMapsUrl(current)) return null

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), RESOLVE_TIMEOUT_MS)
  try {
    for (let hop = 0; hop < MAX_REDIRECTS; hop += 1) {
      const response = await fetch(current.toString(), {
        method: "GET",
        redirect: "manual",
        headers: MAPS_FETCH_HEADERS,
        signal: controller.signal,
      })
      const next = resolveRedirectLocation(current, response.headers.get("location"))
      if (!next) return isShortMapsUrl(current) ? null : current.toString()
      current = next
      if (!isShortMapsUrl(current)) return current.toString()
    }
    return isShortMapsUrl(current) ? null : current.toString()
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
  }
}

function addressFromMapsUrl(rawUrl: string | null, name: string | null) {
  const extracted = extractAddressFromMapsUrl(rawUrl)
  if (!extracted) return null
  const withoutName = name ? stripNameFromAddress(extracted, name) : extracted
  if (!withoutName || !looksLikeStreetAddress(withoutName)) return null
  return withoutName
}

export async function getEventLocation(input: EventLocationInput | null | undefined): Promise<EventLocation> {
  const venueRow = Array.isArray(input?.venues) ? input?.venues[0] : input?.venues
  const name = clean(input?.venue) ?? clean(venueRow?.name)
  const locationUrl = clean(input?.location_url) ?? clean(venueRow?.location_url)

  // La dirección cargada en el espacio manda. Si no está, intentamos sacarla
  // del link de Maps (incluye resolver links cortos).
  let address = clean(venueRow?.address)
  if (address && name) address = stripNameFromAddress(address, name) ?? address
  if (!address) {
    address = addressFromMapsUrl(locationUrl, name)
    if (!address && locationUrl) address = addressFromMapsUrl(await resolveShortMapsUrl(locationUrl), name)
  }

  const query = [name, address].filter(Boolean).join(", ")
  const mapUrl = locationUrl ?? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query || "TekaTeka")}`
  return { name, address, mapUrl }
}

export function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
}

// Bloque HTML (estilos inline, apto para clientes de mail) con el lugar y la
// dirección en texto, y un link chico a Maps como extra.
export function renderEventLocationHtml(location: EventLocation, options: { fontSize?: number } = {}) {
  const fontSize = options.fontSize ? `font-size:${options.fontSize}px;` : ""
  const lines: string[] = []
  if (location.name) lines.push(`<strong>Lugar:</strong> ${escapeHtml(location.name)}`)
  if (location.address) lines.push(`<strong>Dirección:</strong> ${escapeHtml(location.address)}`)
  if (lines.length === 0) lines.push("<strong>Lugar:</strong> a confirmar por la organización")
  const mapLabel = location.address || location.name ? "Ver en Google Maps" : "Buscar en Google Maps"
  return `<p style="${fontSize}margin:12px 0 6px;line-height:1.5">${lines.join("<br>")}</p><p style="margin:0 0 12px;font-size:13px"><a href="${escapeHtml(location.mapUrl)}" style="color:#f4511e;font-weight:bold;text-decoration:underline">${mapLabel}</a></p>`
}
