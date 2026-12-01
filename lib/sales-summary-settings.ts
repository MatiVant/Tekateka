import { createClient as createAdminClient } from "@/lib/supabase/admin"
import type { SalesSummaryFrequency } from "@/lib/sales-summary"

const defaultSettings = { frequency: "monthly" as SalesSummaryFrequency }

// Lectura para Server Components. Vive fuera de un archivo "use server"
// para no invocar una server action durante el render.
export async function getSalesSummarySettings() {
  try {
    const supabase = createAdminClient()
    const { data, error } = await supabase.from("platform_settings").select("value").eq("key", "sales_summary").maybeSingle()
    if (error) {
      console.error("[sales-summary] getSalesSummarySettings:", error.code, error.message)
      return defaultSettings
    }
    const frequency = data?.value && typeof data.value === "object" && "frequency" in data.value ? data.value.frequency : defaultSettings.frequency
    return { frequency: (frequency === "weekly" || frequency === "biweekly" || frequency === "off" ? frequency : "monthly") as SalesSummaryFrequency }
  } catch (error) {
    console.error("[sales-summary] getSalesSummarySettings:", error)
    return defaultSettings
  }
}
