"use client"

import { useCallback, useMemo, useRef, useState, useTransition } from "react"
import { toast } from "sonner"
import { Loader2 } from "lucide-react"
import {
  createSuperadminPromotionCode,
  deleteSuperadminPromotionCode,
  setSuperadminPromotionCodeActive,
  updateSuperadminPromotionCode,
} from "@/app/actions/superadmin-promotion-codes"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  PROMOTION_TYPES,
  PROMOTION_TYPE_LABELS,
  describePromotionCode,
  isPromotionType,
  type PromotionCodeRow,
  type PromotionType,
} from "@/lib/promotion-codes"

type EventOption = { id: string; title: string | null; event_date: string | null; status: string | null }

type FormDefaults = {
  code: string
  promotion_type: PromotionType
  discount_value: string
  description: string
  category: string
  max_uses: string
  valid_from: string
  valid_until: string
}

function todayInArgentina() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" })
}

function dayOf(value: string | null | undefined) {
  return value ? value.slice(0, 10) : ""
}

function eventLabel(event: EventOption) {
  const date = dayOf(event.event_date)
  return `${event.title ?? "Sin título"}${date ? ` · ${date}` : ""}`
}

function defaultsFromCode(code: PromotionCodeRow): FormDefaults {
  return {
    code: code.code,
    promotion_type: isPromotionType(code.promotion_type) ? code.promotion_type : "percentage",
    discount_value: code.promotion_type === "protocol" || code.promotion_type === "2x1" ? "" : String(Number(code.discount_value)),
    description: code.description ?? "",
    category: code.category ?? "",
    max_uses: code.max_uses ? String(code.max_uses) : "",
    valid_from: dayOf(code.valid_from),
    valid_until: dayOf(code.valid_until),
  }
}

function CodeForm({
  eventId,
  codeId,
  defaults,
  onDone,
  onCancel,
}: {
  eventId: string
  codeId?: string
  defaults: FormDefaults
  onDone: () => void
  onCancel: () => void
}) {
  const [isPending, startTransition] = useTransition()
  const [type, setType] = useState<PromotionType>(defaults.promotion_type)
  const prefix = codeId ? `promo-${codeId}` : "promo-new"
  const needsValue = type !== "2x1" && type !== "protocol"

  const submit = (formData: FormData) => {
    formData.set("event_id", eventId)
    if (codeId) formData.set("id", codeId)
    startTransition(async () => {
      try {
        const result = codeId ? await updateSuperadminPromotionCode(formData) : await createSuperadminPromotionCode(formData)
        if (result.ok) {
          toast.success(codeId ? "Código actualizado" : "Código creado")
          onDone()
        } else {
          toast.error(result.error)
        }
      } catch {
        toast.error("No se pudo guardar el código")
      }
    })
  }

  return (
    <form action={submit} className="grid gap-3 rounded-md border bg-muted/20 p-3 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor={`${prefix}-code`}>Código</Label>
        <Input id={`${prefix}-code`} name="code" required maxLength={40} defaultValue={defaults.code} placeholder="2X1" className="uppercase" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${prefix}-type`}>Tipo</Label>
        <select
          id={`${prefix}-type`}
          name="promotion_type"
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          value={type}
          onChange={(event) => setType(event.target.value as PromotionType)}
        >
          {PROMOTION_TYPES.map((value) => (
            <option key={value} value={value}>{PROMOTION_TYPE_LABELS[value]}</option>
          ))}
        </select>
      </div>
      {needsValue && (
        <div className="space-y-1.5">
          <Label htmlFor={`${prefix}-value`}>
            {type === "percentage" ? "Porcentaje (%)" : type === "fixed_price" ? "Precio de la entrada con este código ($)" : "Descuento ($)"}
          </Label>
          <Input id={`${prefix}-value`} name="discount_value" type="number" min="0" step={type === "percentage" ? "1" : "0.01"} required defaultValue={defaults.discount_value} />
        </div>
      )}
      {type === "2x1" && (
        <p className="text-xs text-muted-foreground sm:col-span-2">
          2x1: quien lo use tiene que comprar exactamente 2 entradas y paga el precio de 1 (cada entrada sale a la mitad). Es la lógica que ya valida el checkout.
        </p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor={`${prefix}-from`}>Válido desde</Label>
        <Input id={`${prefix}-from`} name="valid_from" type="date" required defaultValue={defaults.valid_from} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${prefix}-until`}>Válido hasta</Label>
        <Input id={`${prefix}-until`} name="valid_until" type="date" required defaultValue={defaults.valid_until} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${prefix}-max`}>Máximo de usos (vacío = ilimitado)</Label>
        <Input id={`${prefix}-max`} name="max_uses" type="number" min="1" defaultValue={defaults.max_uses} placeholder="Ilimitado" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${prefix}-category`}>Categoría (opcional)</Label>
        <Input id={`${prefix}-category`} name="category" maxLength={60} defaultValue={defaults.category} placeholder="Invitados" />
      </div>
      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor={`${prefix}-description`}>Descripción (opcional)</Label>
        <Input id={`${prefix}-description`} name="description" maxLength={200} defaultValue={defaults.description} placeholder="2x1 para amigos" />
      </div>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <Button type="submit" disabled={isPending}>
          {isPending && <Loader2 className="mr-2 size-4 animate-spin" />}
          {codeId ? "Guardar cambios" : "Crear código"}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={isPending}>Cancelar</Button>
      </div>
    </form>
  )
}

