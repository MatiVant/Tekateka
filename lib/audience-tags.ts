import { createClient as createAdminClient } from "@/lib/supabase/admin"

export type AudienceTagOption = {
  id: string
  name: string
  active: boolean
}

// Lectura para Server Components. Vive fuera de un archivo "use server"
// para no invocar una server action durante el render.
export async function getAudienceTags(): Promise<AudienceTagOption[]> {
  try {
    const supabase = createAdminClient()
    const { data, error } = await supabase.from("audience_tag_options").select("id, name, active").order("name")
    if (error) {
      console.error("[audience-tags] getAudienceTags:", error.code, error.message)
      return []
    }
    return (data ?? []).map((row) => ({ id: row.id, name: row.name, active: Boolean(row.active) }))
  } catch (error) {
    console.error("[audience-tags] getAudienceTags:", error)
    return []
  }
}
