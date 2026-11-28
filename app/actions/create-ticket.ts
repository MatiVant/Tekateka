"use server"

import { getEventLocation, renderEventLocationHtml } from "@/lib/event-location"
import { createClient } from "@/lib/supabase/admin"
import { sendConfirmedTicketEmail } from "@/lib/send-confirmed-ticket-email"
import { sendApprovalRequestEmail } from "@/lib/send-approval-request-email"
import { isMissingApprovalColumn } from "@/lib/ticket-approval"
import { Resend } from "resend"
import { createHash, randomBytes } from "node:crypto"
import { headers } from "next/headers"
import { getCurrentUser } from "@/lib/auth"
import { formatArgentinaDateTime } from "@/lib/date"
import { EMAIL_CONFIG } from "@/lib/email-config"
import { TICKET_TERMS_VERSION } from "@/lib/legal"
import { calculatePlatformFee, getPlatformFeePercent } from "@/lib/platform-fees"
import { checkRateLimit, identifierFromHeaders, RATE_LIMITS } from "@/lib/rate-limit"
import { redactForLog } from "@/lib/mask-personal-data"
import { assertPromoNotAlreadyUsed, markPromoUsedOnServerDevice } from "@/lib/promo-usage"

async function allowPurchaseEmail() {
  try {
    const requestHeaders = await headers()
    const rate = await checkRateLimit(
      identifierFromHeaders((name) => requestHeaders.get(name)),
      "purchase-email",
      RATE_LIMITS.purchaseEmail,
    )
    if (!rate.success) {
      console.error("[email] No se envió el correo de la reserva para evitar demasiados envíos seguidos")
      return false
    }
    return true
  } catch (error) {
    console.error("[email] No se pudo evaluar el límite de envíos", redactForLog(error))
    return true
  }
}

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null

interface CreateTicketData {
  event_id: string
  tier_id: string | null
  buyer_name: string
  buyer_email: string
  buyer_phone?: string | null
  qr_code: string
  promotion_code?: string
  final_price: number
  payment_method?: "mercado_pago" | "external_link" | "transfer" | "free"
  marketing_consent?: boolean
  terms_accepted?: boolean
  terms_version?: string
  sendEmail?: boolean
  ticketQuantity?: number
  paymentResumeToken?: string
  purchaseGroupId?: string
  purchaseItemIndex?: number
}

