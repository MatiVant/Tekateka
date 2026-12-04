// Reglas de los códigos de compra (promotion_codes). Archivo sin imports de
// servidor: lo usan las server actions del superadmin y la pantalla del cliente.
//
// Las reglas son las mismas que usa el organizador al crear un código y las que
// valida el checkout (create-ticket.ts / validate-promotion.ts):
//  - protocol: entrada gratis (discount_value = 100)
//  - 2x1: hay que comprar exactamente 2 entradas y se paga 1 (discount_value = 50)
//  - percentage: % de descuento (1 a 100)
//  - fixed: $ de descuento
//  - fixed_price: la entrada cuesta exactamente discount_value $ (script 048)

export const PROMOTION_TYPES = ["percentage", "fixed", "fixed_price", "2x1", "protocol"] as const
export type PromotionType = (typeof PROMOTION_TYPES)[number]

export const PROMOTION_TYPE_LABELS: Record<PromotionType, string> = {
  percentage: "Descuento: porcentaje (%)",
  fixed: "Descuento: monto fijo ($ menos)",
  fixed_price: "Precio fijo ($ por entrada)",
  "2x1": "2x1 (pagás 1, llevás 2)",
  protocol: "Protocolo (entrada gratis)",
}

export type PromotionCodeRow = {
  id: string
  event_id: string
  code: string
  promotion_type: PromotionType
  discount_value: number | string
  description: string | null
  category: string | null
  max_uses: number | null
  current_uses: number | null
  valid_from: string | null
  valid_until: string | null
  is_active: boolean | null
  created_at: string | null
}

export type PromotionCodeValues = {
  code: string
  promotion_type: PromotionType
  discount_value: number
  description: string | null
  category: string | null
  max_uses: number | null
  valid_from: string
  valid_until: string
}

const CODE_PATTERN = /^[A-Z0-9_-]{2,40}$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

type FieldReader = { get(name: string): FormDataEntryValue | null }

const text = (value: FormDataEntryValue | null) => String(value ?? "").replace(/\s+/g, " ").trim()

export function isPromotionType(value: string): value is PromotionType {
  return (PROMOTION_TYPES as readonly string[]).includes(value)
}

export function parsePromotionCodeValues(form: FieldReader): { ok: true; values: PromotionCodeValues } | { ok: false; error: string } {
  const code = text(form.get("code")).toUpperCase()
  if (!CODE_PATTERN.test(code)) return { ok: false, error: "El código usa 2 a 40 letras, números, guión o guión bajo, sin espacios" }

  const type = text(form.get("promotion_type"))
  if (!isPromotionType(type)) return { ok: false, error: "Elegí un tipo de código" }

  let discountValue: number
  if (type === "protocol") discountValue = 100
  else if (type === "2x1") discountValue = 50
  else {
    discountValue = Number.parseFloat(text(form.get("discount_value")).replace(",", "."))
    if (!Number.isFinite(discountValue) || discountValue <= 0) {
      return { ok: false, error: type === "fixed_price" ? "Ingresá el precio de la entrada (mayor a $0). Para entradas gratis usá Protocolo." : "Ingresá un valor mayor a 0" }
    }
    if (type === "percentage" && discountValue > 100) return { ok: false, error: "El porcentaje no puede ser mayor a 100" }
    if (discountValue > 100_000_000) return { ok: false, error: "El valor es demasiado grande" }
  }

  const description = text(form.get("description"))
  const category = text(form.get("category"))
  if (description.length > 200) return { ok: false, error: "La descripción puede tener hasta 200 caracteres" }
  if (category.length > 60) return { ok: false, error: "La categoría puede tener hasta 60 caracteres" }

  const maxUsesRaw = text(form.get("max_uses"))
  let maxUses: number | null = null
  if (maxUsesRaw) {
    maxUses = Number.parseInt(maxUsesRaw, 10)
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100_000) return { ok: false, error: "El máximo de usos tiene que ser un número entero mayor a 0" }
  }

  const validFrom = text(form.get("valid_from"))
  const validUntil = text(form.get("valid_until"))
  if (!DATE_PATTERN.test(validFrom) || !DATE_PATTERN.test(validUntil)) return { ok: false, error: "Completá las fechas de validez" }
  if (validUntil < validFrom) return { ok: false, error: "La fecha 'hasta' no puede ser anterior a la fecha 'desde'" }

  return {
    ok: true,
    values: {
      code,
      promotion_type: type,
      discount_value: discountValue,
      description: description || null,
      category: category || null,
      max_uses: maxUses,
      valid_from: validFrom,
      valid_until: validUntil,
    },
  }
}

export function describePromotionCode(code: Pick<PromotionCodeRow, "promotion_type" | "discount_value">): string {
  const value = Number(code.discount_value)
  const money = (amount: number) => `$${amount.toLocaleString("es-AR", { maximumFractionDigits: 2 })}`
  switch (code.promotion_type) {
    case "percentage":
      return `${value}% de descuento`
    case "fixed":
      return `${money(value)} de descuento`
    case "fixed_price":
      return `Precio fijo: ${money(value)} por entrada (1 por compra)`
    case "2x1":
      return "2x1: se compran exactamente 2 entradas y se paga el precio de 1"
    case "protocol":
      return "Entrada gratis (protocolo, 1 por compra)"
    default:
      return ""
  }
}
