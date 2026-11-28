"use client"

import type React from "react"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { createClient } from "@/lib/supabase/client"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { Loader2, Upload, X, ImageIcon, Plus, Trash2, Settings } from "lucide-react"
import { handleNetworkError } from "@/lib/network-error-handler"
import { useToast } from "@/hooks/use-toast"
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card"
import { formatCurrency } from "@/lib/format"
import { saveEvent } from "@/app/actions/save-event"
import { EventCreatedShareCard } from "@/components/admin/event-created-share-card"
import { compressEventImage } from "@/lib/compress-image"
import { VenueProposalDialog } from "@/components/admin/venue-proposal-dialog"

interface VenueOption {
  id: string
  name: string
  address?: string | null
}

interface EventFormProps {
  userId: string
  isSuperadmin?: boolean
  venues?: VenueOption[]
  pendingVenueProposals?: { id: string; name: string }[]
  event?: {
    id: string
    title: string
    description: string | null
    event_date: string
    venue: string
    venue_id?: string | null
    price: number
    total_tickets: number
    image_url: string | null
  status: string
  audience_tags?: string[] | null
  audience_keywords?: string | null
  is_pay_what_you_want: boolean
    requires_approval?: boolean
    max_tickets_per_person?: number
    mercado_pago_link?: string | null
    payment_methods?: string[] | null
    transfer_alias?: string | null
    transfer_account_holder?: string | null
    sales_start_at?: string | null
    sales_end_at?: string | null
    image_position_x?: number
    image_position_y?: number
  }
}

function formatArgentinaDateTimeLocal(value?: string | null) {
  if (!value) return ""
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date).reduce<Record<string, string>>((result, part) => {
    result[part.type] = part.value
    return result
  }, {})
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
}

