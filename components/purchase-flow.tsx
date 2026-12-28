"use client"

import type React from "react"

import { useCallback, useState, useEffect } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { createClient } from "@/lib/supabase/client"
import Link from "next/link"
import { Loader2, Upload, CheckCircle2, AlertCircle, Copy, Check, Minus, Plus } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { createTicket } from "@/app/actions/create-ticket"
import { validatePromotion as validatePromotionServer } from "@/app/actions/validate-promotion"
import { clearPromoUsedOnDevice, markPromoUsedOnDevice, PROMO_USED_DEVICE_MESSAGE, wasPromoUsedOnDevice } from "@/lib/promo-device-usage"
import { updateTicketReceipt } from "@/app/actions/update-ticket-receipt"
import { findPendingPurchase, type PendingPurchase } from "@/app/actions/find-pending-purchase"
import { formatCurrency } from "@/lib/format"
import { handleNetworkError } from "@/lib/network-error-handler"
import { prepareReceiptFile, readUploadError } from "@/lib/prepare-receipt"
import { RECEIPT_ACCEPT, RECEIPT_FORMATS_HINT } from "@/lib/receipt-files"
import { TICKET_TERMS_VERSION } from "@/lib/legal"

interface TicketTier {
  id: string
  name: string
  base_price: number
  available_quantity: number
  promotion_type?: "standard" | "2x1"
  sales_start_at?: string | null
  sales_end_at?: string | null
}

interface PurchaseFlowProps {
  eventId: string
  eventTitle: string
  eventPrice: number
  paymentInstructions?: string
  transferAlias?: string | null
  transferAccountHolder?: string | null
  paymentMethods?: string[] | null
  mercadoPagoLink?: string | null
  platformFeePercent?: number
  mercadoPagoEnabled?: boolean
  isFree?: boolean
  isPwyw?: boolean
  isLoggedIn?: boolean
  requiresApproval?: boolean
}


function AttendeeNameHint({ isLoggedIn, className }: { isLoggedIn: boolean; className?: string }) {
  return isLoggedIn ? (
    <p className={className}>
      Después podés ponerle nombre a cada entrada desde{" "}
      <Link href="/my-tickets" className="font-medium underline underline-offset-2">Mis entradas</Link>.
    </p>
  ) : (
    <p className={className}>
      Para ponerle nombre a cada entrada,{" "}
      <Link href="/auth/sign-up" className="font-medium underline underline-offset-2">creá tu cuenta con este email</Link>
      {" "}y entrá a Mis entradas.
    </p>
  )
}

type Step = "tiers" | "form" | "review" | "payment" | "receipt" | "success"
type PaymentMethod = "mercado_pago" | "external_link" | "transfer"