export function SuperadminPromotionCodes({ events }: { events: EventOption[] }) {
  const [filter, setFilter] = useState("")
  const [eventId, setEventId] = useState("")
  const [codes, setCodes] = useState<PromotionCodeRow[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [creating, setCreating] = useState<FormDefaults | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const latestRequest = useRef(0)

  const selectedEvent = useMemo(() => events.find((event) => event.id === eventId) ?? null, [events, eventId])
  const visibleEvents = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    if (!needle) return events
    return events.filter((event) => eventLabel(event).toLowerCase().includes(needle) || event.id === eventId)
  }, [events, filter, eventId])

  const loadCodes = useCallback(async (id: string) => {
    const request = ++latestRequest.current
    setIsLoading(true)
    setLoadError(null)
    try {
      const response = await fetch(`/api/superadmin/promotion-codes?eventId=${encodeURIComponent(id)}`, { cache: "no-store" })
      const body = (await response.json().catch(() => null)) as { codes?: PromotionCodeRow[]; error?: string } | null
      if (!response.ok) throw new Error(body?.error ?? "No se pudieron cargar los códigos")
      if (request === latestRequest.current) setCodes(body?.codes ?? [])
    } catch (error) {
      if (request === latestRequest.current) {
        setCodes([])
        setLoadError(error instanceof Error ? error.message : "No se pudieron cargar los códigos")
      }
    } finally {
      if (request === latestRequest.current) setIsLoading(false)
    }
  }, [])

  const selectEvent = (id: string) => {
    setEventId(id)
    setCreating(null)
    setEditingId(null)
    setCodes([])
    if (id) void loadCodes(id)
  }

  const openCreate = (preset?: Partial<FormDefaults>) => {
    setEditingId(null)
    setCreating({
      code: "",
      promotion_type: "percentage",
      discount_value: "",
      description: "",
      category: "",
      max_uses: "",
      valid_from: todayInArgentina(),
      valid_until: dayOf(selectedEvent?.event_date),
      ...preset,
    })
  }

  const refresh = () => {
    setCreating(null)
    setEditingId(null)
    if (eventId) void loadCodes(eventId)
  }

  const toggleActive = async (code: PromotionCodeRow) => {
    setBusyId(code.id)
    try {
      const result = await setSuperadminPromotionCodeActive(code.id, !code.is_active)
      if (result.ok) {
        toast.success(code.is_active ? "Código desactivado" : "Código activado")
        refresh()
      } else toast.error(result.error)
    } catch {
      toast.error("No se pudo cambiar el estado del código")
    } finally {
      setBusyId(null)
    }
  }

  const remove = async (code: PromotionCodeRow) => {
    if (!window.confirm(`¿Borrar el código ${code.code}? Si ya se usó, mejor desactivarlo.`)) return
    setBusyId(code.id)
    try {
      const result = await deleteSuperadminPromotionCode(code.id)
      if (result.ok) {
        toast.success("Código borrado")
        refresh()
      } else toast.error(result.error)
    } catch {
      toast.error("No se pudo borrar el código")
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Cargá y administrá los códigos de compra de cualquier evento, aunque no seas el dueño. Los códigos se validan en el checkout con las mismas reglas de siempre.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="promo-event-filter">Buscar evento</Label>
          <Input id="promo-event-filter" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Ahora y acá" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="promo-event-select">Evento</Label>
          <select
            id="promo-event-select"
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            value={eventId}
            onChange={(event) => selectEvent(event.target.value)}
          >
            <option value="">Elegí un evento</option>
            {visibleEvents.map((event) => (
              <option key={event.id} value={event.id}>{eventLabel(event)}</option>
            ))}
          </select>
        </div>
      </div>

      {selectedEvent && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => openCreate()}>Nuevo código</Button>
            <Button size="sm" variant="outline" onClick={() => openCreate({ code: "2X1", promotion_type: "2x1", description: "2x1" })}>
              Código 2x1 rápido
            </Button>
          </div>

          {creating && <CodeForm key={`new-${creating.code}-${creating.promotion_type}`} eventId={selectedEvent.id} defaults={creating} onDone={refresh} onCancel={() => setCreating(null)} />}

          {isLoading && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Cargando códigos...</p>}
          {loadError && <p className="text-sm text-destructive">{loadError}</p>}
          {!isLoading && !loadError && codes.length === 0 && <p className="text-sm text-muted-foreground">Este evento todavía no tiene códigos.</p>}

          <div className="space-y-2">
            {codes.map((code) =>
              editingId === code.id ? (
                <CodeForm key={code.id} eventId={code.event_id} codeId={code.id} defaults={defaultsFromCode(code)} onDone={refresh} onCancel={() => setEditingId(null)} />
              ) : (
                <div key={code.id} className={`flex flex-col gap-3 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between ${code.is_active ? "" : "opacity-60"}`}>
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-semibold">
                      {code.code}
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{code.is_active ? "Activo" : "Inactivo"}</span>
                    </p>
                    <p className="text-sm text-muted-foreground">{describePromotionCode(code)}</p>
                    {code.category && <p className="text-xs text-muted-foreground">Categoría: {code.category}</p>}
                    {code.description && <p className="text-xs text-muted-foreground">{code.description}</p>}
                    <p className="text-xs text-muted-foreground">
                      Usos: {code.current_uses ?? 0}{code.max_uses ? `/${code.max_uses}` : ""} · Válido {dayOf(code.valid_from)} a {dayOf(code.valid_until)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" disabled={busyId === code.id} onClick={() => { setCreating(null); setEditingId(code.id) }}>Editar</Button>
                    <Button size="sm" variant="outline" disabled={busyId === code.id} onClick={() => void toggleActive(code)}>
                      {code.is_active ? "Desactivar" : "Activar"}
                    </Button>
                    <Button size="sm" variant="destructive" disabled={busyId === code.id} onClick={() => void remove(code)}>Borrar</Button>
                  </div>
                </div>
              ),
            )}
          </div>
        </div>
      )}
    </div>
  )
}
