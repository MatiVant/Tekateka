import { type NextRequest, NextResponse } from "next/server"
import { requireAuth } from "@/lib/auth"
import { createClient } from "@/lib/supabase/admin"
import { Resend } from "resend"
import { formatArgentinaDateTime } from "@/lib/date"
import { EMAIL_CONFIG } from "@/lib/email-config"
import { redactForLog } from "@/lib/mask-personal-data"

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null

export async function POST(request: NextRequest) {
  try {
    const { ticketId, reason } = await request.json()

    if (typeof ticketId !== "string" || !/^[0-9a-f-]{36}$/i.test(ticketId) || typeof reason !== "string" || !reason.trim() || reason.length > 1000) {
      return NextResponse.json({ error: "Ticket ID y motivo son requeridos" }, { status: 400 })
    }

    const { authorized, user, profile } = await requireAuth(["organizer", "superadmin"])
    if (!authorized || !user) return NextResponse.json({ error: "No autorizado" }, { status: 401 })
    const supabase = createClient()

    // Obtener información del ticket y comprador
    const { data: ticket, error: fetchError } = await supabase
      .from("tickets")
      .select(`
        *,
        events (
          id,
          organizer_id,
          title,
          price,
          event_date,
          venue
        )
      `)
      .eq("id", ticketId)
      .single()

    if (fetchError || !ticket) {
      console.error("[v0] Error al obtener ticket:", fetchError)
      return NextResponse.json({ error: "Ticket no encontrado" }, { status: 404 })
    }
    const event = Array.isArray(ticket.events) ? ticket.events[0] : ticket.events
    if (!event || (profile?.role !== "superadmin" && event.organizer_id !== user.id)) {
      return NextResponse.json({ error: "No tenés permiso para rechazar esta entrada" }, { status: 403 })
    }

    if (ticket.status !== "pending" && ticket.status !== "confirmed") {
      return NextResponse.json({ error: "Solo se pueden rechazar entradas pendientes o confirmadas" }, { status: 409 })
    }

    if (ticket.status === "confirmed" && profile?.role !== "superadmin") {
      if (ticket.cancellation_request_status === "pending") {
        return NextResponse.json({ error: "Ya existe una solicitud de reversión pendiente para esta entrada" }, { status: 409 })
      }

      const { error: requestError } = await supabase
        .from("tickets")
        .update({
          cancellation_request_status: "pending",
          cancellation_request_reason: reason.trim(),
          cancellation_requested_by: user.id,
          cancellation_requested_at: new Date().toISOString(),
          cancellation_reviewed_by: null,
          cancellation_reviewed_at: null,
        })
        .eq("id", ticketId)
        .eq("status", "confirmed")
        .select("id")
        .maybeSingle()

      if (requestError) {
        console.error("[v0] Error al solicitar reversión:", requestError)
        return NextResponse.json({ error: "No se pudo enviar la solicitud de reversión" }, { status: 500 })
      }

      return NextResponse.json({
        success: true,
        approvalRequired: true,
        message: "Solicitud enviada. El superadmin debe aprobar la reversión.",
      })
    }

    const { data: ticketPromotion } = await supabase
      .from("ticket_promotions")
      .select("promotion_code_id")
      .eq("ticket_id", ticketId)
      .maybeSingle()

    // Actualizar el ticket con estado rechazado y motivo
    const { data: rejectedTicket, error: updateError } = await supabase
      .from("tickets")
      .update({
        status: "cancelled",
        rejection_reason: reason.trim(),
      })
      .eq("id", ticketId)
      .in("status", ["pending", "confirmed"])
      .select("id")
      .maybeSingle()

    if (updateError || !rejectedTicket) {
      console.error("[v0] Error al rechazar ticket:", updateError)
      return NextResponse.json({ error: "La entrada cambió de estado. Actualizá la página e intentá nuevamente." }, { status: updateError ? 500 : 409 })
    }

    if (ticketPromotion?.promotion_code_id) {
      const { data: promotion } = await supabase
        .from("promotion_codes")
        .select("current_uses")
        .eq("id", ticketPromotion.promotion_code_id)
        .single()
      if (promotion) {
        await supabase
          .from("promotion_codes")
          .update({ current_uses: Math.max(0, Number(promotion.current_uses || 0) - 1) })
          .eq("id", ticketPromotion.promotion_code_id)
      }
    }

    if (ticket.status === "confirmed" || ticket.payment_status === "approved") {
      const { data: event } = await supabase.from("events").select("available_tickets").eq("id", ticket.event_id).single()
      if (event) await supabase.from("events").update({ available_tickets: Number(event.available_tickets || 0) + 1 }).eq("id", ticket.event_id)
      if (ticket.tier_id) {
        const { data: tier } = await supabase.from("ticket_tiers").select("available_quantity").eq("id", ticket.tier_id).single()
        if (tier) await supabase.from("ticket_tiers").update({ available_quantity: Number(tier.available_quantity || 0) + 1 }).eq("id", ticket.tier_id)
      }
    }

    if (!resend) {
      return NextResponse.json({ success: true, warning: "Email no configurado" })
    }

    // Solicitud de entrada gratis (evento con aprobación): no hay pago ni comprobante que verificar.
    if (ticket.payment_method === "free") {
      const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
      try {
        const { error: freeEmailError } = await resend.emails.send({
          from: EMAIL_CONFIG.from,
          replyTo: EMAIL_CONFIG.replyTo,
          to: ticket.buyer_email,
          subject: `Tu solicitud para ${ticket.events.title} no fue aprobada`,
          html: `<p>Hola ${escapeHtml(String(ticket.buyer_name ?? ""))},</p><p>El organizador no aprobó tu solicitud de entrada para <strong>${escapeHtml(String(ticket.events.title ?? ""))}</strong>.</p><p><strong>Motivo:</strong> ${escapeHtml(reason.trim())}</p><p style="color:#666;font-size:12px">Este correo es automático y no recibe respuestas. Si tenés dudas, escribinos a <a href="mailto:consultas@tekateka.com.ar">consultas@tekateka.com.ar</a>.</p>`,
        })
        if (freeEmailError) console.error("[v0] Error al enviar email de solicitud no aprobada:", redactForLog(freeEmailError))
      } catch (freeEmailError) {
        console.error("[v0] Error al enviar email de solicitud no aprobada:", redactForLog(freeEmailError))
      }
      return NextResponse.json({ success: true, message: "Solicitud rechazada y email enviado" })
    }

    try {
      const { data: emailData, error: emailError } = await resend.emails.send({
        from: EMAIL_CONFIG.from,
        replyTo: EMAIL_CONFIG.replyTo,
        to: ticket.buyer_email,
        subject: `❌ Tu pago para ${ticket.events.title} no pudo ser verificado`,
        html: `
          <!DOCTYPE html>
          <html>
            <head>
              <meta charset="utf-8">
              <style>
                body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
                .container { max-width: 600px; margin: 0 auto; padding: 20px; }
                .header { background: linear-gradient(135deg, #ef4444 0%, #dc2626 100%); color: white; padding: 30px; text-align: center; border-radius: 8px 8px 0 0; }
                .content { background: #f9fafb; padding: 30px; border-radius: 0 0 8px 8px; }
                .info-box { background: white; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #ef4444; }
                .reason-box { background: #fee2e2; padding: 15px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #dc2626; }
                .footer { text-align: center; color: #6b7280; font-size: 14px; margin-top: 30px; }
              </style>
            </head>
            <body>
              <div class="container">
                <div class="header">
                  <h1 style="margin: 0; font-size: 28px;">⚠️ Pago No Verificado</h1>
                  <p style="margin: 10px 0 0 0; opacity: 0.9;">Necesitamos que verifiques tu comprobante</p>
                </div>
                <div class="content">
                  <p>Hola <strong>${ticket.buyer_name}</strong>,</p>
                  <p>Lamentablemente, no pudimos verificar tu pago para el evento <strong>${ticket.events.title}</strong>.</p><p><strong>Fecha y hora: ${formatArgentinaDateTime(event.event_date)}</strong></p>
                  
                  <div class="reason-box">
                    <h3 style="margin-top: 0; color: #dc2626;">Motivo del rechazo:</h3>
                    <p style="margin: 0; font-size: 16px;"><strong>${reason}</strong></p>
                  </div>

                  ${
                    ticket.payment_receipt_url
                      ? `
                  <div class="info-box">
                    <h3 style="margin-top: 0; color: #6366f1;">📎 Comprobante enviado:</h3>
                    ${/\.pdf($|\?)/i.test(ticket.payment_receipt_url) ? `<p style="margin: 10px 0 0;"><a href="${ticket.payment_receipt_url}" style="color: #6366f1; font-weight: 600;">Ver comprobante (PDF)</a></p>` : `<img src="${ticket.payment_receipt_url}" alt="Comprobante" style="max-width: 100%; border-radius: 8px; margin-top: 10px;" />`}
                  </div>
                  `
                      : ""
                  }

                  <div class="info-box">
                    <h3 style="margin-top: 0; color: #6366f1;">¿Qué puedes hacer?</h3>
                    <ul style="margin: 10px 0; padding-left: 20px;">
                      <li>Verifica que el comprobante de pago sea correcto y esté completo</li>
                      <li>Asegúrate de que el monto pagado coincida con el precio de la entrada</li>
                      <li>Si el problema persiste, contacta con nosotros respondiendo a este email</li>
                    </ul>
                  </div>

                  <p>Si crees que esto es un error o necesitas ayuda, no dudes en contactarnos.</p>
                  
                  <div class="footer">
                    <p>Este email fue enviado por <strong>TekaTeka</strong></p>
                    <p>Este correo es automático y no recibe respuestas. Si tenés dudas, escribinos a <a href="mailto:consultas@tekateka.com.ar">consultas@tekateka.com.ar</a>.</p>
                  </div>
                </div>
              </div>
            </body>
          </html>
        `,
      })

      if (emailError) {
        console.error("[v0] Error al enviar email de rechazo:", redactForLog(emailError))
      } else {
        console.log("[v0] Email de rechazo enviado", { emailId: emailData?.id })
      }
    } catch (emailError) {
      console.error("[v0] Error al enviar email de rechazo:", redactForLog(emailError))
    }

    return NextResponse.json({
      success: true,
      message: "Ticket rechazado y email enviado",
    })
  } catch (error) {
    console.error("[v0] Error en reject-ticket:", error)
    return NextResponse.json({ error: "Error interno del servidor" }, { status: 500 })
  }
}
