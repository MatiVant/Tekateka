import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/admin"
import {
  applyMercadoPagoPayment,
  fetchMercadoPagoPayment,
  getProducerAccessToken,
  validateMercadoPagoWebhookSignature,
} from "@/lib/mercadopago"
import { EMAIL_CONFIG } from "@/lib/email-config"
import { redactForLog } from "@/lib/mask-personal-data"

export async function POST(request: Request) {
  const url = new URL(request.url)
  const payload = await request.json().catch(() => null)

  // data.id oficialmente viaja como query param; el body también puede traerlo.
  const paymentId =
    url.searchParams.get("data.id") ||
    payload?.data?.id ||
    payload?.id ||
    null

  if (!paymentId) return NextResponse.json({ received: true })

  const topic = url.searchParams.get("type") || url.searchParams.get("topic") || payload?.type || payload?.action || ""
  if (topic && !String(topic).toLowerCase().includes("payment")) {
    return NextResponse.json({ received: true, ignored: true })
  }

  const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET ?? ""
  const validSignature = validateMercadoPagoWebhookSignature({
    xSignature: request.headers.get("x-signature"),
    xRequestId: request.headers.get("x-request-id"),
    dataId: String(paymentId),
    secret,
  })
  if (!validSignature) {
    return NextResponse.json({ error: "Firma inválida" }, { status: 401 })
  }

  const supabase = createClient()
  const mpUserId = payload?.user_id != null ? String(payload.user_id) : null
  if (!mpUserId) return NextResponse.json({ received: true })

  const { data: connection } = await supabase
    .from("mercadopago_connections")
    .select("producer_id")
    .eq("mp_user_id", mpUserId)
    .maybeSingle()
  if (!connection?.producer_id) return NextResponse.json({ received: true })

  const accessToken = await getProducerAccessToken(connection.producer_id)
  if (!accessToken) return NextResponse.json({ received: true })

  const payment = await fetchMercadoPagoPayment(accessToken, String(paymentId))
  if (!payment) return NextResponse.json({ received: true })

  const ticketIds = String(payment.external_reference || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)

  console.log("[mercadopago] Webhook recibido", {
    paymentId: String(paymentId),
    status: payment.status,
    ticketIds,
    externalReference: payment.external_reference,
  })

  // Links externos sin external_reference de Tekateka: solo revisión manual.
  if (!ticketIds.length) {
    const { error: notificationError } = await supabase.from("external_payment_notifications").upsert(
      {
        payment_id: String(paymentId),
        producer_id: connection.producer_id,
        status: "pending_review",
        amount: payment.transaction_amount ?? null,
        currency: payment.currency_id ?? null,
        payer_email: payment.payer?.email ?? null,
        payment_date: payment.date_approved ?? payment.date_created ?? null,
        raw_status: payment.status ?? null,
      },
      { onConflict: "payment_id" },
    )

    if (notificationError) {
      console.error("[mercadopago] No se pudo registrar pago externo:", redactForLog(notificationError))
      return NextResponse.json({ error: "No se pudo registrar el pago" }, { status: 500 })
    }

    const { data: organizer } = await supabase
      .from("profiles")
      .select("email, full_name")
      .eq("id", connection.producer_id)
      .maybeSingle()

    if (organizer?.email && process.env.RESEND_API_KEY) {
      try {
        const { Resend } = await import("resend")
        const resend = new Resend(process.env.RESEND_API_KEY)
        await resend.emails.send({
          from: EMAIL_CONFIG.from,
          replyTo: EMAIL_CONFIG.replyTo,
          to: organizer.email,
          subject: "Pago recibido por link externo — requiere revisión",
          html: `<p>Hola ${organizer.full_name || ""},</p><p>Mercado Pago informó un pago recibido por un link externo.</p><ul><li><strong>Importe:</strong> ${payment.transaction_amount ?? "No informado"} ${payment.currency_id ?? ""}</li><li><strong>Payment ID:</strong> ${String(paymentId)}</li><li><strong>Estado:</strong> ${payment.status ?? "No informado"}</li><li><strong>Email del pagador:</strong> ${payment.payer?.email ?? "No informado"}</li></ul><p>Revisá el pago en Mercado Pago y confirmá manualmente la entrada si corresponde.</p><p>Consultas: ${EMAIL_CONFIG.supportEmail}</p>`,
        })
      } catch (emailError) {
        console.error("[mercadopago] No se pudo enviar aviso de pago externo:", redactForLog(emailError))
      }
    }

    return NextResponse.json({ received: true, requires_review: true })
  }

  const result = await applyMercadoPagoPayment({
    ticketIds,
    paymentId: String(paymentId),
    mpStatus: payment.status,
    producerId: connection.producer_id,
    payment,
  })

  if (!result.ok) {
    return NextResponse.json({ error: "No se pudo procesar el pago" }, { status: 500 })
  }

  return NextResponse.json({
    received: true,
    status: result.paymentStatus,
    alreadyProcessed: result.alreadyProcessed,
    emailSent: result.emailSent,
  })
}