export async function createTicket(data: CreateTicketData) {
  const supabase = createClient()

  try {
    const buyer = await getCurrentUser()
    const buyerEmail = data.buyer_email.trim().toLowerCase()
    if (!buyerEmail) throw new Error("El email del comprador es obligatorio")
    if (data.terms_accepted !== true) throw new Error("Tenés que aceptar los términos y condiciones para continuar")

    if (!Number.isFinite(data.final_price) || data.final_price < 0) throw new Error("Precio inválido")
    const { data: event, error: eventError } = await supabase.from("events").select("price, status, total_tickets, available_tickets, is_pay_what_you_want, event_date, created_at, sales_start_at, sales_end_at, venue_id, organizer_id").eq("id", data.event_id).single()
    if (eventError || !event || event.status !== "active") throw new Error("Evento no disponible")
    const now = Date.now()
    if (event.sales_start_at && now < new Date(event.sales_start_at).getTime()) throw new Error(`La venta comienza el ${new Date(event.sales_start_at).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}`)
    if (event.sales_end_at && now >= new Date(event.sales_end_at).getTime()) throw new Error("La venta anticipada ya finalizó. Acercate a la puerta del lugar.")
    if (event.event_date && now >= new Date(event.event_date).getTime()) throw new Error("La venta anticipada ya finalizó. Acercate a la puerta del lugar.")

    const requestedQuantity = Math.max(1, data.ticketQuantity ?? 1)
    const { count: activeTicketCount, error: capacityError } = await supabase
      .from("tickets")
      .select("id", { count: "exact", head: true })
      .eq("event_id", data.event_id)
      .in("status", ["pending", "confirmed", "used"])
    if (capacityError) throw new Error("No se pudo verificar la disponibilidad del evento")
    const { data: doorSales, error: doorSalesError } = await supabase.from("door_sales").select("quantity").eq("event_id", data.event_id)
    if (doorSalesError) throw new Error("No se pudo verificar las ventas en puerta")
    const doorSaleCount = (doorSales ?? []).reduce((total, sale) => total + Number(sale.quantity ?? 0), 0)
    const remainingTickets = Math.max(0, Number(event.total_tickets ?? event.available_tickets ?? 0) - Number(activeTicketCount ?? 0) - doorSaleCount)
    if (requestedQuantity > remainingTickets) throw new Error(remainingTickets > 0 ? `Solo quedan ${remainingTickets} entradas disponibles` : "Se agotaron las entradas para este evento")

    let serverPrice = Number(event.price || 0)
    const originalPrice = serverPrice
    let tierPromotionType: "standard" | "2x1" = "standard"
    let appliedPromotion: { id: string; promotion_type: string; discount_value: number; max_uses: number | null; current_uses: number; valid_from: string | null; valid_until: string | null } | null = null
    if (data.tier_id) {
      const { data: tier, error: tierError } = await supabase.from("ticket_tiers").select("base_price, available_quantity, sales_start_at, sales_end_at, promotion_type").eq("id", data.tier_id).eq("event_id", data.event_id).single()
      if (tierError || !tier || tier.available_quantity < 1) throw new Error("Tipo de entrada no disponible")
      tierPromotionType = tier.promotion_type === "2x1" ? "2x1" : "standard"
      if (tierPromotionType === "2x1" && requestedQuantity !== 2) throw new Error("Este tipo de entrada 2x1 requiere exactamente 2 entradas")
      if (tier.sales_start_at && now < new Date(tier.sales_start_at).getTime()) throw new Error("Este tipo de entrada todavía no está disponible")
      if (tier.sales_end_at && now >= new Date(tier.sales_end_at).getTime()) throw new Error("La venta de este tipo de entrada ya finalizó")
      serverPrice = Number(tier.base_price)
    }
    if (event.is_pay_what_you_want) serverPrice = data.final_price
    if (tierPromotionType === "2x1") serverPrice = serverPrice / 2
    if (data.promotion_code) {
      const { data: promo } = await supabase.from("promotion_codes").select("id, promotion_type, discount_value, max_uses, current_uses, valid_from, valid_until, is_active").eq("event_id", data.event_id).eq("code", data.promotion_code.trim().toUpperCase()).single()
      const today = new Date().toISOString().slice(0, 10)
      if (!promo || !promo.is_active || (promo.max_uses && promo.current_uses >= promo.max_uses) || (promo.valid_from && today < promo.valid_from) || (promo.valid_until && today > promo.valid_until)) throw new Error("Código de promoción inválido o expirado")
      if (promo.promotion_type === "2x1" && data.ticketQuantity !== 2) throw new Error("El código 2x1 requiere exactamente 2 entradas")
      if (promo.promotion_type !== "2x1" && data.ticketQuantity !== 1) throw new Error("Este código permite comprar una sola entrada")
      appliedPromotion = promo
      if (promo.promotion_type === "protocol") serverPrice = 0
      if (promo.promotion_type === "percentage") serverPrice = serverPrice * (1 - Number(promo.discount_value) / 100)
      if (promo.promotion_type === "fixed") serverPrice = Math.max(0, serverPrice - Number(promo.discount_value))
      if (promo.promotion_type === "fixed_price") {
        // Precio fijo: la entrada cuesta exactamente el valor del código, sin importar el precio del tipo de entrada
        // (aunque sea más alto o el evento sea a voluntad). Lo decide el organizador al crear el código.
        const fixedPrice = Number(promo.discount_value)
        if (!Number.isFinite(fixedPrice) || fixedPrice <= 0) throw new Error("El código de precio fijo no tiene un valor válido")
        serverPrice = fixedPrice
      }
      if (promo.promotion_type === "2x1") serverPrice = serverPrice / 2
    }
    if (Math.abs(Number(data.final_price) - Math.max(0, serverPrice)) > 0.01) throw new Error("El precio de la compra cambió, actualizá la página")

    // Si la entrada sale $0 y el organizador pidió aprobación, no se confirma sola.
    // Se consulta aparte para tolerar que todavía no esté corrido el script 050.
    const priceIsFree = Math.max(0, serverPrice) === 0
    let eventRequiresApproval = false
    if (priceIsFree) {
      const { data: approvalRow, error: approvalError } = await supabase.from("events").select("requires_approval").eq("id", data.event_id).maybeSingle()
      if (approvalError && !isMissingApprovalColumn(approvalError)) throw new Error("No se pudo verificar si el evento requiere aprobación")
      eventRequiresApproval = !approvalError && approvalRow?.requires_approval === true
    }

    const reuseCutoff = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
    const { data: pendingTickets, error: pendingError } = await supabase
      .from("tickets")
      .select("id, purchase_group_id, purchased_at, payment_status, status, payment_method")
      .eq("event_id", data.event_id)
      .ilike("buyer_email", buyerEmail)
      .eq("status", "pending")
      .gte("purchased_at", reuseCutoff)
      .not("purchase_group_id", "is", null)
      .order("purchased_at", { ascending: false })

    if (pendingError) throw new Error("No se pudo verificar una compra pendiente")
    const existingGroupId = pendingTickets?.[0]?.purchase_group_id
    const isSamePurchaseAttempt = Boolean(existingGroupId && data.purchaseGroupId && existingGroupId === data.purchaseGroupId)
    const existingGroup = isSamePurchaseAttempt && existingGroupId
      ? pendingTickets.filter((ticket) => ticket.purchase_group_id === existingGroupId)
      : []
    const resumeToken = data.paymentResumeToken || randomBytes(32).toString("hex")
    const resumeTokenHash = createHash("sha256").update(resumeToken).digest("hex")
    const resumeExpiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString()
    let effectivePurchaseGroupId = data.purchaseGroupId

    if (existingGroup.length > 0) {
      effectivePurchaseGroupId = existingGroupId ?? data.purchaseGroupId
      if (existingGroupId) {
        const { error: resumeError } = await supabase
          .from("tickets")
          .update({ payment_resume_token_hash: resumeTokenHash, payment_resume_expires_at: resumeExpiresAt })
          .eq("purchase_group_id", existingGroupId)
          .eq("status", "pending")
        if (resumeError) throw new Error("No se pudo recuperar la compra pendiente")
      }

      const existingTicket = existingGroup[data.purchaseItemIndex ?? 0]
      if (existingTicket) return existingTicket.payment_method === "free" ? { ...existingTicket, awaiting_approval: true } : existingTicket
      if (existingGroup.length >= requestedQuantity) throw new Error("No se pudo recuperar la compra pendiente")
    }

    if (appliedPromotion && !isSamePurchaseAttempt) {
      const alreadyUsed = await assertPromoNotAlreadyUsed(supabase, {
        promoId: appliedPromotion.id,
        eventId: data.event_id,
        code: data.promotion_code || "",
        email: data.buyer_email,
        userId: buyer?.user.id ?? null,
      })
      if (!alreadyUsed.ok) throw new Error(alreadyUsed.error)
    }

    if (priceIsFree && eventRequiresApproval) {
      // Una solicitud abierta por email y evento: evita llenar el cupo de pedidos repetidos.
      const { data: openRequests, error: openRequestsError } = await supabase
        .from("tickets")
        .select("id, purchase_group_id")
        .eq("event_id", data.event_id)
        .eq("buyer_email", buyerEmail)
        .eq("status", "pending")
        .eq("payment_method", "free")
      if (openRequestsError) throw new Error("No se pudieron verificar tus solicitudes anteriores")
      if ((openRequests ?? []).some((item) => !data.purchaseGroupId || item.purchase_group_id !== data.purchaseGroupId)) {
        throw new Error("Ya tenés una solicitud pendiente para este evento. Esperá a que el organizador la confirme.")
      }
    }

    const { data: ticket, error: ticketError } = await supabase.rpc("create_ticket_atomic", {
      p_event_id: data.event_id,
      p_tier_id: data.tier_id,
      p_buyer_name: data.buyer_name,
      p_buyer_email: buyerEmail,
      p_qr_code: data.qr_code,
      p_final_price: data.final_price,
      p_buyer_id: buyer?.user.id ?? null,
      p_marketing_consent: data.marketing_consent ?? false,
    })

    if (ticketError) {
      console.error("[v0] Error al crear ticket atómico:", ticketError)
      throw new Error(ticketError.message)
    }

    const createdTicket = Array.isArray(ticket) ? ticket[0] : ticket
    if (!createdTicket) throw new Error("No se pudo crear el ticket")
    const isFreeTicket = Math.max(0, serverPrice) === 0
    const needsApproval = isFreeTicket && eventRequiresApproval
    const platformFeePercent = isFreeTicket ? 0 : await getPlatformFeePercent(supabase, event.venue_id, event.created_at)
    const platformFeeAmount = calculatePlatformFee(Math.max(0, serverPrice), platformFeePercent)
    const normalizedPaymentMethod = isFreeTicket ? "free" : data.payment_method === "transfer" ? "transfer" : data.payment_method === "external_link" ? "external_link" : "mercado_pago"
    if (normalizedPaymentMethod === "mercado_pago") {
      const { data: organizer } = await supabase.from("profiles").select("role").eq("id", event.organizer_id).maybeSingle()
      if (organizer?.role !== "superadmin") throw new Error("Mercado Pago está temporalmente disponible solo para superadmin")
    }
    const baseWithPlatformFee = isFreeTicket ? 0 : Math.round((Math.max(0, serverPrice) + platformFeeAmount) * 100) / 100
    const mercadoPagoFee = normalizedPaymentMethod === "mercado_pago" ? Math.round(baseWithPlatformFee * 0.10 * 100) / 100 : 0
    const chargedAmount = baseWithPlatformFee
    const { error: ticketDetailsError } = await supabase.from("tickets").update({ payment_method: normalizedPaymentMethod, payment_status: isFreeTicket && !needsApproval ? "approved" : undefined, status: isFreeTicket && !needsApproval ? "confirmed" : undefined, buyer_phone: data.buyer_phone?.trim() || null, marketing_consent: true, terms_accepted_at: new Date().toISOString(), terms_version: data.terms_version || TICKET_TERMS_VERSION, charged_amount: chargedAmount, payment_fee_amount: mercadoPagoFee, platform_fee_percent: platformFeePercent, platform_fee_amount: platformFeeAmount, net_amount: isFreeTicket ? 0 : Math.max(0, serverPrice), purchase_group_id: effectivePurchaseGroupId ?? null }).eq("id", createdTicket.id)
    if (ticketDetailsError) throw new Error("No se pudo confirmar la entrada")

    const { error: tokenError } = await supabase.from("tickets").update({ payment_resume_token_hash: resumeTokenHash, payment_resume_expires_at: resumeExpiresAt }).eq("id", createdTicket.id)
    if (tokenError) throw new Error("No se pudo preparar el enlace de pago")

    // Guardar el código y el detalle del descuento aplicado en la entrada.
    if (appliedPromotion) {
      const discountAmount = Math.max(0, originalPrice - Math.max(0, serverPrice))
      const { error: promotionError } = await supabase.from("ticket_promotions").insert({
        ticket_id: createdTicket.id,
        promotion_code_id: appliedPromotion.id,
        original_price: originalPrice,
        discount_amount: discountAmount,
        final_price: Math.max(0, serverPrice),
      })

      if (promotionError) console.error("[v0] Error al guardar promoción del ticket:", promotionError)
      await supabase.rpc("increment_promotion_uses", { promo_id: appliedPromotion.id })
      try {
        await markPromoUsedOnServerDevice(data.event_id, data.promotion_code || "")
      } catch (error) {
        console.error("[promos] No se pudo guardar la cookie de uso del código:", error)
      }
    }

    if (needsApproval) {
      // Queda 'pending' (cuenta para el cupo). El QR llega recién cuando el organizador la apruebe.
      try {
        if (data.sendEmail !== false && await allowPurchaseEmail()) {
          const requestEmail = await sendApprovalRequestEmail({ eventId: data.event_id, buyerName: data.buyer_name, buyerEmail, quantity: data.ticketQuantity ?? 1 })
          if (!requestEmail.sent) console.error("[email] No se pudo enviar el mail de solicitud recibida:", { reason: requestEmail.reason })
        }
      } catch (approvalEmailError) {
        console.error("[email] Error en el mail de solicitud recibida:", redactForLog(approvalEmailError))
      }
      return { ...createdTicket, awaiting_approval: true }
    }

    if (isFreeTicket) {
      try {
        // Un código de protocolo (u otro que deje el total en $0) confirma la entrada
        // al instante. El mail tiene que ser el de entrada confirmada con QR, igual
        // que después de un pago aprobado: antes no se enviaba porque se exigía
        // payment_method !== "free" justo después de forzar payment_method a "free".
        if (data.sendEmail !== false && await allowPurchaseEmail()) {
          let ticketIds = [createdTicket.id]
          if (effectivePurchaseGroupId) {
            const { data: groupTickets, error: groupError } = await supabase
              .from("tickets")
              .select("id")
              .eq("purchase_group_id", effectivePurchaseGroupId)
              .eq("status", "confirmed")
              .eq("payment_status", "approved")
            if (groupError) {
              console.error("[email] No se pudieron agrupar las entradas gratuitas:", redactForLog(groupError))
            } else if (groupTickets?.length) {
              ticketIds = groupTickets.map((item) => item.id)
            }
          }
          const emailResult = await sendConfirmedTicketEmail(ticketIds)
          if (!emailResult.sent) {
            console.error("[email] No se pudo enviar la entrada gratuita confirmada:", { reason: emailResult.reason, ticketIds })
          }
        }
      } catch (freeEmailError) {
        console.error("[v0] Error al enviar QR de entrada gratuita:", redactForLog(freeEmailError))
      }
      return createdTicket
    }

    // Enviar email de confirmación de compra (con instrucciones de pago)
    // Cuando la compra incluye varias entradas, se crean varios tickets pero solo
    // se debe enviar un único email consolidado (controlado por data.sendEmail).
    try {
      if (data.sendEmail !== false && await allowPurchaseEmail()) {
        // La restricción única en purchase_notifications hace idempotente el envío:
        // recargar la pantalla o reintentar la compra no vuelve a notificar.
        let shouldSendEmail = true
        if (effectivePurchaseGroupId) {
          const { data: notification, error: notificationError } = await supabase
            .from("purchase_notifications")
            .upsert({
              purchase_group_id: effectivePurchaseGroupId,
              event_id: data.event_id,
              notification_type: "preliminary_purchase",
              recipient_email: buyerEmail,
              status: "sending",
            }, { onConflict: "purchase_group_id,notification_type", ignoreDuplicates: true })
            .select("id")
            .maybeSingle()

          if (notificationError) throw notificationError
          shouldSendEmail = Boolean(notification?.id)
        }

        const { data: event } = await supabase
          .from("events")
          .select("id, title, event_date, mercado_pago_link, transfer_alias, transfer_account_holder, venue, location_url, venues(name, address, location_url)")
          .eq("id", data.event_id)
          .single()

        if (shouldSendEmail && resend && event) {
          const quantity = data.ticketQuantity ?? 1
          const totalAmount = baseWithPlatformFee * quantity
          const entradasLabel = quantity === 1 ? "entrada" : `${quantity} entradas`
          const locationHtml = renderEventLocationHtml(await getEventLocation(event))
          const requestHeaders = await headers()
          const forwardedHost = requestHeaders.get("x-forwarded-host") || requestHeaders.get("host")
          const forwardedProto = requestHeaders.get("x-forwarded-proto") || (forwardedHost?.includes("localhost") ? "http" : "https")
          const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || (forwardedHost ? `${forwardedProto}://${forwardedHost}` : process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:3000")
          const resumeUrl = `${siteUrl.replace(/\/$/, "")}/pay/${resumeToken}`
          const reservationCode = effectivePurchaseGroupId ? effectivePurchaseGroupId.slice(0, 8).toUpperCase() : "sin código"
          const pendingEmail = await resend.emails.send({
            from: EMAIL_CONFIG.from,
            replyTo: EMAIL_CONFIG.replyTo,
            to: buyerEmail,
            subject: `Reserva pendiente: ${event.title}`,
            html: `<p>Hola ${data.buyer_name},</p><p>Registramos una <strong>reserva pendiente</strong> de ${entradasLabel} para <strong>${event.title}</strong>. Este correo no confirma todavía tus entradas: falta completar el pago o enviar el comprobante.</p><p><strong>Código de reserva:</strong> ${reservationCode}</p><p><strong>Fecha y hora: ${formatArgentinaDateTime(event.event_date)}</strong></p>${locationHtml}<p>Total: ${totalAmount.toLocaleString("es-AR", { style: "currency", currency: "ARS" })}.</p>${normalizedPaymentMethod === "transfer" && (event.transfer_alias || event.transfer_account_holder) ? `<p><strong>Recordá hacer la transferencia a:</strong><br />${event.transfer_alias ? `Alias: <strong>${event.transfer_alias}</strong><br />` : ""}${event.transfer_account_holder ? `A nombre de: <strong>${event.transfer_account_holder}</strong>` : ""}</p>` : ""}<p>${normalizedPaymentMethod === "transfer" ? "Cuando hagas la transferencia, volvé a este enlace para enviar el comprobante." : "Podés retomar el pago desde este enlace:"}</p><p><a href="${resumeUrl}">${normalizedPaymentMethod === "transfer" ? "Enviar comprobante" : "Continuar con Mercado Pago"}</a></p><p><a href="${resumeUrl}?action=cancel">No voy a comprar esta entrada</a></p><p>El enlace es privado y válido durante 48 horas.</p><p>Si iniciás otra compra para el mismo evento, recibirás otro correo con un código de reserva diferente.</p><p>Después, podés consultar el estado y tus entradas en <a href="${siteUrl.replace(/\/$/, "")}/my-tickets">Mis entradas</a> con la cuenta asociada a esta compra.</p><hr /><p style="font-size:12px;color:#666">Este correo es automático y no recibe respuestas. Si tenés dudas, escribinos a <a href="mailto:consultas@tekateka.com.ar">consultas@tekateka.com.ar</a>.</p>`,
          })
          if (pendingEmail.error) {
            console.error("[email] Resend rechazó la reserva pendiente:", { from: EMAIL_CONFIG.from, message: pendingEmail.error.message })
            throw new Error(pendingEmail.error.message)
          }
          if (effectivePurchaseGroupId) {
            await supabase.from("purchase_notifications").update({ status: "sent", sent_at: new Date().toISOString() }).eq("purchase_group_id", effectivePurchaseGroupId).eq("notification_type", "preliminary_purchase")
          }
        }
      }
    } catch (emailError) {
      console.error("[v0] Error al enviar email:", redactForLog(emailError))
      // No lanzar error, el ticket ya fue creado
    }

    return createdTicket
  } catch (error) {
    console.error("[v0] Error en createTicket:", redactForLog(error))
    throw error
  }
}