export function PurchaseFlow({
  eventId,
  eventTitle,
  eventPrice,
  paymentInstructions,
  transferAlias,
  transferAccountHolder,
  paymentMethods,
  mercadoPagoLink,
  platformFeePercent = 8,
  mercadoPagoEnabled = false,
  isFree = false,
  isPwyw: isPwywEvent = false,
  isLoggedIn = false,
  requiresApproval = false,
}: PurchaseFlowProps) {
  const [step, setStep] = useState<Step>("form")
  const [ticketId, setTicketId] = useState<string | null>(null)
  const [awaitingApproval, setAwaitingApproval] = useState(false)
  const [ticketIds, setTicketIds] = useState<string[]>([])
  const [tiers, setTiers] = useState<TicketTier[]>([])
  const [tierSalesNotStarted, setTierSalesNotStarted] = useState(false)
  const [selectedTierId, setSelectedTierId] = useState<string | null>(null)

  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [phone, setPhone] = useState("")
  const [termsAccepted, setTermsAccepted] = useState(true)
  const [promotionCode, setPromotionCode] = useState("")
  const [quantity, setQuantity] = useState(1)
  const [maxTicketsPerPerson, setMaxTicketsPerPerson] = useState<number | null>(null)

  const [receiptFile, setReceiptFile] = useState<File | null>(null)
  const [receiptNotes, setReceiptNotes] = useState("")
  const [uploading, setUploading] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [finalPrice, setFinalPrice] = useState(eventPrice)
  const [discountApplied, setDiscountApplied] = useState(false)
  const [promotionType, setPromotionType] = useState<string | null>(null)
  // Con un código de precio fijo el precio lo define el código, aunque el evento sea "a voluntad".
  const isPwyw = isPwywEvent && promotionType !== "fixed_price"
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null)
  const [paymentNotice, setPaymentNotice] = useState<string | null>(null)
  const [pendingPurchase, setPendingPurchase] = useState<PendingPurchase | null>(null)
  const [copiedAlias, setCopiedAlias] = useState(false)
  const configuredPaymentMethods = paymentMethods?.length ? paymentMethods : [mercadoPagoLink ? "external_link" : "mercado_pago"]
  const availablePaymentMethods = configuredPaymentMethods.filter((method) => mercadoPagoEnabled || !["mercado_pago", "external_link"].includes(method))
  const defaultPaymentMethod: PaymentMethod = availablePaymentMethods.includes("transfer") ? "transfer" : (availablePaymentMethods[0] as PaymentMethod) || "transfer"
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(defaultPaymentMethod)
  const [customPrice, setCustomPrice] = useState(eventPrice.toString())
  const [supabase] = useState(() => createClient())

  const fetchTiers = useCallback(async () => {
    try {
      const { data, error: fetchError } = await supabase
        .from("ticket_tiers")
        .select("id, name, base_price, available_quantity, promotion_type, sales_start_at, sales_end_at")
        .eq("event_id", eventId)
        .order("tier_order", { ascending: true })

      if (fetchError) throw fetchError
      const now = Date.now()
      const availableTiers = (data || []).filter((tier) => {
        const startsAt = tier.sales_start_at ? new Date(tier.sales_start_at).getTime() : null
        const endsAt = tier.sales_end_at ? new Date(tier.sales_end_at).getTime() : null
        return (!startsAt || now >= startsAt) && (!endsAt || now < endsAt)
      })
      setTiers(availableTiers)
      setTierSalesNotStarted(Boolean(data?.length && availableTiers.length === 0))
      if (availableTiers.length > 0) {
        setStep("tiers")
        setSelectedTierId(availableTiers[0].id)
        setFinalPrice(availableTiers[0].base_price)
      } else if (!data?.length) {
        setFinalPrice(eventPrice)
      }
    } catch (error) {
      console.error("[v0] Error fetching tiers:", error)
      setTiers([])
      setTierSalesNotStarted(false)
      setFinalPrice(eventPrice)
    }
  }, [eventId, eventPrice, supabase])

  const fetchEventMaxTickets = useCallback(async () => {
    try {
      const { data, error: fetchError } = await supabase
        .from("events")
        .select("max_tickets_per_person")
        .eq("id", eventId)
        .single()

      if (fetchError) throw fetchError
      setMaxTicketsPerPerson(data?.max_tickets_per_person || null)
    } catch (error) {
      console.error("[v0] Error fetching max tickets:", error)
    }
  }, [eventId, supabase])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const payment = params.get("payment")
    // Checkout Pro agrega payment_id / collection_id / external_reference al volver.
    const paymentId = params.get("payment_id") || params.get("collection_id")
    const externalReference = params.get("external_reference")

    queueMicrotask(() => {
      void fetchTiers()
      void fetchEventMaxTickets()
      if (payment === "success") {
        setPaymentNotice("Pago recibido. Estamos confirmando tu compra; podés seguir el estado en Mis entradas.")
        setStep("success")
        if (paymentId && externalReference) {
          void fetch("/api/mercadopago/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ paymentId, externalReference }),
          })
            .then(async (response) => {
              if (!response.ok) return
              const result = await response.json().catch(() => null)
              if (result?.status === "approved") {
                setPaymentNotice("Pago confirmado. Te enviamos las entradas por email.")
              } else if (result?.status === "pending") {
                setPaymentNotice("El pago quedó pendiente. Consultá el estado actualizado en Mis entradas.")
              }
            })
            .catch(() => undefined)
        }
      } else if (payment === "pending") {
        setPaymentNotice("El pago quedó pendiente. Consultá el estado actualizado en Mis entradas.")
        setStep("success")
      } else if (payment === "failure") {
        setPaymentNotice("El pago no se completó. Podés volver e intentarlo nuevamente.")
      }
    })
  }, [eventId, fetchEventMaxTickets, fetchTiers])

  const validatePromotion = async () => {
    const selectedTier = tiers.find((t) => t.id === selectedTierId)
    const basePrice = selectedTier?.base_price || eventPrice
    if (!promotionCode.trim()) {
      setError(null)
      setDiscountApplied(false)
      setPromotionType(null)
      setQuantity(1)
      setFinalPrice(basePrice)
      return
    }

    try {
      const result = await validatePromotionServer(eventId, promotionCode, basePrice, email)
      if (!result.isValid) {
        setError(result.error || "Código de promoción inválido o expirado")
        setDiscountApplied(false)
        setPromotionType(null)
        setFinalPrice(basePrice)
        return
      }
      if (wasPromoUsedOnDevice(eventId, promotionCode) && !result.allowedAfterCancel) {
        setError(PROMO_USED_DEVICE_MESSAGE)
        setDiscountApplied(false)
        setPromotionType(null)
        setFinalPrice(basePrice)
        return
      }
      if (wasPromoUsedOnDevice(eventId, promotionCode)) {
        clearPromoUsedOnDevice(eventId, promotionCode)
      }

      const nextPromotionType = result.promotionType ?? null
      setFinalPrice(result.finalPrice)
      setPromotionType(nextPromotionType)
      setQuantity(nextPromotionType === "2x1" ? 2 : 1)
      setDiscountApplied(true)
      setError(null)
    } catch (error) {
      console.error("[v0] Error validating promotion:", error)
      setError("Error al validar el código de promoción")
    }
  }

  const handleTierSelection = async (tierId: string) => {
    setSelectedTierId(tierId)
    const selectedTier = tiers.find((t) => t.id === tierId)
    if (selectedTier) {
      const isTwoForOne = selectedTier.promotion_type === "2x1"
      setFinalPrice(isTwoForOne ? selectedTier.base_price / 2 : selectedTier.base_price)
      setPromotionType(isTwoForOne ? "2x1" : null)
      setQuantity(isTwoForOne ? 2 : 1)
      if (promotionCode) {
        await validatePromotion()
      }
    }
    setStep("form")
  }

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!termsAccepted) {
      setError("Tenés que aceptar los términos y condiciones para continuar")
      return
    }
    setError(null)
    setStep("review")
  }

  const handlePurchaseSubmit = async (forceNew = false) => {
    setIsLoading(true)
    setError(null)

    try {
      if (!forceNew) {
        const existingPurchase = await findPendingPurchase(eventId, email)
        if (existingPurchase) {
          setPendingPurchase(existingPurchase)
          return
        }
      }

      let priceToUse = 0

      if (isFree || (discountApplied && finalPrice === 0)) {
        priceToUse = 0
      } else if (isPwyw) {
        priceToUse = Number.parseFloat(customPrice) || 0
      } else {
        priceToUse = finalPrice
      }

      const sharedPaymentResumeToken = `${crypto.randomUUID()}${crypto.randomUUID().replaceAll("-", "")}`
      const purchaseGroupId = crypto.randomUUID()
      const createdTicketIds: string[] = []
      let approvalRequested = false

      for (let i = 0; i < quantity; i++) {
        const qrCode = `TICKET-${Date.now()}-${Math.random().toString(36).substring(7).toUpperCase()}`

        const ticketData = {
          event_id: eventId,
          tier_id: selectedTierId,
          buyer_name: name,
          buyer_email: email,
          buyer_phone: phone.trim() || null,
          qr_code: qrCode,
          promotion_code: promotionCode || undefined,
          final_price: priceToUse,
          payment_method: (priceToUse === 0 ? "free" : paymentMethod) as
            | "mercado_pago"
            | "external_link"
            | "transfer"
            | "free",
          marketing_consent: true,
          terms_accepted: termsAccepted,
          terms_version: TICKET_TERMS_VERSION,
          // Solo se envía un único email consolidado por compra, no uno por entrada.
          sendEmail: i === quantity - 1,
          ticketQuantity: quantity,
          purchaseItemIndex: i,
          paymentResumeToken: sharedPaymentResumeToken,
          purchaseGroupId,
        }

        const ticket = await createTicket(ticketData)
        if (!createdTicketIds.includes(ticket.id)) createdTicketIds.push(ticket.id)
        if ("awaiting_approval" in ticket && ticket.awaiting_approval) approvalRequested = true
      }

      setTicketId(createdTicketIds[0]) // Guardamos el primer ID para referencia
      setTicketIds(createdTicketIds) // Guardamos todos los IDs de la compra (para el comprobante)
      if (promotionCode) markPromoUsedOnDevice(eventId, promotionCode)

      if (priceToUse === 0) {
        setAwaitingApproval(approvalRequested)
        setStep("success")
      } else if (paymentMethod === "transfer") {
        setCheckoutUrl(null)
        setStep("receipt")
      } else if (mercadoPagoLink) {
        setCheckoutUrl(null)
        setStep("payment")
      } else {
  const checkoutResponse = await fetch("/api/mercadopago/checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticketIds: createdTicketIds }) })
  const checkoutData = await checkoutResponse.json()
  if (!checkoutResponse.ok) throw new Error(checkoutData.error || "No se pudo iniciar el pago")
  setCheckoutUrl(checkoutData.initPoint)
  setStep("payment")
  }
    } catch (error: unknown) {
      console.error("[v0] Error al crear reserva:", error)
      const { toast } = await import("@/hooks/use-toast")
      toast({
        variant: "destructive",
        title: "Error",
        description:
          error instanceof Error ? error.message : "Error al procesar la reserva. Por favor, intenta nuevamente.",
      })
      setError(error instanceof Error ? error.message : "Error al procesar la reserva")
    } finally {
      setIsLoading(false)
    }
  }

  const handleContinuePendingPurchase = async () => {
    if (!pendingPurchase) return
    setIsLoading(true)
    setError(null)
    try {
      setTicketIds(pendingPurchase.ticketIds)
      setTicketId(pendingPurchase.ticketIds[0] || null)
      setPaymentMethod(pendingPurchase.paymentMethod as PaymentMethod)
      setFinalPrice(pendingPurchase.total / Math.max(1, pendingPurchase.quantity))
      setPendingPurchase(null)

      if (pendingPurchase.paymentMethod === "transfer") {
        setStep("receipt")
        return
      }
      if (pendingPurchase.paymentMethod === "external_link") {
        setCheckoutUrl(null)
        setStep("payment")
        return
      }
      if (pendingPurchase.paymentMethod === "mercado_pago") {
        const response = await fetch("/api/mercadopago/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ticketIds: pendingPurchase.ticketIds }),
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || "No se pudo continuar el pago")
        setCheckoutUrl(result.initPoint)
        setStep("payment")
        return
      }
      setStep("success")
    } catch (error) {
      setError(error instanceof Error ? error.message : "No se pudo recuperar la compra pendiente")
    } finally {
      setIsLoading(false)
    }
  }

  const handleReceiptUpload = async (e: React.FormEvent) => {
    e.preventDefault()
    const idsToUpdate = ticketIds.length > 0 ? ticketIds : ticketId ? [ticketId] : []
    if (!receiptFile || idsToUpdate.length === 0) return

    setUploading(true)
    setError(null)

    try {
      const prepared = await prepareReceiptFile(receiptFile)
      if (!prepared.ok) throw new Error(prepared.error)
      const formData = new FormData()
      formData.append("file", prepared.file)
      formData.append("purpose", "receipt")

      console.log("[v0] Subiendo comprobante optimizado...")

      const uploadResponse = await fetch("/api/upload", {
        method: "POST",
        body: formData,
      }).catch((err) => {
        handleNetworkError(err)
        throw err
      })

      if (!uploadResponse.ok) throw new Error(await readUploadError(uploadResponse, "No se pudo subir el comprobante"))

      const { url } = (await uploadResponse.json()) as { url?: string }
      if (!url) throw new Error("La subida no devolvió el link del comprobante. Probá de nuevo.")
      // Un mismo comprobante corresponde a toda la compra: se aplica a todas las entradas.
      await Promise.all(idsToUpdate.map((id) => updateTicketReceipt(id, url, receiptNotes || undefined)))

      console.log("[v0] Tickets actualizados con comprobante:", idsToUpdate)
      setStep("success")
    } catch (error: unknown) {
      console.error("[v0] Error al subir comprobante:", error)
      if (!(error instanceof TypeError)) {
        setError(error instanceof Error && error.message === "STORAGE_UPLOAD_UNAVAILABLE" ? "STORAGE_UPLOAD_UNAVAILABLE" : error instanceof Error ? error.message : "Error al subir comprobante")
      }
    } finally {
      setUploading(false)
    }
  }

  if (pendingPurchase) {
    return (
      <div className="space-y-4 rounded-lg border bg-muted/30 p-5">
        <div>
          <h3 className="font-semibold">Tenés una compra pendiente</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Encontramos {pendingPurchase.quantity === 1 ? "una entrada pendiente" : `${pendingPurchase.quantity} entradas pendientes`} para este evento con este email. ¿Querés continuarla o iniciar una compra nueva?
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" onClick={handleContinuePendingPurchase} disabled={isLoading}>
            {isLoading ? "Cargando..." : "Continuar compra pendiente"}
          </Button>
          <Button type="button" variant="outline" onClick={() => { setPendingPurchase(null); void handlePurchaseSubmit(true) }} disabled={isLoading}>
            Iniciar compra nueva
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">La compra pendiente seguirá disponible desde el enlace que recibiste por email. Si iniciás una compra nueva, recibirás otro correo con un enlace y una reserva diferente.</p>
      </div>
    )
  }

  if (step === "tiers" && (tiers.length > 0 || tierSalesNotStarted)) {
    return (
      <div className="space-y-4">
        <div>
          <h3 className="font-semibold mb-3">Selecciona el tipo de entrada</h3>
          {tierSalesNotStarted ? <p className="rounded-lg border border-primary/20 bg-primary/5 p-4 text-sm text-muted-foreground">La venta de los tipos de entrada todavía no comenzó.</p> : <div className="grid gap-3">
            {tiers.map((tier) => (
              <Button
                key={tier.id}
                variant={selectedTierId === tier.id ? "default" : "outline"}
                className="justify-between p-4 h-auto"
                onClick={() => handleTierSelection(tier.id)}
                disabled={tier.available_quantity === 0}
              >
                <div className="text-left">
                  <div className="font-medium">{tier.name}</div>
                  <div className="text-xs opacity-70">{tier.available_quantity} disponibles</div>
                </div>
                <div className="font-semibold">{formatCurrency(tier.base_price)}</div>
              </Button>
            ))}
          </div>}
        </div>
      </div>
    )
  }

  if (step === "form") {
    const effectiveMaxTickets = maxTicketsPerPerson ? Math.min(maxTicketsPerPerson, 10) : 10

    return (
      <form onSubmit={handleFormSubmit} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="name">Nombre Completo</Label>
          <Input
            id="name"
            type="text"
            placeholder="Juan Pérez"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

          <div className="space-y-2">
            <Label htmlFor="phone">Teléfono <span className="text-muted-foreground">(opcional)</span></Label>
            <Input
              id="phone"
              type="tel"
              autoComplete="tel"
              placeholder="Ej: 11 1234 5678"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">Solo lo usaremos si necesitamos contactarte por una urgencia del evento.</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            type="email"
            placeholder="tu@email.com"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>

        <div className="flex items-center gap-2">
          <input
            id="ticket-terms"
            type="checkbox"
            required
            checked={termsAccepted}
            onChange={(event) => setTermsAccepted(event.target.checked)}
            className="h-4 w-4 shrink-0 accent-primary"
          />
          <Label htmlFor="ticket-terms" className="text-xs font-normal leading-5">
            Acepto los <Link href="/terminos-y-condiciones" target="_blank" className="font-medium underline">términos y condiciones</Link> y recibir novedades y promociones.
          </Label>
        </div>

        <div className="space-y-2">
          <Label htmlFor="quantity">Cantidad de Entradas</Label>
          {(() => {
            const stepperDisabled = promotionType !== null
            return (
              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-11 w-11 shrink-0 rounded-full bg-transparent"
                  disabled={stepperDisabled || quantity <= 1}
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  aria-label="Quitar una entrada"
                >
                  <Minus className="h-4 w-4" />
                </Button>
                <Input
                  id="quantity"
                  type="number"
                  inputMode="numeric"
                  min="1"
                  max={effectiveMaxTickets}
                  required
                  value={quantity}
                  disabled={stepperDisabled}
                  onChange={(e) =>
                    setQuantity(Math.max(1, Math.min(effectiveMaxTickets, Number.parseInt(e.target.value) || 1)))
                  }
                  className="h-11 flex-1 text-center text-lg font-semibold"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-11 w-11 shrink-0 rounded-full bg-transparent"
                  disabled={stepperDisabled || quantity >= effectiveMaxTickets}
                  onClick={() => setQuantity((q) => Math.min(effectiveMaxTickets, q + 1))}
                  aria-label="Agregar una entrada"
                >
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
            )
          })()}
          <p className="text-xs text-muted-foreground">
  {promotionType === "2x1"
  ? "Este tipo de entrada incluye 2 entradas por el valor indicado"
  : discountApplied
  ? "Este código permite obtener 1 sola entrada"
  : maxTicketsPerPerson
  ? `Máximo ${effectiveMaxTickets} entradas por persona para este evento`
  : "Máximo 10 entradas por compra"}
          </p>
          {quantity > 1 && (
            <AttendeeNameHint isLoggedIn={isLoggedIn} className="text-xs text-muted-foreground" />
          )}
        </div>

        {isPwyw && (
          <div className="space-y-2">
            <Label htmlFor="custom-price">��Cuánto querés aportar? (opcional)</Label>
            <Input
              id="custom-price"
              type="number"
              step="0.01"
              min="0"
              placeholder="0.00"
              value={customPrice}
              onChange={(e) => setCustomPrice(e.target.value)}
            />
          </div>
        )}

        {!isFree && (
          <div className="space-y-2">
            <Label htmlFor="promo-code">Código de Promoción (opcional)</Label>
            <div className="flex gap-2">
              <Input
                id="promo-code"
                type="text"
                placeholder="Ingresa tu código"
                value={promotionCode}
                onChange={(e) => setPromotionCode(e.target.value.toUpperCase())}
              />
              <Button type="button" variant="outline" onClick={validatePromotion}>
                Aplicar
              </Button>
            </div>
          </div>
        )}

        {discountApplied && (
          <Alert className="bg-green-50 border-green-200">
            <AlertCircle className="h-4 w-4 text-green-600" />
            <AlertDescription className="text-green-800">
              {promotionType === "fixed_price"
                ? `¡Código aplicado! Precio con código: ${formatCurrency(finalPrice)} por entrada`
                : `¡Código aplicado! Precio con descuento: ${formatCurrency(finalPrice)}`}
            </AlertDescription>
          </Alert>
        )}

        {error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error === "STORAGE_UPLOAD_UNAVAILABLE" ? <>Disculpa las molestias ocasionadas. Podés enviar el comprobante a <a className="font-semibold underline" href="https://wa.me/5493426105033" target="_blank" rel="noreferrer">+54 9 3426 10-5033 por WhatsApp</a> para que confirmemos tus entradas.</> : error}</AlertDescription>
          </Alert>
        )}

        <div className="space-y-3 p-4 bg-muted/50 rounded-lg">
          {tiers.length > 0 && (
            <div className="flex justify-between items-center">
              <span className="text-sm text-muted-foreground">Entrada:</span>
              <span className="font-medium">{tiers.find((t) => t.id === selectedTierId)?.name || "General"}</span>
            </div>
          )}
          <div className="flex justify-between items-center">
            <span className="text-sm text-muted-foreground">Cantidad:</span>
            <span className="font-medium">
              {quantity} {quantity === 1 ? "entrada" : "entradas"}
            </span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-sm text-muted-foreground">Precio unitario:</span>
            <span className="font-medium">
              {isFree && "Gratis"}
              {isPwyw && !isFree && (customPrice ? formatCurrency(Number.parseFloat(customPrice)) : "A voluntad")}
              {!isFree && !isPwyw && formatCurrency(finalPrice)}
            </span>
          </div>
          <div className="h-px bg-border my-2" />
          <div className="flex justify-between items-center">
            <span className="text-sm text-muted-foreground">Total a pagar:</span>
            <span className="text-xl font-bold text-primary">
              {isFree && "Gratis"}
              {isPwyw &&
                !isFree &&
                (customPrice ? formatCurrency(Number.parseFloat(customPrice) * quantity) : "A voluntad")}
              {!isFree && !isPwyw && formatCurrency(finalPrice * quantity)}
            </span>
          </div>
        </div>

        <div className="flex gap-2">
          {tiers.length > 0 && (
            <Button type="button" variant="outline" onClick={() => setStep("tiers")} className="flex-1">
              Cambiar Entrada
            </Button>
          )}
          <Button type="submit" className={tiers.length > 0 ? "flex-1" : "w-full"} disabled={isLoading}>
            {isLoading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Procesando...
              </>
            ) : (
              "Continuar"
            )}
          </Button>
        </div>
      </form>
    )
  }

  if (step === "review") {
    const reviewBaseTotal = isFree ? 0 : isPwyw ? (Number.parseFloat(customPrice) || 0) * quantity : finalPrice * quantity
    const platformFee = reviewBaseTotal > 0 ? Math.round(reviewBaseTotal * platformFeePercent) / 100 : 0
    const reviewMpFee = paymentMethod === "mercado_pago" ? Math.round((reviewBaseTotal + platformFee) * 0.10 * 100) / 100 : 0
    const reviewTotal = reviewBaseTotal + platformFee + reviewMpFee
    const reviewIsZero = isFree || finalPrice === 0 || (isPwyw && !(Number.parseFloat(customPrice) > 0))

    return (
      <div className="space-y-5">
        <div className="rounded-xl border bg-card p-5 shadow-sm">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Paso 2 de 2</p>
              <h3 className="mt-1 text-xl font-semibold">Revisá tu compra</h3>
              <p className="mt-1 text-sm text-muted-foreground">Confirmá tus datos y elegí cómo pagar.</p>
            </div>
            <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary">Antes de pagar</span>
          </div>

          <div className="divide-y rounded-lg border">
            <div className="flex items-center justify-between gap-4 p-3 text-sm"><span className="text-muted-foreground">Nombre</span><span className="text-right font-medium">{name}</span></div>
            <div className="flex items-center justify-between gap-4 p-3 text-sm"><span className="text-muted-foreground">Email</span><span className="break-all text-right font-medium">{email}</span></div>
            <div className="flex items-center justify-between gap-4 p-3 text-sm"><span className="text-muted-foreground">Entradas</span><span className="font-medium">{quantity} {quantity === 1 ? "entrada" : "entradas"}</span></div>
            {platformFee > 0 && <div className="flex items-center justify-between gap-4 p-3 text-sm"><span className="text-muted-foreground">Cargo de servicio TekaTeka ({platformFeePercent}%)</span><span>{formatCurrency(platformFee)}</span></div>}
            {reviewMpFee > 0 && <div className="flex items-center justify-between gap-4 p-3 text-sm"><span className="text-muted-foreground">Cargo de Mercado Pago (10%)</span><span>{formatCurrency(reviewMpFee)}</span></div>}
            <div className="flex items-center justify-between gap-4 bg-muted/40 p-3"><span className="font-medium">Total a pagar</span><span className="text-xl font-bold text-primary">{isFree || finalPrice === 0 ? "Gratis" : formatCurrency(reviewTotal)}</span></div>
          </div>
        </div>

{!isFree && finalPrice > 0 && (
  <div className="space-y-3">
            <Label>Elegí cómo pagar</Label>
            <div className="grid gap-2">
              {availablePaymentMethods.includes(mercadoPagoLink ? "external_link" : "mercado_pago") && <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors has-[:checked]:border-primary has-[:checked]:bg-primary/5"><input type="radio" name="review-payment-method" checked={paymentMethod === (mercadoPagoLink ? "external_link" : "mercado_pago")} onChange={() => setPaymentMethod(mercadoPagoLink ? "external_link" : "mercado_pago")} className="mt-1" /><span><span className="block font-medium">{mercadoPagoLink ? "Link de Mercado Pago" : "Mercado Pago"}</span><span className="block text-xs text-muted-foreground">Serás redirigido para completar el pago.</span></span></label>}
              {availablePaymentMethods.includes("transfer") && (paymentInstructions || transferAlias || transferAccountHolder) && <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors has-[:checked]:border-primary has-[:checked]:bg-primary/5"><input type="radio" name="review-payment-method" checked={paymentMethod === "transfer"} onChange={() => setPaymentMethod("transfer")} className="mt-1" /><span><span className="block font-medium">Transferencia bancaria</span><span className="block text-xs text-muted-foreground">Luego vas a adjuntar el comprobante.</span></span></label>}
            </div>
          </div>
        )}

        {error && <Alert variant="destructive"><AlertCircle className="h-4 w-4" /><AlertDescription>{error === "STORAGE_UPLOAD_UNAVAILABLE" ? <>Disculpa las molestias ocasionadas. Podés enviar el comprobante a <a className="font-semibold underline" href="https://wa.me/5493426105033" target="_blank" rel="noreferrer">+54 9 3426 10-5033 por WhatsApp</a> para que confirmemos tus entradas.</> : error}</AlertDescription></Alert>}

        {requiresApproval && reviewIsZero && (
          <Alert>
            <AlertDescription>Este evento requiere que el organizador confirme tu entrada. Te avisamos por correo cuando la apruebe.</AlertDescription>
          </Alert>
        )}

        <div className="flex gap-2">
          <Button type="button" variant="outline" className="flex-1" onClick={() => setStep("form")} disabled={isLoading}>Volver atrás</Button>
          <Button type="button" className="flex-1" onClick={() => void handlePurchaseSubmit()} disabled={isLoading}>
            {isLoading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Procesando...</> : isFree || finalPrice === 0 ? (requiresApproval ? "Enviar solicitud" : "Obtener entrada gratis") : requiresApproval && reviewIsZero ? "Enviar solicitud" : "Continuar al pago"}
          </Button>
        </div>
      </div>
    )
  }

  if (step === "payment") {
    const paymentBaseTotal = isFree ? 0 : isPwyw ? (Number.parseFloat(customPrice) || 0) * quantity : finalPrice * quantity
    const paymentPlatformFee = paymentBaseTotal > 0 ? Math.round(paymentBaseTotal * platformFeePercent) / 100 : 0
    const paymentMpFee = paymentMethod === "mercado_pago" ? Math.round((paymentBaseTotal + paymentPlatformFee) * 0.10 * 100) / 100 : 0
    const paymentTotal = paymentBaseTotal + paymentPlatformFee + paymentMpFee
    return (
      <div className="space-y-6">
        {paymentNotice && <Alert variant={paymentNotice.includes("no se completó") ? "destructive" : "default"}><AlertDescription>{paymentNotice}</AlertDescription></Alert>}
        <Alert>
          <AlertDescription className="text-sm leading-relaxed">
            {paymentMethod === "transfer" ? (
              <div className="space-y-3">
                <p>Realizá la transferencia y luego cargá el comprobante.</p>
                <div className="space-y-3 rounded-md border bg-background p-3">
                  {transferAlias && <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs text-muted-foreground">Alias</p>
                      <p className="truncate font-semibold tracking-wide">{transferAlias}</p>
                    </div>
                    <Button type="button" variant="outline" size="sm" onClick={async () => {
                      await navigator.clipboard.writeText(transferAlias)
                      setCopiedAlias(true)
                      window.setTimeout(() => setCopiedAlias(false), 2000)
                    }} aria-label="Copiar Alias">
                      {copiedAlias ? <Check className="mr-2 h-4 w-4" /> : <Copy className="mr-2 h-4 w-4" />}
                      {copiedAlias ? "Copiado" : "Copiar Alias"}
                    </Button>
                  </div>}
                  {transferAccountHolder && <p className="text-sm"><span className="text-muted-foreground">Cuenta a nombre de:</span> <span className="font-medium">{transferAccountHolder}</span></p>}
                  {paymentInstructions && <p className="whitespace-pre-line text-sm text-muted-foreground">{paymentInstructions}</p>}
                </div>
              </div>
            ) : mercadoPagoLink || checkoutUrl
              ? "Usá el botón de Mercado Pago para completar el pago. Una vez aprobado, tu entrada se confirmará automáticamente."
              : "Realizá el pago para continuar."}
          </AlertDescription>
        </Alert>

        <div className="space-y-3 p-4 bg-muted/50 rounded-lg">
          <div className="flex justify-between items-center">
            <span className="text-sm text-muted-foreground">Evento:</span>
            <span className="font-medium">{eventTitle}</span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-sm text-muted-foreground">Comprador:</span>
            <span className="font-medium">{name}</span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-sm text-muted-foreground">Cantidad:</span>
            <span className="font-medium">
              {quantity} {quantity === 1 ? "entrada" : "entradas"}
            </span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-sm text-muted-foreground">Total a pagar:</span>
            <span className="text-xl font-bold text-primary">{formatCurrency(paymentTotal)}</span>
          </div>
        </div>

        {paymentNotice?.includes("no se completó") && <Button type="button" variant="outline" className="w-full" onClick={() => { setPaymentNotice(null); setStep("form") }}>Volver y revisar datos</Button>}
  {mercadoPagoLink ? (
  <Button asChild className="w-full">
  <a href={mercadoPagoLink} target="_blank" rel="noopener noreferrer">Pagar con Mercado Pago</a>
  </Button>
  ) : checkoutUrl ? (
          <Button asChild className="w-full">
            <a href={checkoutUrl} target="_blank" rel="noopener noreferrer">Pagar con Mercado Pago</a>
          </Button>
        ) : null}

        {mercadoPagoLink ? (
          <p className="text-center text-xs text-muted-foreground">El pago se realizará mediante el link cargado por el productor. La confirmación queda pendiente de revisión manual.</p>
        ) : checkoutUrl ? (
          <p className="text-center text-xs text-muted-foreground">El pago se generó con el importe de esta compra.</p>
        ) : (
          <Alert variant="destructive"><AlertDescription>El productor todavía no configuró Mercado Pago.</AlertDescription></Alert>
        )}
      </div>
    )
  }

  if (step === "receipt") {
    const receiptBaseTotal = isFree ? 0 : isPwyw ? (Number.parseFloat(customPrice) || 0) * quantity : finalPrice * quantity
    const receiptPlatformFee = receiptBaseTotal > 0 ? Math.round(receiptBaseTotal * platformFeePercent) / 100 : 0
    const receiptTotal = receiptBaseTotal + receiptPlatformFee
    return (
      <form onSubmit={handleReceiptUpload} className="space-y-4">
        <Alert className="border-primary/20 bg-primary/5"><CheckCircle2 className="h-4 w-4 text-primary" /><AlertDescription><strong>Reserva guardada.</strong> Podés abrir la app de tu banco sin perder esta compra. Al volver, cargá el comprobante acá o usá el enlace que enviamos a {email}.</AlertDescription></Alert>
        <div className="space-y-3 p-4 bg-muted/50 rounded-lg">
          <div className="flex justify-between items-center">
            <span className="text-sm text-muted-foreground">Cantidad:</span>
            <span className="font-medium">
              {quantity} {quantity === 1 ? "entrada" : "entradas"}
            </span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-sm text-muted-foreground">Total a pagar:</span>
            <span className="text-xl font-bold text-primary">{formatCurrency(receiptTotal)}</span>
          </div>
        </div>
  {paymentMethod === "transfer" && (transferAlias || transferAccountHolder) && <div className="space-y-3 rounded-lg border border-primary/20 bg-primary/5 p-4">
  <div>
  <p className="font-semibold">Datos para hacer la transferencia</p>
  <p className="text-sm text-muted-foreground">Antes de enviar el comprobante, realizá la transferencia a estos datos. Si abrís la app de tu banco, esta reserva queda guardada.</p>
  <p className="rounded-md bg-background/70 p-2 text-xs text-muted-foreground">También te enviamos un email con un enlace para volver y cargar el comprobante si cerrás esta página.</p>
  </div>
  {transferAlias && <div className="flex items-center justify-between gap-3 rounded-md border bg-background p-3">
  <div className="min-w-0"><p className="text-xs text-muted-foreground">Alias</p><p className="truncate font-semibold tracking-wide">{transferAlias}</p></div>
  <Button type="button" variant="outline" size="sm" onClick={async () => { await navigator.clipboard.writeText(transferAlias); setCopiedAlias(true); window.setTimeout(() => setCopiedAlias(false), 2000) }}>
  {copiedAlias ? <Check className="mr-2 h-4 w-4" /> : <Copy className="mr-2 h-4 w-4" />}{copiedAlias ? "Copiado" : "Copiar"}
  </Button>
  </div>}
  {transferAccountHolder && <p className="text-sm"><span className="text-muted-foreground">A nombre de:</span> <span className="font-medium">{transferAccountHolder}</span></p>}
  </div>}

  <div className="space-y-2">
  <Label htmlFor="receipt">Comprobante de Pago</Label>
          <div className="flex items-center gap-2">
            <Input
              id="receipt"
              type="file"
              accept={RECEIPT_ACCEPT}
              required
              onChange={(e) => setReceiptFile(e.target.files?.[0] || null)}
              className="flex-1"
            />
            <Upload className="h-4 w-4 text-muted-foreground" />
          </div>
          <p className="text-xs text-muted-foreground">{RECEIPT_FORMATS_HINT}</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="notes">Notas (opcional)</Label>
          <Textarea
            id="notes"
            placeholder="Número de transferencia, fecha, etc."
            value={receiptNotes}
            onChange={(e) => setReceiptNotes(e.target.value)}
            rows={3}
          />
        </div>

        {error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error === "STORAGE_UPLOAD_UNAVAILABLE" ? <>Disculpa las molestias ocasionadas. Podés enviar el comprobante a <a className="font-semibold underline" href="https://wa.me/5493426105033" target="_blank" rel="noreferrer">+54 9 3426 10-5033 por WhatsApp</a> para que confirmemos tus entradas.</> : error}</AlertDescription>
          </Alert>
        )}

        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={() => setStep("form")} className="flex-1">
            Volver
          </Button>
          <Button type="submit" disabled={uploading || !receiptFile} className="flex-1">
            {uploading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Subiendo...
              </>
            ) : (
              "Enviar Comprobante"
            )}
          </Button>
        </div>
      </form>
    )
  }

  if (step === "success") {
    const paymentWasReturned = paymentNotice?.includes("Pago recibido") || paymentNotice?.includes("pago quedó pendiente")

    return (
      <div className="text-center space-y-4 py-6">
        <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-primary/10 mb-2">
          <CheckCircle2 className="w-8 h-8 text-primary" />
        </div>
        <h3 className="text-xl font-semibold">
          {awaitingApproval ? "¡Solicitud enviada!" : isFree ? "¡Entradas Confirmadas!" : paymentWasReturned ? "Pago recibido" : "Compra Pendiente de Confirmación"}
        </h3>
        {paymentNotice && <Alert><AlertDescription>{paymentNotice}</AlertDescription></Alert>}
        <p className="text-muted-foreground text-sm leading-relaxed">
          {awaitingApproval
            ? `Tu solicitud de ${quantity} ${quantity === 1 ? "entrada" : "entradas"} para ${eventTitle} fue enviada. El organizador tiene que confirmarla: cuando lo haga te llega la entrada con el código QR por correo y la vas a ver en Mis entradas. Hasta entonces figura como pendiente y no sirve para ingresar.`
            : isFree
            ? `Has reservado ${quantity} ${quantity === 1 ? "entrada" : "entradas"} para ${eventTitle}. Encontrarás el estado y el código QR en Mis entradas.`
            : paymentWasReturned
              ? "Tu pago está en proceso de confirmación. Consultá el estado actualizado y tus códigos QR en Mis entradas."
              : `Hemos recibido tu comprobante de pago por ${quantity} ${quantity === 1 ? "entrada" : "entradas"}. El organizador lo verificará. Encontrarás el estado actualizado y tus códigos QR en Mis entradas.`}
        </p>
        {email && <p className="text-sm text-muted-foreground">Correo informado: <strong>{email}</strong></p>}
        <Alert className="text-left">
          <AlertDescription>
            {awaitingApproval ? "Te enviamos un correo confirmando que recibimos tu solicitud. Si no lo encontrás, revisá también la carpeta de spam o correo no deseado." : "Te enviamos la información de tus entradas por correo. Si no la encontrás, revisá también la carpeta de spam o correo no deseado."}
          </AlertDescription>
        </Alert>
        <AttendeeNameHint isLoggedIn={isLoggedIn} className="text-sm text-muted-foreground text-left leading-relaxed" />
        <div className="flex flex-col justify-center gap-2 sm:flex-row">
          <Button asChild>
            <Link href="/my-tickets">Ver mis entradas</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/auth/sign-up">Crear cuenta para hacer seguimiento</Link>
          </Button>
        </div>
          <p className="text-xs text-muted-foreground">
          Si compraste como invitado, creá una cuenta con el mismo correo para vincular la compra automáticamente.
        </p>
      </div>
    )
  }

  return null
}
