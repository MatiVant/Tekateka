import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/admin"
import { requireAuth } from "@/lib/auth"
import { getPublicSiteUrl } from "@/lib/mercadopago"

export async function GET(request: Request) {
  const siteUrl = getPublicSiteUrl(request)
  const { authorized, user, profile } = await requireAuth(["organizer", "superadmin"])
  if (!authorized || !user) return NextResponse.redirect(new URL("/auth/login", siteUrl))

  if (profile?.role !== "superadmin") {
    return NextResponse.redirect(new URL("/admin?mp_error=unavailable", siteUrl))
  }

  const supabase = createClient()
  const { error } = await supabase.from("mercadopago_connections").delete().eq("producer_id", user.id)
  if (error) return NextResponse.redirect(new URL("/admin?mp_error=disconnect", siteUrl))

  return NextResponse.redirect(new URL("/admin?mp_disconnected=true", siteUrl))
}
