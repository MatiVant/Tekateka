import { notFound } from "next/navigation"
import { createClient } from "@/lib/supabase/admin"
import { createClient as createServerClient } from "@/lib/supabase/server"
import { TicketDetails } from "@/components/verify/ticket-details"
import { TicketDoorCheckIn } from "@/components/verify/ticket-door-check-in"
import { fetchAttendeeNameByQr } from "@/lib/attendee-name"
import { hasSuperadminAccess } from "@/lib/superadmin-access"

export default async function PublicTicketPage({ params }: { params: Promise<{ qrCode: string }> }) {
  const { qrCode } = await params
  const decodedQr = decodeURIComponent(qrCode)
  const supabase = createClient()
  const { data: ticket } = await supabase
    .from("tickets")
    .select("id, event_id, buyer_name, buyer_email, qr_code, status, purchased_at, verified_at, ticket_tiers(name), events(id, title, event_date, venue, organizer_id)")
    .eq("qr_code", decodedQr)
    .maybeSingle()

  if (!ticket) notFound()
  const event = Array.isArray(ticket.events) ? ticket.events[0] : ticket.events
  if (!event) notFound()
  const tier = Array.isArray(ticket.ticket_tiers) ? ticket.ticket_tiers[0] : ticket.ticket_tiers
  const attendeeName = await fetchAttendeeNameByQr(supabase, decodedQr)

  let canCheckIn = false
  const serverSupabase = await createServerClient()
  const { data: { user } } = await serverSupabase.auth.getUser()
  if (user) {
    const { data: profile } = await serverSupabase.from("profiles").select("role").eq("id", user.id).maybeSingle()
    canCheckIn = hasSuperadminAccess(user.email, profile?.role) || event.organizer_id === user.id
  }

  return (
    <main className="min-h-screen bg-muted/30 px-4 py-10">
      <div className="mx-auto max-w-xl">
        <h1 className="mb-6 text-center text-2xl font-bold">Entrada digital</h1>
        {canCheckIn && (
          <TicketDoorCheckIn
            ticketId={ticket.id}
            qrCode={ticket.qr_code}
            initialStatus={ticket.status}
            verifiedAt={ticket.verified_at ?? null}
            attendeeName={attendeeName}
            buyerName={ticket.buyer_name}
            tierName={tier?.name ?? null}
          />
        )}
        <TicketDetails ticket={{ ...ticket, attendee_name: attendeeName, events: event }} />
      </div>
    </main>
  )
}

export async function generateMetadata({ params }: { params: Promise<{ qrCode: string }> }) {
  const { qrCode } = await params
  const supabase = createClient()
  const { data: ticket } = await supabase.from("tickets").select("events(title)").eq("qr_code", decodeURIComponent(qrCode)).maybeSingle()
  const event = Array.isArray(ticket?.events) ? ticket.events[0] : ticket?.events
  return { title: event?.title ? `Entrada - ${event.title}` : "Entrada digital" }
}