export function EventForm({ userId, isSuperadmin = false, event, venues = [], pendingVenueProposals = [], audienceTagOptions = [], ticketSettingsHref, hasExistingTicketTiers = false }: EventFormProps & { audienceTagOptions?: string[]; ticketSettingsHref?: string; hasExistingTicketTiers?: boolean }) {
  const [title, setTitle] = useState(event?.title || "")
  const [description, setDescription] = useState(event?.description || "")
  const [audienceTags, setAudienceTags] = useState<string[]>(event?.audience_tags || [])
  const [audienceKeywords, setAudienceKeywords] = useState(event?.audience_keywords || "")

  const eventDateTime = event?.event_date ? new Date(event.event_date) : null
  const argentinaDateTime = eventDateTime
    ? new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Argentina/Buenos_Aires",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).formatToParts(eventDateTime).reduce<Record<string, string>>((parts, part) => {
        parts[part.type] = part.value
        return parts
      }, {})
    : null
  const [eventDate, setEventDate] = useState(
    argentinaDateTime ? `${argentinaDateTime.year}-${argentinaDateTime.month}-${argentinaDateTime.day}` : "",
  )
  const [eventTime, setEventTime] = useState(
    argentinaDateTime ? `${argentinaDateTime.hour}:${argentinaDateTime.minute}` : "00:00",
  )
  const [salesStartAt, setSalesStartAt] = useState(formatArgentinaDateTimeLocal(event?.sales_start_at))
  const [salesEndAt, setSalesEndAt] = useState(formatArgentinaDateTimeLocal(event?.sales_end_at))

  const [venueId, setVenueId] = useState(event?.venue_id || "")
  const [venue, setVenue] = useState(event?.venue || "")
  const [pendingVenueNames, setPendingVenueNames] = useState(() => pendingVenueProposals.map((proposal) => proposal.name))
  const [locationUrl, setLocationUrl] = useState((event as { location_url?: string | null } | undefined)?.location_url || "")
  const [price, setPrice] = useState(event?.price.toString() || "")
  const [doorTicketPrice, setDoorTicketPrice] = useState((event as { door_ticket_price?: number | null } | undefined)?.door_ticket_price?.toString() || "")
  const [totalTickets, setTotalTickets] = useState(event?.total_tickets.toString() || "")
  const [imageUrl, setImageUrl] = useState(event?.image_url || "")
  const [isLoading, setIsLoading] = useState(false)
  const [createdEventId, setCreatedEventId] = useState<string | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [imagePreview, setImagePreview] = useState<string | null>(event?.image_url || null)
  const [imagePosition, setImagePosition] = useState({ x: event?.image_position_x ?? 50, y: event?.image_position_y ?? 50 })
  const [isEditingImage, setIsEditingImage] = useState(false)
  const [eventType, setEventType] = useState<"paid" | "free" | "pwyw">(
    event?.price === 0 ? "free" : event?.is_pay_what_you_want ? "pwyw" : "paid",
  )
  const [maxTicketsPerPerson, setMaxTicketsPerPerson] = useState(event?.max_tickets_per_person?.toString() || "")
  const [requiresApproval, setRequiresApproval] = useState(event?.requires_approval === true)
  const [mercadoPagoLink, setMercadoPagoLink] = useState(event?.mercado_pago_link || "")
  const [paymentMethods, setPaymentMethods] = useState<string[]>(isSuperadmin && event?.payment_methods?.length ? event.payment_methods : ["transfer"])
  const [transferAlias, setTransferAlias] = useState(event?.transfer_alias || "")
  const [transferAccountHolder, setTransferAccountHolder] = useState(event?.transfer_account_holder || "")
  const [ticketTiers, setTicketTiers] = useState<
    Array<{
      name: string
      description: string
      base_price: string
      quantity: string
      sales_start_at: string
      sales_end_at: string
      promotion_type: "standard" | "2x1"
    }>
  >([])
  const [showTierForm, setShowTierForm] = useState(false)
  const [tierFormData, setTierFormData] = useState<{
    name: string
    description: string
    base_price: string
    quantity: string
    sales_start_at: string
    sales_end_at: string
    promotion_type: "standard" | "2x1"
  }>({
    name: "",
    description: "",
    base_price: "",
    quantity: "",
    sales_start_at: "",
    sales_end_at: "",
    promotion_type: "standard" as const,
  })
  const priceDefinedByTiers = Boolean(hasExistingTicketTiers) || ticketTiers.length > 0
  const router = useRouter()
  const { toast } = useToast()

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    // Mostrar la vista previa inmediatamente, antes de esperar la subida al servidor.
    setFormError(null)
    const localPreviewUrl = URL.createObjectURL(file)
    setImagePreview(localPreviewUrl)

    // La Home recorta las imágenes en formato horizontal 16:9.
    const allowedTypes = ["image/jpeg", "image/png", "image/webp"]
    if (!allowedTypes.includes(file.type)) {
      const message = "Usá una imagen JPG, PNG o WebP."
      setFormError(message)
      toast({ variant: "destructive", title: "Formato de imagen no válido", description: message })
      return
    }

    // Validate file size (max 5MB)
    if (file.size > 5 * 1024 * 1024) {
      const message = "La imagen no debe superar los 5 MB."
      setFormError(message)
      toast({ variant: "destructive", title: "Imagen demasiado pesada", description: message })
      return
    }

    try {
      const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
        const image = new Image()
        const dimensionsUrl = URL.createObjectURL(file)
        image.onload = () => {
          URL.revokeObjectURL(dimensionsUrl)
          resolve({ width: image.naturalWidth, height: image.naturalHeight })
        }
        image.onerror = () => {
          URL.revokeObjectURL(dimensionsUrl)
          reject(new Error("No se pudo leer la imagen"))
        }
        image.src = dimensionsUrl
      })
      const ratio = dimensions.width / dimensions.height
      if (dimensions.width < 1200 || Math.abs(ratio - 16 / 9) > 0.08) {
        toast({
          title: "Formato recomendado: 16:9",
          description: "La imagen se puede usar, pero una proporción 16:9 de al menos 1200 × 675 px evita recortes.",
        })
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "No se pudo leer la imagen"
      setFormError(message)
      toast({ variant: "destructive", title: "No se pudo validar la imagen", description: message })
      return
    }

    setFormError(null)
    setIsUploading(true)

    try {
      const uploadFile = await compressEventImage(file)
      const uploadFormData = new FormData()
      uploadFormData.append("file", uploadFile)

      const response = await fetch("/api/upload", {
        method: "POST",
        body: uploadFormData,
        credentials: "same-origin",
      }).catch((err) => {
        handleNetworkError(err)
        throw err
      })

      const result = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(result.error || `Error al subir la imagen (${response.status})`)
      }

      
      if (!result.url || typeof result.url !== "string" || !result.url.startsWith("https://")) {
        throw new Error("La subida no devolvió una URL válida")
      }
      const { url } = result

      setImageUrl(url)
      setImagePreview(url)
    } catch (error) {
      console.error("[v0] Error uploading image:", error)
      const message = error instanceof Error ? error.message : "Error al subir la imagen. Por favor intenta de nuevo."
      setFormError(message)
      toast({ variant: "destructive", title: "Error al subir la imagen", description: message })
    } finally {
      setIsUploading(false)
    }
  }

  const handleRemoveImage = () => {
    setImageUrl("")
    setImagePreview(null)
    setImagePosition({ x: 50, y: 50 })
  }

  const handleImagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!imagePreview || !isEditingImage) return
    const rect = event.currentTarget.getBoundingClientRect()
    const x = Math.round(((event.clientX - rect.left) / rect.width) * 100)
    const y = Math.round(((event.clientY - rect.top) / rect.height) * 100)
    setImagePosition({ x: Math.max(0, Math.min(100, x)), y: Math.max(0, Math.min(100, y)) })
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)
    if (isLoading || isUploading) {
      const message = isUploading ? "Esperá a que termine la carga de la imagen." : "El evento ya se está guardando."
      setFormError(message)
      toast({ variant: "destructive", title: "No se puede guardar todavía", description: message })
      return
    }
    const missingFields: string[] = []
    let firstMissingFieldId: string | null = null
    const addMissingField = (label: string, fieldId: string) => {
      missingFields.push(label)
      if (!firstMissingFieldId) firstMissingFieldId = fieldId
    }
    if (!title.trim()) addMissingField("Título del evento", "title")
    if (!eventDate) addMissingField("Fecha del evento", "eventDate")
    if (!eventTime) addMissingField("Hora de inicio", "eventTime")
    if (!venueId && !venue.trim()) addMissingField("Lugar", "venue")
    if (venues.length > 0 && !venueId) addMissingField("Espacio del catálogo", "venue")
    if (!totalTickets || Number.parseInt(totalTickets, 10) < 1) addMissingField("Total de entradas", "totalTickets")
    if (eventType === "paid" && !priceDefinedByTiers && (!price.trim() || Number.parseFloat(price) < 0)) addMissingField("Precio", "price")
    if (!imageUrl.trim()) addMissingField("Imagen del evento", "image-upload")
    if (!event && audienceTags.length < 3) addMissingField("Al menos 3 estilos del evento", "audience-tags")

    if (missingFields.length > 0) {
      const message = `Completá: ${missingFields.join(", ")}.`
      setFormError(message)
      toast({ variant: "destructive", title: "Faltan datos obligatorios", description: message })
      window.requestAnimationFrame(() => {
        const firstInvalidField = firstMissingFieldId ? document.getElementById(firstMissingFieldId) : null
        firstInvalidField?.scrollIntoView({ behavior: "smooth", block: "center" })
        if (firstInvalidField instanceof HTMLElement && firstInvalidField.tagName !== "DIV") firstInvalidField.focus({ preventScroll: true })
      })
      return
    }
    setIsLoading(true)

    try {
      // El formulario representa hora civil argentina; se convierte explícitamente a UTC.
      const combinedDateTime = new Date(`${eventDate}T${eventTime}:00-03:00`).toISOString()

      let basePrice = 0
      if (eventType === "free") {
        basePrice = 0
      } else if (price.trim() !== "" && Number.isFinite(Number.parseFloat(price))) {
        // Conservamos el valor guardado aunque haya tipos de entrada.
        basePrice = Number.parseFloat(price)
      } else if (ticketTiers.length > 0) {
        const tierPrices = ticketTiers
          .map((tier) => Number.parseFloat(tier.base_price))
          .filter((tierPrice) => Number.isFinite(tierPrice) && tierPrice >= 0)
        basePrice = tierPrices.length > 0 ? Math.min(...tierPrices) : 0
      }

      const eventData = {
        title,
        description: description || null,
        audience_tags: audienceTags.slice(0, 3).map((tag) => tag.toLowerCase()),
        audience_keywords: audienceKeywords.trim(),
        event_date: combinedDateTime,
        venue: venues.find((option) => option.id === venueId)?.name || venue,
        venue_id: venueId || null,
        location_url: locationUrl || null,
        price: basePrice,
        door_ticket_price: doorTicketPrice.trim() ? Number.parseFloat(doorTicketPrice) : null,
        is_pay_what_you_want: eventType === "pwyw",
        // Solo tiene sentido si la entrada puede salir $0 (gratis o a la gorra).
        requires_approval: eventType !== "paid" && requiresApproval,
        total_tickets: Number.parseInt(totalTickets),
        available_tickets: event ? event.total_tickets : Number.parseInt(totalTickets),
        image_url: imageUrl || null,
        image_position_x: imagePosition.x,
        image_position_y: imagePosition.y,
        status: "active",
        organizer_id: userId,
        max_tickets_per_person: maxTicketsPerPerson ? Number.parseInt(maxTicketsPerPerson) : null,
        mercado_pago_link: mercadoPagoLink || null,
        payment_methods: paymentMethods,
        transfer_alias: transferAlias.trim() || null,
        transfer_account_holder: transferAccountHolder.trim() || null,
        sales_start_at: salesStartAt ? new Date(salesStartAt).toISOString() : null,
        sales_end_at: salesEndAt ? new Date(salesEndAt).toISOString() : null,
      }

      const tiersToSave = ticketTiers.map((tier, index) => ({
        name: tier.name,
        description: tier.description || null,
        base_price: Number.parseFloat(tier.base_price),
        quantity: Number.parseInt(tier.quantity),
        available_quantity: Number.parseInt(tier.quantity),
        sales_start_at: tier.sales_start_at ? new Date(tier.sales_start_at).toISOString() : null,
        sales_end_at: tier.sales_end_at ? new Date(tier.sales_end_at).toISOString() : null,
        promotion_type: tier.promotion_type,
        tier_order: index,
      }))

      const result = await saveEvent(eventData, tiersToSave, event?.id)

      if (!event && result.eventId) {
        setCreatedEventId(result.eventId)
        setIsLoading(false)
        toast({ title: "Evento creado", description: "Ya podés compartirlo." })
        return
      }

      toast({ title: "Éxito", description: "Evento actualizado correctamente" })
      router.push("/admin")
      router.refresh()
    } catch (error: unknown) {
      console.error("[v0] Error al guardar evento:", error)
      const message = error instanceof Error ? error.message : "Error al guardar el evento"
      setFormError(message)
      toast({ variant: "destructive", title: "No se pudo crear el evento", description: message })
      setIsLoading(false)
    }
  }

  const handleAddTier = () => {
    if (!tierFormData.name || !tierFormData.base_price || !tierFormData.quantity) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Por favor completa todos los campos requeridos del tipo de entrada",
      })
      return
    }

    setTicketTiers([...ticketTiers, { ...tierFormData }])
    setTierFormData({ name: "", description: "", base_price: "", quantity: "", sales_start_at: "", sales_end_at: "", promotion_type: "standard" })
    setShowTierForm(false)
  }

  const handleRemoveTier = (index: number) => {
    setTicketTiers(ticketTiers.filter((_, i) => i !== index))
  }

  if (createdEventId) {
    return (
      <EventCreatedShareCard
        eventId={createdEventId}
        eventTitle={title}
        onBackToPanel={() => router.push("/admin")}
      />
    )
  }

  return (
    <form noValidate onSubmit={handleSubmit} onWheelCapture={(event) => { if (event.target instanceof HTMLInputElement && event.target.type === "number") event.target.blur() }} className="relative space-y-6">
      {formError && <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">{formError}</div>}
      {isLoading && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-3 rounded-lg bg-background/80 backdrop-blur-sm">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-sm font-medium text-foreground">
            {event ? "Actualizando evento..." : "Creando evento..."}
          </p>
          <p className="text-xs text-muted-foreground">No cierres esta ventana.</p>
        </div>
      )}
      <Card>
        <CardHeader><CardTitle>Información básica</CardTitle><CardDescription>Nombre y descripción del evento.</CardDescription></CardHeader>
        <CardContent className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="title">Título del Evento *</Label>
        <Input
          id="title"
          type="text"
          placeholder="Concierto de Rock en Vivo"
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="description">Descripción</Label>
        <Textarea
          id="description"
          placeholder="Describe los detalles del evento..."
          rows={4}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          Podés usar Markdown: <code>**negrita**</code>, <code>*cursiva*</code>, listas y enlaces.
        </p>
      </div>

      <div className="space-y-4 rounded-xl border border-border/70 bg-muted/20 p-4">
        <div>
          <Label>Estilo del evento <span className="font-normal text-muted-foreground">(obligatorio: elegí al menos 3, hasta 3)</span></Label>
          <p className="mt-1 text-xs text-muted-foreground">Elegí los tres estilos que mejor describen el espectáculo{!event && ` (${audienceTags.length}/3 seleccionados)`}.</p>
        </div>
        <div id="audience-tags" className="flex flex-wrap gap-2" tabIndex={-1}>
          {audienceTagOptions.map((tag) => {
            const selected = audienceTags.includes(tag.toLowerCase())
            return <button key={tag} type="button" onClick={() => setAudienceTags((current) => selected ? current.filter((item) => item !== tag.toLowerCase()) : current.length < 3 ? [...current, tag.toLowerCase()] : current)} className={`rounded-full border px-3 py-1.5 text-sm transition-colors ${selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background hover:border-primary/60"}`} aria-pressed={selected}>{tag}</button>
          })}
        </div>
        <div className="space-y-2">
          <Label htmlFor="audienceKeywords">Palabras clave <span className="font-normal text-muted-foreground">(opcional)</span></Label>
          <Input id="audienceKeywords" value={audienceKeywords} onChange={(e) => setAudienceKeywords(e.target.value)} placeholder="baile, acústico, festival, familiar" />
          <p className="text-xs text-muted-foreground">Podés agregar palabras libres separadas por comas.</p>
        </div>
      </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Fecha y ubicación</CardTitle><CardDescription>Cuándo y dónde será el evento.</CardDescription></CardHeader>
        <CardContent className="space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-2">
          <Label htmlFor="eventDate">Fecha del evento *</Label>
          <Input id="eventDate" type="date" required min={new Date().toISOString().slice(0, 10)} value={eventDate} onChange={(e) => setEventDate(e.target.value)} className="h-11 cursor-pointer" />
          <p className="text-xs text-muted-foreground">Elegí la fecha desde el calendario.</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="eventTime">Hora de inicio *</Label>
          <Input
            id="eventTime"
            type="time"
            step={600}
            required
            value={eventTime || "00:00"}
            onChange={(e) => setEventTime(e.target.value)}
            className="h-11 cursor-pointer"
          />
          <p className="text-xs text-muted-foreground">Elegí la hora en formato de 24 horas. Los minutos avanzan de 10 en 10.</p>
        </div>

  <div className="md:col-span-2 rounded-lg border border-dashed p-4 space-y-3">
    <div><Label>Disponibilidad general de venta</Label><p className="text-xs text-muted-foreground">Opcional. Se interpreta en horario de Argentina.</p></div>
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div className="space-y-2"><Label htmlFor="salesStartAt">Desde</Label><Input id="salesStartAt" type="datetime-local" value={salesStartAt} onChange={(e) => setSalesStartAt(e.target.value)} /></div>
      <div className="space-y-2"><Label htmlFor="salesEndAt">Hasta</Label><Input id="salesEndAt" type="datetime-local" value={salesEndAt} onChange={(e) => setSalesEndAt(e.target.value)} /></div>
    </div>
  </div>
  
  <div className="space-y-2">
    <div className="flex items-center justify-between gap-2">
      <Label htmlFor="venue">Espacio *</Label>
      {!isSuperadmin && <VenueProposalDialog onProposed={(name) => setPendingVenueNames((names) => [name, ...names.filter((item) => item !== name)])} />}
    </div>
    {venues.length > 0 ? (
      <>
        <select id="venue" required value={venueId} onChange={(e) => { const nextId = e.target.value; setVenueId(nextId); setVenue(venues.find((option) => option.id === nextId)?.name || "") }} className="flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus:outline-none focus:ring-2 focus:ring-ring">
          <option value="">Elegí un espacio del catálogo</option>
          {venues.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
        {venueId && (() => {
          const selectedAddress = venues.find((option) => option.id === venueId)?.address
          return selectedAddress
            ? <p className="rounded-md bg-muted/60 px-3 py-2 text-sm"><span className="font-medium">Dirección:</span> {selectedAddress}</p>
            : <p className="text-xs text-amber-700">Este espacio no tiene dirección cargada. Sin eso, el mail de la entrada solo muestra el botón de Google Maps. {isSuperadmin ? <Link href="/superadmin#venues" className="font-medium underline underline-offset-2">Cargala en Superadmin → Espacios</Link> : "Pedile al equipo de Tekateka que la complete en Superadmin → Espacios."}</p>
        })()}
        <p className="text-xs text-muted-foreground">Usá siempre el espacio existente para mantener unificados los informes y las portadas.</p>
      </>
    ) : <Input id="venue" type="text" placeholder="Teatro Nacional" required value={venue} onChange={(e) => setVenue(e.target.value)} />}
    {!isSuperadmin && (pendingVenueNames.length > 0
      ? <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">Pendiente de aprobación de Tekateka: <strong>{pendingVenueNames.join(", ")}</strong>. Te avisamos por mail cuando esté disponible.</p>
      : <p className="text-xs text-muted-foreground">¿Tu espacio no está en la lista? Tocá <strong>Nuevo Espacio</strong>: queda sujeto a aprobación de Tekateka.</p>)}
  </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-2">
          <Label htmlFor="locationUrl">Ubicación en Google Maps (opcional)</Label>
          <Input id="locationUrl" type="url" placeholder="https://maps.google.com/..." value={locationUrl} onChange={(e) => setLocationUrl(e.target.value)} />
          <p className="text-xs text-muted-foreground">Pegá el enlace para que los asistentes puedan abrir el mapa. No reemplaza la dirección escrita del espacio, que es la que aparece en los mails.</p>
        </div>
      </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-col items-start justify-between gap-4 sm:flex-row">
          <div>
            <CardTitle>Precios y entradas</CardTitle>
            <CardDescription>Definí el precio, cupos y tipos de entrada.</CardDescription>
          </div>
          {ticketSettingsHref && (
            <Button variant="outline" asChild className="w-full shrink-0 sm:w-auto">
              <Link href={ticketSettingsHref}>
                <Settings className="mr-2 h-4 w-4" />
                Tipos de entrada
              </Link>
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-2">
          <Label>Tipo de Evento *</Label>
          <div className="grid grid-cols-3 gap-2">
            <Button
              type="button"
              variant={eventType === "paid" ? "default" : "outline"}
              onClick={() => setEventType("paid")}
              className="w-full"
            >
              Pago
            </Button>
            <Button
              type="button"
              variant={eventType === "free" ? "default" : "outline"}
              onClick={() => {
                setEventType("free")
                setPrice("0")
              }}
              className="w-full"
            >
              Gratis
            </Button>
            <Button
              type="button"
              variant={eventType === "pwyw" ? "default" : "outline"}
              onClick={() => setEventType("pwyw")}
              className="w-full"
            >
              A la gorra
            </Button>
          </div>
        </div>

        {eventType !== "free" && (
          <div className="space-y-2">
            <Label htmlFor="price" className={priceDefinedByTiers ? "text-muted-foreground" : undefined}>
              {eventType === "pwyw" ? "Precio sugerido ($)" : "Precio ($)"}
              {!priceDefinedByTiers ? " *" : ""}
            </Label>
            <Input
              id="price"
              type="number"
              step="0.01"
              min="0"
              placeholder="25.00"
              required={eventType === "paid" && !priceDefinedByTiers}
              disabled={priceDefinedByTiers}
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
            {priceDefinedByTiers ? (
              <p className="text-xs text-muted-foreground">
                El precio lo definen los tipos de entrada.
                {ticketTiers.length > 0
                  ? ` El más bajo es ${formatCurrency(Math.min(...ticketTiers.map((tier) => Number.parseFloat(tier.base_price))))}.`
                  : ""}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">Si agregás tipos de entrada abajo, este precio no se usará.</p>
            )}
          </div>
        )}

  <div className="space-y-2">
  <Label htmlFor="door-ticket-price">Precio en puerta ($)</Label>
  <Input id="door-ticket-price" type="number" min="0" step="0.01" value={doorTicketPrice} onChange={(event) => setDoorTicketPrice(event.target.value)} placeholder="Se precarga en el link de acceso" />
  <p className="text-xs text-muted-foreground">Queda guardado para que quien esté en la puerta no tenga que cargarlo cada vez.</p>
  </div>

      </div>

      {eventType !== "paid" && (
        <div className="flex items-start justify-between gap-4 rounded-lg border p-4">
          <div className="space-y-1">
            <Label htmlFor="requires-approval">Requiere aprobación del organizador</Label>
            <p className="text-xs text-muted-foreground">
              {requiresApproval
                ? "Cada pedido queda como solicitud pendiente hasta que lo apruebes o rechaces desde Entradas. Mientras tanto ocupa un lugar del cupo."
                : "Apagado: la entrada gratis se confirma sola y le llega el QR al instante."}
              {eventType === "pwyw" ? " En «a la gorra» solo aplica cuando el comprador elige no pagar nada; si paga algo, seguís confirmando el pago como siempre." : ""}
            </p>
          </div>
          <Switch id="requires-approval" checked={requiresApproval} onCheckedChange={setRequiresApproval} />
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="totalTickets">Total de Entradas *</Label>
        <Input
          id="totalTickets"
          type="number"
          min="1"
          placeholder="500"
          required
          value={totalTickets}
          onChange={(e) => setTotalTickets(e.target.value)}
        />
        {event && (
          <p className="text-xs text-muted-foreground">
            Podés aumentarlo o reducirlo hasta la cantidad de entradas todavía disponibles.
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="maxTicketsPerPerson">Límite de Entradas por Persona (opcional)</Label>
        <Input
          id="maxTicketsPerPerson"
          type="number"
          min="1"
          placeholder="10"
          value={maxTicketsPerPerson}
          onChange={(e) => setMaxTicketsPerPerson(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          Cantidad máxima de entradas que puede comprar una persona. Dejar vacío para sin límite.
        </p>
      </div>

      <div className="space-y-3 rounded-lg border p-4">
        <div><Label>Métodos de pago habilitados</Label><p className="text-xs text-muted-foreground">Elegí cómo pueden pagar las entradas.</p></div>
        <label className={`flex items-center gap-2 text-sm ${!isSuperadmin ? "cursor-not-allowed text-muted-foreground" : ""}`}><input type="checkbox" disabled={!isSuperadmin} checked={isSuperadmin && paymentMethods.includes("mercado_pago")} onChange={(e) => setPaymentMethods((current) => e.target.checked ? [...new Set([...current, "mercado_pago"])] : current.filter((method) => method !== "mercado_pago"))} /> Mercado Pago {!isSuperadmin && <span className="text-xs">(en pruebas)</span>}</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={paymentMethods.includes("transfer")} onChange={(e) => setPaymentMethods((current) => e.target.checked ? [...new Set([...current, "transfer"])] : current.filter((method) => method !== "transfer"))} /> Transferencia bancaria</label>
        {paymentMethods.includes("transfer") && <div className="grid gap-3 sm:grid-cols-2"><div className="space-y-2"><Label htmlFor="transferAlias">Alias</Label><Input id="transferAlias" value={transferAlias} onChange={(e) => setTransferAlias(e.target.value)} placeholder="mi.alias" /></div><div className="space-y-2"><Label htmlFor="transferAccountHolder">Cuenta a nombre de</Label><Input id="transferAccountHolder" value={transferAccountHolder} onChange={(e) => setTransferAccountHolder(e.target.value)} placeholder="Nombre y apellido" /></div></div>}
      </div>

      <div className="space-y-2">
        <Label htmlFor="mercadoPagoLink">Link de Pago - Mercado Pago (opcional)</Label>
        <Input
          id="mercadoPagoLink"
          type="url"
          placeholder="https://pay.mercadopago.com/..."
          value={mercadoPagoLink}
          onChange={(e) => setMercadoPagoLink(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          Proporciona el link de pago de Mercado Pago para que los compradores paguen las entradas.
        </p>
        {mercadoPagoLink.trim() && (
          <p role="status" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            Importante: Mercado Pago no informará automáticamente a esta app sobre los pagos realizados con este link. El organizador deberá revisar el pago y confirmar manualmente cada entrada.
          </p>
        )}
      </div>

      {!event && (
        <div className="space-y-4 border-t pt-6">
          <div className="flex justify-between items-center">
            <div>
              <h3 className="text-lg font-semibold">Tipos de Entrada (opcional)</h3>
              <p className="text-sm text-muted-foreground">
                {ticketTiers.length > 0
                  ? "Los tipos de entrada reemplazan el precio base del evento"
                  : "Configura diferentes tipos de entradas con distintos precios"}
              </p>
            </div>
            <Button type="button" onClick={() => setShowTierForm(!showTierForm)} size="sm" variant="outline">
              <Plus className="h-4 w-4 mr-2" />
              Agregar Tipo
            </Button>
          </div>

          {showTierForm && (
            <Card className="p-4 bg-muted/50">
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="tier-name">Nombre del Tipo *</Label>
                  <Input
                    id="tier-name"
                    placeholder="Early Bird, General, VIP, etc."
                    value={tierFormData.name}
                    onChange={(e) => setTierFormData({ ...tierFormData, name: e.target.value })}
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="tier-description">Descripción</Label>
                  <Input
                    id="tier-description"
                    placeholder="Descripción del tipo de entrada"
                    value={tierFormData.description}
                    onChange={(e) => setTierFormData({ ...tierFormData, description: e.target.value })}
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="tier-promotion-type">Modalidad</Label>
                  <select
                    id="tier-promotion-type"
                    value={tierFormData.promotion_type}
                    onChange={(e) => setTierFormData({ ...tierFormData, promotion_type: e.target.value as "standard" | "2x1" })}
                    className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                  >
                    <option value="standard">Entrada individual</option>
                    <option value="2x1">2x1 (crea 2 entradas)</option>
                  </select>
                  {tierFormData.promotion_type === "2x1" && <p className="text-xs text-muted-foreground">El precio ingresado es el total de las 2 entradas.</p>}
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="tier-price">Precio ($) *</Label>
                    <Input
                      id="tier-price"
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="50.00"
                      value={tierFormData.base_price}
                      onChange={(e) => setTierFormData({ ...tierFormData, base_price: e.target.value })}
                    />
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="tier-quantity">Cantidad *</Label>
                    <Input
                      id="tier-quantity"
                      type="number"
                      min="1"
                      placeholder="100"
                      value={tierFormData.quantity}
                      onChange={(e) => setTierFormData({ ...tierFormData, quantity: e.target.value })}
                    />
                  </div>
  </div>
  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
    <div className="space-y-2"><Label htmlFor="tier-sales-start">Venta desde</Label><Input id="tier-sales-start" type="datetime-local" value={tierFormData.sales_start_at} onChange={(e) => setTierFormData({ ...tierFormData, sales_start_at: e.target.value })} /></div>
    <div className="space-y-2"><Label htmlFor="tier-sales-end">Venta hasta</Label><Input id="tier-sales-end" type="datetime-local" value={tierFormData.sales_end_at} onChange={(e) => setTierFormData({ ...tierFormData, sales_end_at: e.target.value })} /></div>
  </div>
  
  <div className="flex gap-2">
  <Button type="button" onClick={handleAddTier} size="sm">
                    Agregar
                  </Button>
                  <Button type="button" variant="outline" onClick={() => setShowTierForm(false)} size="sm">
                    Cancelar
                  </Button>
                </div>
              </div>
            </Card>
          )}

          {ticketTiers.length > 0 && (
            <div className="space-y-2">
              {ticketTiers.map((tier, index) => (
                <Card key={index} className="p-4 flex items-center justify-between">
                  <div>
                    <h4 className="font-semibold">{tier.name}</h4>
                    {tier.description && <p className="text-sm text-muted-foreground">{tier.description}</p>}
                    <p className="text-sm">
                      {formatCurrency(Number.parseFloat(tier.base_price))} - {tier.quantity} disponibles
                      {tier.promotion_type === "2x1" && <span className="ml-2 font-medium text-primary">2x1</span>}
                    </p>
                  </div>
                  <Button type="button" variant="destructive" size="icon" onClick={() => handleRemoveTier(index)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Imagen del evento</CardTitle><CardDescription>Usá una imagen horizontal para la portada.</CardDescription></CardHeader>
        <CardContent>
      <div className="space-y-2">
        <Label>Imagen del Evento *</Label>
        <div className="mt-2">
          {imagePreview ? (
            <div className="relative">
              <div
                className={`relative h-64 w-full overflow-hidden rounded-lg border-2 border-border ${isEditingImage ? "cursor-crosshair touch-none" : "cursor-default"}`}
                onPointerDown={handleImagePointerDown}
                onDragStart={(event) => event.preventDefault()}
                title={isEditingImage ? "Hacé clic o tocá la parte de la imagen que querés mostrar" : "Vista previa de la imagen"}
              >
                <img
                  src={imagePreview || "/placeholder.svg"}
                  alt="Preview del encuadre"
                  draggable={false}
                  className="pointer-events-none h-full w-full object-cover"
                  style={{ objectPosition: `${imagePosition.x}% ${imagePosition.y}%` }}
                />
                {isEditingImage && (
                  <div className="pointer-events-none absolute inset-0 flex items-end justify-center bg-gradient-to-t from-black/55 to-transparent p-3 text-center text-xs font-medium text-white">
                    Tocá la imagen para elegir el encuadre
                  </div>
                )}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button type="button" variant={isEditingImage ? "secondary" : "outline"} onClick={() => setIsEditingImage((editing) => !editing)}>
                  {isEditingImage ? "Listo" : "Editar encuadre"}
                </Button>
                {!isEditingImage && <span className="text-xs text-muted-foreground">La imagen está en modo vista previa.</span>}
              </div>
              <Button
                type="button"
                variant="destructive"
                size="icon"
                className="absolute top-2 right-2"
                onClick={handleRemoveImage}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          ) : (
            <div className="border-2 border-dashed border-border rounded-lg p-8 text-center">
              <ImageIcon className="mx-auto h-12 w-12 text-muted-foreground" />
              <div className="mt-4">
                <Label
                  htmlFor="image-upload"
                  className="cursor-pointer text-primary hover:text-primary/80 inline-flex items-center"
                >
                  <Upload className="h-4 w-4 mr-2" />
                  Seleccionar imagen
                </Label>
                <Input
                  id="image-upload"
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handleImageUpload}
                  disabled={isUploading}
                />
              </div>
              <div className="mt-4 rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
                <p className="font-semibold text-foreground">Cómo preparar la imagen</p>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  <li>Horizontal, proporción 16:9.</li>
                  <li>Mínimo 1200 × 675 px.</li>
                  <li>JPG, PNG o WebP, hasta 500 KB.</li>
                  <li>La Home la mostrará recortada dentro de una tarjeta horizontal.</li>
                </ul>
              </div>
            </div>
          )}
          {isUploading && (
            <div className="flex items-center justify-center mt-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
              Subiendo imagen...
            </div>
          )}
        </div>
      </div>
        </CardContent>
      </Card>

      <div className="flex gap-3">
        <Button type="submit" disabled={isLoading || isUploading}>
          {isLoading ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Guardando...
            </>
          ) : event ? (
            "Actualizar Evento"
          ) : (
            "Crear Evento"
          )}
        </Button>
        <Button type="button" variant="outline" onClick={() => router.back()}>
          Cancelar
        </Button>
      </div>
    </form>
  )
}
