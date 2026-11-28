"use client"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { CheckCircle, XCircle, Clock, Search, Eye, ExternalLink, FileText, Mail, Filter, MessageCircle, Send, FileDown, Share2, FileSpreadsheet, ChevronDown, ChevronRight, ChevronUp, RotateCcw, Loader2 } from "lucide-react"
import { restoreUsedTicket } from "@/app/actions/restore-used-ticket"
import { createClient } from "@/lib/supabase/client"
import { useRouter } from "next/navigation"
import { Fragment, useState, useMemo } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { formatCurrency } from "@/lib/format"
import { handleNetworkError } from "@/lib/network-error-handler"
import { useToast } from "@/hooks/use-toast"
import { getPaymentStatusLabel, getTicketStatusLabel } from "@/lib/payment-status"
import { AdminReceiptUpload } from "@/components/admin/admin-receipt-upload"
import { isAwaitingApproval, isRejectedApproval } from "@/lib/ticket-approval"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

interface TicketPromotion {
  id: string
  promotion_code_id: string
  original_price: number
  discount_amount: number
  final_price: number
  promotion_codes: {
    code: string
    promotion_type: string
    discount_value: number
  }
}

interface TicketTier {
  id: string
  name: string
  promotion_type?: "standard" | "2x1"
}

interface Ticket {
  id: string
  buyer_name: string
  attendee_name?: string | null
  buyer_email: string
  buyer_phone?: string | null
  qr_code: string
  status: string
  payment_status?: "pending" | "submitted" | "approved" | "rejected"
  purchased_at: string
  payment_receipt_url?: string
  payment_notes?: string
  rejection_reason?: string
  tier_id?: string
  final_price?: number
  payment_method?: "mercado_pago" | "external_link" | "transfer" | "free" | null
  payment_provider?: string | null
  charged_amount?: number
  payment_fee_amount?: number
  net_amount?: number
  purchase_group_id?: string | null
  payment_id?: string | null
  mercado_pago_reference?: string | null
  cancellation_request_status?: "pending" | "approved" | "rejected" | null
  cancellation_request_reason?: string | null
  events: {
    id: string
    title: string
    price: number
  }
  ticket_tiers?: TicketTier | null
  ticket_promotions?: TicketPromotion[]
}

interface TicketPurchaseGroup {
  key: string
  tickets: Ticket[]
  unitTotal: number
  perTicketPrice: number | null
  purchaseTotal: number
}

function summarizePurchaseGroup(key: string, tickets: Ticket[]): TicketPurchaseGroup {
  const ticketPrices = tickets.map((ticket) => Number(ticket.final_price ?? ticket.events.price ?? 0))
  const unitTotal = ticketPrices.reduce((sum, price) => sum + price, 0)
  const perTicketPrice = ticketPrices.every((price) => price === ticketPrices[0]) ? ticketPrices[0] : null
  const purchaseTotal = tickets.reduce(
    (sum, ticket) => sum + Number(ticket.charged_amount ?? ticket.final_price ?? ticket.events.price ?? 0),
    0,
  )

  return { key, tickets, unitTotal, perTicketPrice, purchaseTotal }
}

function isTwoForOneTicket(ticket: Ticket) {
  const tierIsTwoForOne = ticket.ticket_tiers?.promotion_type === "2x1"
  const promotionIsTwoForOne = ticket.ticket_promotions?.some((promotion) => {
    const promotionType = promotion.promotion_codes.promotion_type.toLowerCase().replace(/[-_\s]/g, "")
    return promotionType === "2x1" || promotionType === "twoforone"
  }) ?? false
  return tierIsTwoForOne || promotionIsTwoForOne
}

function isConfirmedTicket(ticket: Ticket) {
  return ticket.status !== "cancelled" &&
    (ticket.status === "confirmed" || ticket.status === "used" || ticket.payment_status === "approved")
}

function isSaleTicket(ticket: Ticket) {
  return ticket.status !== "cancelled" &&
    (ticket.payment_status === "approved" || Boolean(ticket.payment_receipt_url))
}

function getTicketListView(ticket: Ticket): TicketListView {
  if (ticket.status === "cancelled") return "cancelled"
  return isConfirmedTicket(ticket) ? "confirmed" : "pending"
}

function groupTicketsByPurchase(tickets: Ticket[]): TicketPurchaseGroup[] {
  const groups = new Map<string, Ticket[]>()

  for (const ticket of tickets) {
    const key = ticket.purchase_group_id
      ? `purchase:${ticket.purchase_group_id}`
      : ticket.payment_id
        ? `payment:${ticket.payment_id}`
        : ticket.payment_receipt_url
          ? `receipt:${ticket.events.id}:${ticket.buyer_email.trim().toLowerCase()}:${ticket.payment_receipt_url}`
          : `ticket:${ticket.id}`
    groups.set(key, [...(groups.get(key) ?? []), ticket])
  }

  return Array.from(groups, ([key, purchaseTickets]) => {
    const ticketPrices = purchaseTickets.map((ticket) => Number(ticket.final_price ?? ticket.events.price ?? 0))
    const unitTotal = ticketPrices.reduce((sum, price) => sum + price, 0)
    const perTicketPrice = ticketPrices.every((price) => price === ticketPrices[0]) ? ticketPrices[0] : null
    const purchaseTotal = purchaseTickets.reduce(
      (sum, ticket) => sum + Number(ticket.charged_amount ?? ticket.final_price ?? ticket.events.price ?? 0),
      0,
    )

    return { key, tickets: purchaseTickets, unitTotal, perTicketPrice, purchaseTotal }
  })
}

interface EventOption {
  id: string
  title: string
}

type TicketListView = "confirmed" | "pending" | "cancelled"

interface DoorSale {
  id: string
  quantity: number
  unit_price: number | string
  buyer_name: string | null
  buyer_note: string | null
  created_at: string
}

interface AllTicketsTableProps {
  tickets: Ticket[] | undefined
  doorSales?: DoorSale[]
  events?: EventOption[]
  fixedEventId?: string
  canRestoreUsedTickets?: boolean
  initialView?: TicketListView
}

export function AllTicketsTable({ tickets: ticketsProp, doorSales = [], events, fixedEventId, canRestoreUsedTickets = false, initialView = "confirmed" }: AllTicketsTableProps) {
  const router = useRouter()
  const { toast } = useToast()
  const [loadingId, setLoadingId] = useState<string | null>(null)
  const [isBulkLoading, setIsBulkLoading] = useState(false)
  const [searchTerm, setSearchTerm] = useState("")
  const [selectedEventId, setSelectedEventId] = useState(fixedEventId || "all")
  const [listView, setListView] = useState<TicketListView>(initialView)
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null)
  const [ticketToMarkUsed, setTicketToMarkUsed] = useState<Ticket | null>(null)
  const [ticketToRestoreUsed, setTicketToRestoreUsed] = useState<Ticket | null>(null)
  const [ticketToRestoreRejected, setTicketToRestoreRejected] = useState<Ticket | null>(null)
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [isRejectDialogOpen, setIsRejectDialogOpen] = useState(false)
  const [rejectionReason, setRejectionReason] = useState("")
  const [isReceiptDialogOpen, setIsReceiptDialogOpen] = useState(false)
  const [selectedReceipt, setSelectedReceipt] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [expandedPurchaseGroups, setExpandedPurchaseGroups] = useState<Set<string>>(new Set())
  const [isBulkRejectDialogOpen, setIsBulkRejectDialogOpen] = useState(false)
  const [bulkRejectionReason, setBulkRejectionReason] = useState("")
  const [statusOverrides, setStatusOverrides] = useState<Record<string, Partial<Ticket>>>({})
  const tickets = useMemo(
    () => (Array.isArray(ticketsProp) ? ticketsProp : []).map((ticket) => (statusOverrides[ticket.id] ? { ...ticket, ...statusOverrides[ticket.id] } : ticket)),
    [ticketsProp, statusOverrides],
  )


  const exportGuestList = () => {
    const escapeCell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`
    const rows = filteredTickets.map((ticket, index) => {
      const isTwoForOne = ticket.ticket_promotions?.some((promotion) => promotion.promotion_codes.promotion_type === "2x1")
      const isFree = ticket.payment_method === "free" || Number(ticket.final_price) === 0
      const status = ticket.status === "confirmed" || ticket.payment_status === "approved" ? "Confirmada" : "Sin confirmar"
      return [index + 1, ticket.buyer_name, ticket.buyer_email, ticket.buyer_phone || "", ticket.qr_code, isFree ? "Gratis" : isTwoForOne ? "2x1" : "Paga", status]
    })
    const csv = [
      ["N.º", "Nombre", "Email", "Teléfono", "Código", "Tipo", "Estado"],
      ...rows,
    ].map((row) => row.map(escapeCell).join(";")).join("\r\n")
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = "lista-de-invitados.csv"
    link.click()
    URL.revokeObjectURL(url)
  }

  const exportSalesReport = async () => {
    if (filteredTickets.length === 0) return

    const [{ jsPDF }, { autoTable }] = await Promise.all([
      import("jspdf"),
      import("jspdf-autotable"),
    ])
    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" })
    const pageWidth = doc.internal.pageSize.getWidth()
    const pageHeight = doc.internal.pageSize.getHeight()
    const margin = 12
    const reportTitle = selectedEventId === "all"
      ? "Todos los eventos"
      : eventOptions.find((event) => event.id === selectedEventId)?.title ?? "Evento"
    const isConfirmedTicket = (ticket: Ticket) =>
      ticket.status !== "cancelled" &&
      (ticket.status === "confirmed" || ticket.status === "used" || ticket.payment_status === "approved")
    const confirmedTickets = filteredTickets.filter(isConfirmedTicket)
    const pendingTickets = filteredTickets.filter(
      (ticket) => ticket.status === "pending" && ticket.payment_status !== "approved",
    )
    const cancelledTickets = filteredTickets.filter((ticket) => ticket.status === "cancelled")
    const confirmedRevenue = confirmedTickets.reduce((total, ticket) => {
      if (ticket.payment_method === "free" || Number(ticket.final_price ?? ticket.events.price) === 0) return total
      return total + Number(ticket.charged_amount ?? ticket.final_price ?? ticket.events.price ?? 0)
    }, 0)
    const generatedAt = new Intl.DateTimeFormat("es-AR", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date())

    const drawPageHeader = (pageNumber: number) => {
      doc.setFillColor(244, 237, 223)
      doc.rect(0, 0, pageWidth, 31, "F")
      doc.setTextColor(74, 68, 57)
      doc.setFont("helvetica", "bold")
      doc.setFontSize(17)
      doc.text("INFORME DE ENTRADAS VENDIDAS", margin, 13)
      doc.setFont("helvetica", "normal")
      doc.setFontSize(9)
      doc.setTextColor(117, 105, 88)
      doc.text(reportTitle, margin, 20)
      doc.text(`Generado: ${generatedAt}`, pageWidth - margin, 20, { align: "right" })
      if (pageNumber === 1) {
        const cards = [
          { label: "ENTRADAS", value: String(filteredTickets.length) },
          { label: "CONFIRMADAS / USADAS", value: String(confirmedTickets.length) },
          { label: "PENDIENTES", value: String(pendingTickets.length) },
          { label: "CANCELADAS", value: String(cancelledTickets.length) },
        ]
        const gap = 4
        const cardWidth = (pageWidth - margin * 2 - gap * (cards.length - 1)) / cards.length
        cards.forEach((card, index) => {
          const x = margin + index * (cardWidth + gap)
          doc.setFillColor(250, 247, 240)
          doc.roundedRect(x, 35, cardWidth, 19, 2, 2, "F")
          doc.setTextColor(117, 105, 88)
          doc.setFont("helvetica", "bold")
          doc.setFontSize(7)
          doc.text(card.label, x + 4, 42)
          doc.setTextColor(24, 32, 45)
          doc.setFontSize(13)
          doc.text(card.value, x + 4, 50)
        })
        doc.setTextColor(83, 119, 101)
        doc.setFont("helvetica", "bold")
        doc.setFontSize(9)
        doc.text(`COBRADO EN ENTRADAS CONFIRMADAS: ${formatCurrency(confirmedRevenue)}`, margin, 61)
      }
    }

    const rows = filteredTickets.map((ticket, index) => {
      const isFree = ticket.payment_method === "free" || Number(ticket.final_price ?? ticket.events.price) === 0
      const isTwoForOne = ticket.ticket_promotions?.some(
        (promotion) => promotion.promotion_codes.promotion_type === "2x1",
      )
      const status = isConfirmedTicket(ticket)
        ? ticket.status === "used" ? "Usada" : "Confirmada"
        : getTicketStatusLabel(ticket.status)
      const paymentStatus = ticket.payment_status && ticket.payment_status !== "approved"
        ? ` · ${getPaymentStatusLabel(ticket.payment_status)}`
        : ""
      const purchaseDate = new Date(ticket.purchased_at)
      const formattedDate = Number.isNaN(purchaseDate.getTime())
        ? "—"
        : new Intl.DateTimeFormat("es-AR", { dateStyle: "short" }).format(purchaseDate)
      const contact = [ticket.buyer_email, ticket.buyer_phone].filter(Boolean).join("\n")
      const ticketType = ticket.ticket_tiers?.name || (isTwoForOne ? "2x1" : isFree ? "Gratis" : "General")
      const amount = isFree
        ? "Gratis"
        : formatCurrency(
            isConfirmedTicket(ticket)
              ? ticket.charged_amount ?? ticket.final_price ?? ticket.events.price
              : ticket.final_price ?? ticket.events.price,
          )

      return [
        String(index + 1),
        formattedDate,
        ticket.events.title,
        ticket.buyer_name,
        contact || "—",
        ticket.qr_code,
        ticketType,
        amount,
        `${status}${paymentStatus}`,
      ]
    })

    drawPageHeader(1)
    autoTable(doc, {
      head: [["N.º", "Fecha", "Evento", "Comprador", "Contacto", "Código", "Categoría", "Importe", "Estado"]],
      body: rows,
      startY: 66,
      margin: { top: 66, right: margin, bottom: 14, left: margin },
      theme: "grid",
      styles: {
        font: "helvetica",
        fontSize: 7.5,
        cellPadding: 2.4,
        textColor: [74, 68, 57],
        lineColor: [231, 220, 200],
        lineWidth: 0.15,
        overflow: "linebreak",
        valign: "middle",
      },
      headStyles: {
        fillColor: [105, 137, 117],
        textColor: [255, 255, 255],
        fontStyle: "bold",
        minCellHeight: 8,
      },
      alternateRowStyles: { fillColor: [250, 247, 240] },
      columnStyles: {
        0: { cellWidth: 9, halign: "center" },
        1: { cellWidth: 19 },
        2: { cellWidth: 36 },
        3: { cellWidth: 34 },
        4: { cellWidth: 49 },
        5: { cellWidth: 27 },
        6: { cellWidth: 25 },
        7: { cellWidth: 25, halign: "right" },
        8: { cellWidth: 27 },
      },
      didDrawPage: (data) => {
        if (data.pageNumber > 1) drawPageHeader(data.pageNumber)
        doc.setDrawColor(231, 220, 200)
        doc.line(margin, pageHeight - 10, pageWidth - margin, pageHeight - 10)
        doc.setTextColor(117, 105, 88)
        doc.setFont("helvetica", "normal")
        doc.setFontSize(7)
        doc.text("Informe generado desde la administración de eventos", margin, pageHeight - 5)
        doc.text(`Página ${data.pageNumber}`, pageWidth - margin, pageHeight - 5, { align: "right" })
      },
    })

    const fileName = reportTitle
      .normalize("NFD")
      .replace(/[\\u0300-\\u036f]/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase() || "eventos"
    doc.save(`informe-entradas-${fileName}.pdf`)
  }

  const shareTicketImage = async () => {
    const canvas = document.createElement("canvas")
    const width = 1200
    const rowHeight = 58
    const height = 150 + filteredTickets.length * rowHeight
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext("2d")
    if (!context) return
    context.fillStyle = "#ffffff"
    context.fillRect(0, 0, width, height)
    context.fillStyle = "#111111"
    context.font = "bold 32px Arial"
    context.fillText("Lista de entradas", 48, 52)
    context.font = "20px Arial"
    context.fillStyle = "#555555"
    context.fillText(selectedEventId !== "all" ? eventOptions.find((event) => event.id === selectedEventId)?.title ?? "" : "Entradas filtradas", 48, 86)
    context.fillStyle = "#f1f1f1"
    context.fillRect(40, 110, width - 80, 38)
    context.fillStyle = "#111111"
    context.font = "bold 17px Arial"
    context.fillText("N.º", 52, 136)
    context.fillText("Nombre", 105, 136)
    context.fillText("Código", 560, 136)
    context.fillText("Tipo", 820, 136)
    context.fillText("Estado", 965, 136)
    filteredTickets.forEach((ticket, index) => {
      const isTwoForOne = ticket.ticket_promotions?.some((promotion) => promotion.promotion_codes.promotion_type === "2x1")
      const isFree = ticket.payment_method === "free" || Number(ticket.final_price) === 0
      const status = ticket.status === "confirmed" || ticket.payment_status === "approved" ? "Confirmada" : "Sin confirmar"
      const y = 178 + index * rowHeight
      context.fillStyle = index % 2 === 0 ? "#ffffff" : "#fafafa"
      context.fillRect(40, y - 25, width - 80, rowHeight)
      context.fillStyle = "#222222"
      context.font = "16px Arial"
      context.fillText(String(index + 1), 52, y)
      context.fillText(ticket.buyer_name.slice(0, 42), 105, y)
      context.font = "15px monospace"
      context.fillText(ticket.qr_code, 560, y)
      context.font = "16px Arial"
      context.fillText(isFree ? "Gratis" : isTwoForOne ? "2x1" : "Paga", 820, y)
      context.fillText(status, 965, y)
    })
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"))
    if (!blob) return
    const file = new File([blob], "lista-de-entradas.png", { type: "image/png" })
    if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
      await navigator.share({ title: "Lista de entradas", text: "Lista de entradas", files: [file] })
      return
    }
    const downloadUrl = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = downloadUrl
    link.download = file.name
    link.click()
    URL.revokeObjectURL(downloadUrl)
  }

  const openWhatsApp = (ticket: Ticket) => {
    if (!ticket.buyer_phone) return
    const phone = ticket.buyer_phone.replace(/[^\\d+]/g, "").replace(/^00/, "+")
    const normalizedPhone = phone.startsWith("+") ? phone.slice(1) : phone.startsWith("54") ? phone : `54${phone.replace(/^0/, "")}`
    const message = `Hola ${ticket.buyer_name}, te escribimos por tu entrada para ${ticket.events.title}.`
    window.open(`https://wa.me/${normalizedPhone}?text=${encodeURIComponent(message)}`, "_blank", "noopener,noreferrer")
  }

  const eventOptions: EventOption[] = (() => {
    if (events && events.length > 0) return events
    const map = new Map<string, EventOption>()
    ;(tickets ?? []).forEach((ticket) => {
      if (ticket.events?.id) map.set(ticket.events.id, { id: ticket.events.id, title: ticket.events.title })
    })
    return Array.from(map.values()).sort((a, b) => a.title.localeCompare(b.title))
  })()

  const allPurchaseGroups = useMemo(
    () => groupTicketsByPurchase(Array.isArray(tickets) ? tickets : []),
    [tickets],
  )

  const scopedPurchaseGroups = useMemo(() => {
    const search = searchTerm.trim().toLowerCase()
    return allPurchaseGroups.flatMap((group) => {
      const matchingTickets = group.tickets.filter((ticket) => {
        if (selectedEventId !== "all" && ticket.events?.id !== selectedEventId) return false
        if (!search) return true
        return (
          ticket.buyer_name.toLowerCase().includes(search) ||
          (ticket.attendee_name ?? "").toLowerCase().includes(search) ||
          ticket.buyer_email.toLowerCase().includes(search) ||
          ticket.qr_code.toLowerCase().includes(search) ||
          ticket.events.title.toLowerCase().includes(search)
        )
      })
      return matchingTickets.length ? [summarizePurchaseGroup(group.key, matchingTickets)] : []
    })
  }, [allPurchaseGroups, searchTerm, selectedEventId])

  const scopedTickets = scopedPurchaseGroups.flatMap((group) => group.tickets)
  const saleTickets = scopedTickets.filter(isSaleTicket)
  const doorTicketCount = doorSales.reduce((total, sale) => total + (Number(sale.quantity) || 0), 0)
  const doorSalesAmount = doorSales.reduce((total, sale) => total + (Number(sale.quantity) || 0) * (Number(sale.unit_price) || 0), 0)
  const soldAmount = groupTicketsByPurchase(saleTickets).reduce((total, group) => total + group.purchaseTotal, 0) + doorSalesAmount
  const ticketCounts = {
    confirmed: scopedTickets.filter((ticket) => getTicketListView(ticket) === "confirmed").length,
    pending: scopedTickets.filter((ticket) => getTicketListView(ticket) === "pending").length,
    cancelled: scopedTickets.filter((ticket) => getTicketListView(ticket) === "cancelled").length,
  }
  const visiblePurchaseGroups = scopedPurchaseGroups.flatMap((group) => {
    const matchingTickets = group.tickets.filter((ticket) => getTicketListView(ticket) === listView)
    return matchingTickets.length ? [summarizePurchaseGroup(group.key, matchingTickets)] : []
  })
  const filteredTickets = visiblePurchaseGroups.flatMap((group) => group.tickets)

  const toggleSelected = (ticketId: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(ticketId)
      else next.delete(ticketId)
      return next
    })
  }

  const toggleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedIds(new Set(filteredTickets.map((t) => t.id)))
    } else {
      setSelectedIds(new Set())
    }
  }

  const togglePurchaseSelection = (group: TicketPurchaseGroup, checked: boolean) => {
    setSelectedIds((previous) => {
      const next = new Set(previous)
      group.tickets.forEach((ticket) => {
        if (checked) next.add(ticket.id)
        else next.delete(ticket.id)
      })
      return next
    })
  }

  const togglePurchaseExpanded = (groupKey: string) => {
    setExpandedPurchaseGroups((previous) => {
      const next = new Set(previous)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }

  const allVisibleSelected = filteredTickets.length > 0 && filteredTickets.every((t) => selectedIds.has(t.id))

  const handleBulkApprove = async () => {
    const ids = Array.from(selectedIds)
    if (ids.length === 0 || isBulkLoading || loadingId) return
    setIsBulkLoading(true)
    try {
      const results: Array<{ ticketId: string; error?: string }> = []
      for (const ticketId of ids) {
        const response = await fetch("/api/confirm-ticket", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ticketId }),
        })
        if (!response.ok) {
          const result = await response.json().catch(() => null)
          results.push({ ticketId, error: result?.error || "No se pudo confirmar" })
        }
      }

      const failed = results.length
      toast({
        title: failed === 0 ? "Entradas confirmadas" : "Confirmación parcial",
        description:
          failed === 0
            ? `${ids.length} entrada(s) confirmada(s) correctamente.`
            : `${ids.length - failed} confirmada(s), ${failed} con error. ${results[0]?.error ?? ""}`,
        variant: failed === 0 ? "default" : "destructive",
      })
      setSelectedIds(new Set(results.map((result) => result.ticketId)))
      router.refresh()
    } catch (error) {
      handleNetworkError(error, "Error al confirmar las entradas seleccionadas")
    } finally {
      setIsBulkLoading(false)
    }
  }

  const handleBulkReject = async () => {
    const ids = Array.from(selectedIds)
    if (ids.length === 0 || !bulkRejectionReason.trim()) {
      toast({ variant: "destructive", title: "Error", description: "Ingresa un motivo para el rechazo" })
      return
    }
    setIsBulkLoading(true)
    try {
      const results = await Promise.all(
        ids.map((id) =>
          fetch("/api/reject-ticket", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ticketId: id, reason: bulkRejectionReason }),
          }),
        ),
      )
      const failed = results.filter((r) => !r.ok).length
      toast({
        title: failed === 0 ? "Entradas rechazadas" : "Rechazo parcial",
        description:
          failed === 0
            ? `${ids.length} entrada(s) rechazada(s) correctamente.`
            : `${ids.length - failed} rechazada(s), ${failed} con error.`,
        variant: failed === 0 ? "default" : "destructive",
      })
      setSelectedIds(new Set())
      setIsBulkRejectDialogOpen(false)
      setBulkRejectionReason("")
      router.refresh()
    } catch (error) {
      handleNetworkError(error, "Error al rechazar las entradas seleccionadas")
    } finally {
      setIsBulkLoading(false)
    }
  }

  if ((!tickets || !Array.isArray(tickets) || tickets.length === 0) && doorSales.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed bg-muted/20 px-6 py-12 text-center">
        <p className="text-xl font-medium tracking-tight text-foreground" style={{ fontFamily: "var(--font-outfit)" }}>
          Todavía no hay entradas vendidas
        </p>
        <p className="mt-2 text-sm text-muted-foreground">Cuando se realice una compra, vas a verla aparecer acá.</p>
      </div>
    )
  }

  const handleVerifyPayment = async (ticketId: string) => {
    setLoadingId(ticketId)
    try {
      const response = await fetch("/api/mercadopago/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticketId }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || "No se pudo consultar Mercado Pago")
      toast({ title: result.status === "approved" ? "Pago confirmado" : "Estado actualizado", description: result.status === "not_found" ? result.message : `Mercado Pago informó: ${result.mpStatus}` })
      router.refresh()
      setIsDialogOpen(false)
    } catch (error) {
      toast({ title: "No se pudo verificar el pago", description: error instanceof Error ? error.message : "Intentá nuevamente.", variant: "destructive" })
    } finally {
      setLoadingId(null)
    }
  }

  const handleResendPaymentLink = async (ticketId: string) => {
    if (loadingId || isBulkLoading) return
    setLoadingId(ticketId)
    try {
      const response = await fetch("/api/resend-payment-link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticketId }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || "No se pudo reenviar el enlace")
      toast({ title: "Enlace reenviado", description: "El comprador recibirá un nuevo enlace para continuar el pago." })
    } catch (error) {
      toast({ title: "No se pudo reenviar", description: error instanceof Error ? error.message : "Intentá nuevamente.", variant: "destructive" })
    } finally {
      setLoadingId(null)
    }
  }

  const handleBulkResendTickets = async () => {
    const ids = Array.from(selectedIds)
    if (ids.length === 0 || isBulkLoading || loadingId) return
    const selected = (tickets ?? []).filter((ticket) => selectedIds.has(ticket.id))
    const sameBuyer = selected.every((ticket) => ticket.buyer_email === selected[0]?.buyer_email && ticket.events?.id === selected[0]?.events?.id)
    if (!sameBuyer) { toast({ title: "No se pueden agrupar", description: "Seleccioná entradas del mismo comprador y evento.", variant: "destructive" }); return }
    setIsBulkLoading(true)
    try {
      const response = await fetch("/api/resend-ticket", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticketIds: ids }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || "No se pudo reenviar")
      toast({ title: "Entradas reenviadas", description: `Se envió un solo email con ${ids.length} entradas.` })
      setSelectedIds(new Set())
    } catch (error) { toast({ title: "No se pudo reenviar", description: error instanceof Error ? error.message : "Intent�� nuevamente.", variant: "destructive" }) } finally { setIsBulkLoading(false) }
  }

  const handleResendTicket = async (ticketId: string) => {
  if (loadingId || isBulkLoading) return
  setLoadingId(ticketId)
  try {
  const response = await fetch("/api/resend-ticket", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticketId }) })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || "No se pudo reenviar la entrada")
  toast({ title: "Entrada reenviada", description: "El email con el QR fue enviado nuevamente al comprador." })
  } catch (error) {
  toast({ title: "No se pudo reenviar", description: error instanceof Error ? error.message : "Intentá nuevamente.", variant: "destructive" })
  } finally {
  setLoadingId(null)
  }
  }

  const handleManualCheckIn = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    if (!ticketToMarkUsed || loadingId) return

    const ticket = ticketToMarkUsed
    setLoadingId(ticket.id)
    try {
      const supabase = createClient()
      const { data: { user }, error: userError } = await supabase.auth.getUser()
      if (userError || !user) throw new Error("No se pudo verificar la sesión")

      const { data: updatedTicket, error } = await supabase
        .from("tickets")
        .update({
          status: "used",
          verified_at: new Date().toISOString(),
          verified_by: user.id,
        })
        .eq("id", ticket.id)
        .eq("status", "confirmed")
        .select("id")
        .maybeSingle()

      if (error) throw error
      if (!updatedTicket) {
        throw new Error("El estado de la entrada cambió. Actualizá la página e intentá nuevamente.")
      }

      setStatusOverrides((current) => ({ ...current, [ticket.id]: { status: "used", verified_at: new Date().toISOString() } }))
      setTicketToMarkUsed(null)
      toast({
        title: "Ingreso registrado",
        description: `La entrada de ${ticket.buyer_name} quedó marcada como usada.`,
      })
      router.refresh()
    } catch (error) {
      toast({
        title: "No se pudo registrar el ingreso",
        description: error instanceof Error ? error.message : "Intentá nuevamente.",
        variant: "destructive",
      })
    } finally {
      setLoadingId(null)
    }
  }

  const handleRestoreUsedTicket = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    if (!ticketToRestoreUsed || loadingId) return

    const ticket = ticketToRestoreUsed
    setLoadingId(ticket.id)
    try {
      const result = await restoreUsedTicket(ticket.id)
      if (!result.success) throw new Error(result.error)

      setStatusOverrides((current) => ({ ...current, [ticket.id]: { status: "confirmed", verified_at: null, verified_by: null } }))
      setTicketToRestoreUsed(null)
      toast({
        title: "Uso revertido",
        description: `La entrada de ${ticket.buyer_name} volvió a quedar confirmada y puede validarse nuevamente.`,
      })
      router.refresh()
    } catch (error) {
      toast({
        title: "No se pudo revertir el uso",
        description: error instanceof Error ? error.message : "Intentá nuevamente.",
        variant: "destructive",
      })
    } finally {
      setLoadingId(null)
    }
  }

  const handleRestoreRejectedTicket = async () => {
    if (!ticketToRestoreRejected || loadingId) return

    const ticket = ticketToRestoreRejected
    setLoadingId(ticket.id)
    try {
      const response = await fetch("/api/restore-rejected-ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticketId: ticket.id }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error || "No se pudo recuperar la entrada")

      setTicketToRestoreRejected(null)
      toast({
        title: "Rechazo revertido",
        description: result.status === "confirmed"
          ? `La entrada de ${ticket.buyer_name} volvió a estar confirmada. No se envió ningún email.`
          : `La entrada de ${ticket.buyer_name} volvió a estar pendiente. No se envió ningún email.`,
      })
      router.refresh()
    } catch (error) {
      toast({
        title: "No se pudo revertir el rechazo",
        description: error instanceof Error ? error.message : "Intentá nuevamente.",
        variant: "destructive",
      })
    } finally {
      setLoadingId(null)
    }
  }

  const handleStatusChange = async (ticketId: string, newStatus: string) => {
    if (loadingId || isBulkLoading) return
    setLoadingId(ticketId)
    try {
      if (newStatus === "confirmed") {
        const response = await fetch("/api/confirm-ticket", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ticketId }),
        }).catch((err) => {
          handleNetworkError(err)
          throw err
        })

        if (!response.ok) throw new Error("Error al confirmar ticket")
      } else {
        const supabase = createClient()
        const { error } = await supabase.from("tickets").update({ status: newStatus }).eq("id", ticketId)

        if (error) throw error
      }

      if (newStatus === "confirmed") {
        toast({ title: "Entrada confirmada", description: "La entrada quedó confirmada correctamente." })
        setIsDialogOpen(false)
      }
      router.refresh()
    } catch (error) {
      console.error("[v0] Error al actualizar ticket:", error)
      if (!(error instanceof TypeError)) {
        handleNetworkError(error, "Error al actualizar el estado del ticket")
      }
    } finally {
      setLoadingId(null)
    }
  }

  const handleRejectWithReason = async () => {
    if (!selectedTicket || !rejectionReason.trim()) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Por favor ingresa un motivo para el rechazo",
      })
      return
    }

    setLoadingId(selectedTicket.id)
    try {
      const response = await fetch("/api/reject-ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ticketId: selectedTicket.id,
          reason: rejectionReason,
        }),
      }).catch((err) => {
        handleNetworkError(err)
        throw err
      })

      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error || "Error al rechazar ticket")

      toast({
        title: result?.approvalRequired ? "Solicitud enviada" : "Entrada rechazada",
        description: result?.message || "La operación se completó correctamente.",
      })
      setIsRejectDialogOpen(false)
      setIsDialogOpen(false)
      setRejectionReason("")
      router.refresh()
    } catch (error) {
      console.error("[v0] Error al rechazar ticket:", error)
      if (!(error instanceof TypeError)) {
        toast({
          variant: "destructive",
          title: "Error",
          description: "Error al rechazar el ticket. Por favor intenta nuevamente.",
        })
      }
    } finally {
      setLoadingId(null)
    }
  }

  const viewTicketDetails = (ticket: Ticket) => {
    setSelectedTicket(ticket)
    setIsDialogOpen(true)
  }

  const viewReceipt = (receiptUrl: string) => {
    setSelectedReceipt(receiptUrl)
    setIsReceiptDialogOpen(true)
  }

  const getPaymentBadge = (status?: Ticket["payment_status"]) => {
    const className = status === "approved" ? "bg-emerald-100 text-emerald-800 border-emerald-200" : status === "rejected" ? "bg-rose-100 text-rose-800 border-rose-200" : status === "submitted" ? "bg-amber-100 text-amber-800 border-amber-200" : "bg-muted text-muted-foreground"
    return <Badge variant="outline" className={className}>{getPaymentStatusLabel(status)}</Badge>
  }

  const getStatusBadge = (status: string, ticket?: { status?: string; payment_method?: string | null; rejection_reason?: string | null }) => {
    if (ticket && isAwaitingApproval(ticket)) {
      return (
        <Badge variant="secondary" className="bg-amber-100 text-amber-900">
          <Clock className="mr-1 h-3 w-3" />
          Solicitud pendiente
        </Badge>
      )
    }
    if (ticket && isRejectedApproval(ticket)) {
      return (
        <Badge variant="destructive">
          <XCircle className="mr-1 h-3 w-3" />
          Solicitud rechazada
        </Badge>
      )
    }
    switch (status) {
      case "confirmed":
        return (
          <Badge className="bg-green-500">
            <CheckCircle className="mr-1 h-3 w-3" />
            Confirmada
          </Badge>
        )
      case "pending":
        return (
          <Badge variant="secondary">
            <Clock className="mr-1 h-3 w-3" />
            Pendiente
          </Badge>
        )
      case "used":
        return <Badge variant="outline">Usada</Badge>
      case "cancelled":
        return (
          <Badge variant="destructive">
            <XCircle className="mr-1 h-3 w-3" />
            Cancelada
          </Badge>
        )
      default:
        return <Badge variant="outline">{status}</Badge>
    }
  }

  return (
    <>
      <div className="admin-ticket-screen space-y-4">
        <div className="grid gap-3 sm:grid-cols-3" aria-label="Resumen de entradas">
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950">
            <p className="text-sm font-medium">Pendientes de revisión</p>
            <p className="mt-1 text-3xl font-bold leading-none">{ticketCounts.pending}</p>
          </div>
          <div className="rounded-xl border bg-card px-4 py-3">
            <p className="text-sm font-medium text-muted-foreground">Confirmadas</p>
            <p className="mt-1 text-2xl font-bold leading-none">{ticketCounts.confirmed}</p>
          </div>
          <div className="rounded-xl border bg-card px-4 py-3">
            <p className="text-sm font-medium text-muted-foreground">Canceladas</p>
            <p className="mt-1 text-2xl font-bold leading-none">{ticketCounts.cancelled}</p>
          </div>
        </div>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div className="flex items-center gap-2 flex-1">
            <Search className="h-4 w-4 text-muted-foreground shrink-0" />
            <Input
              placeholder="Buscar por nombre, email, código QR o evento..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="max-w-md"
            />
          </div>
          {!fixedEventId && (
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-muted-foreground shrink-0" />
              <Select value={selectedEventId} onValueChange={setSelectedEventId}>
                <SelectTrigger className="w-full sm:w-64">
                  <SelectValue placeholder="Filtrar por evento" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos los eventos</SelectItem>
                  {eventOptions.map((event) => (
                    <SelectItem key={event.id} value={event.id}>
                      {event.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <Button type="button" variant="outline" onClick={exportSalesReport} disabled={filteredTickets.length === 0} title="Descargar un informe PDF independiente de la lista">
            <FileDown className="mr-2 h-4 w-4" />
            Informe PDF
          </Button>
          <Button type="button" variant="outline" onClick={shareTicketImage} disabled={filteredTickets.length === 0} title="Compartir la lista como imagen por email o WhatsApp">
            <Share2 className="mr-2 h-4 w-4" />
            Compartir imagen
          </Button>
          <Button type="button" variant="outline" onClick={exportGuestList} disabled={filteredTickets.length === 0} title="Descargar lista de invitados para Excel">
            <FileSpreadsheet className="mr-2 h-4 w-4" />
            Excel
          </Button>
        </div>

        <div className="flex w-full items-center gap-2 sm:w-fit">
          <Filter className="h-4 w-4 shrink-0 text-muted-foreground" />
          <Select
            value={listView}
            onValueChange={(value) => {
              setListView(value as TicketListView)
              setSelectedIds(new Set())
            }}
          >
            <SelectTrigger className="h-10 w-full sm:w-56" aria-label="Filtrar entradas por estado">
              <SelectValue placeholder="Filtrar por estado" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="confirmed">Confirmadas ({ticketCounts.confirmed})</SelectItem>
              <SelectItem value="pending">Pendientes ({ticketCounts.pending})</SelectItem>
              <SelectItem value="cancelled">Canceladas ({ticketCounts.cancelled})</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {selectedIds.size > 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 p-3">
            <span className="text-sm font-medium">{selectedIds.size} entrada(s) seleccionada(s)</span>
            {listView === "pending" && (
              <>
                <Button size="sm" onClick={handleBulkApprove} disabled={isBulkLoading || Boolean(loadingId)}>
                  {isBulkLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle className="mr-2 h-4 w-4" />}
                  {isBulkLoading ? "Procesando..." : "Aprobar seleccionadas"}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => setIsBulkRejectDialogOpen(true)}
                  disabled={isBulkLoading}
                >
                  <XCircle className="mr-2 h-4 w-4" />
                  Rechazar seleccionadas
                </Button>
              </>
            )}
            {listView === "confirmed" && (
              <Button size="sm" variant="outline" onClick={handleBulkResendTickets} disabled={isBulkLoading || Boolean(loadingId)}>
                {isBulkLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
                {isBulkLoading ? "Enviando..." : "Reenviar juntas"}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())} disabled={isBulkLoading}>
              Limpiar selección
            </Button>
          </div>
        )}

        <div className="space-y-3 md:hidden">
          {visiblePurchaseGroups.map((group) => {
            const isExpanded = expandedPurchaseGroups.has(group.key)
            const isGroupSelected = group.tickets.every((ticket) => selectedIds.has(ticket.id))
            const groupReceiptUrl = group.tickets.find((ticket) => ticket.payment_receipt_url)?.payment_receipt_url
            const isTwoForOneGroup = group.tickets.length === 2 && (
              group.tickets.some(isTwoForOneTicket) ||
              group.tickets.every((ticket) => Math.abs(Number(ticket.final_price ?? 0) * 2 - Number(ticket.events.price ?? 0)) < 0.01)
            )
            // Una compra 2x1 ocupa dos lugares, pero se muestra como una sola operación.
            // Los dos tickets siguen disponibles al expandir el detalle y al seleccionar la compra.
            const compactTickets = group.tickets.slice(0, 1)
            return (
              <div key={group.key} className="space-y-2">
                {!isExpanded && compactTickets.map((ticket) => {
                  const ticketReceiptUrl = ticket.payment_receipt_url || groupReceiptUrl
                  const ticketIsPaid = Number(ticket.final_price) > 0 && ticket.payment_method !== "free"
                  const ticketIsConfirmed = isConfirmedTicket(ticket)
                  return (
                    <article key={ticket.id} className="rounded-xl border bg-card px-3 py-2.5 shadow-sm">
                      <div className="flex min-w-0 items-start gap-2">
                        <Checkbox
                          checked={isGroupSelected}
                          onCheckedChange={(checked) => togglePurchaseSelection(group, Boolean(checked))}
                          aria-label={`Seleccionar compra de ${ticket.buyer_name}`}
                          className="mt-0.5"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center justify-between gap-2">
                            <div className="min-w-0"><h3 className="break-words text-sm font-semibold leading-tight">{ticket.attendee_name || ticket.buyer_name || "Titular sin nombre"}</h3>{ticket.attendee_name && <p className="text-xs text-muted-foreground">Comprado por {ticket.buyer_name}</p>}</div>
                            {ticketIsConfirmed ? <CheckCircle className="h-5 w-5 shrink-0 text-green-600" aria-label="Confirmada" /> : getStatusBadge(ticket.status, ticket)}
                          </div>
                          {isTwoForOneGroup && (
                            <p className="mt-1 text-xs font-medium text-muted-foreground">2x1 · 2 personas · {formatCurrency(ticket.final_price ?? ticket.events.price)}</p>
                          )}
                        </div>
                        {ticketReceiptUrl ? (
                          <Button type="button" variant="ghost" size="icon-sm" className="shrink-0" onClick={() => viewReceipt(ticketReceiptUrl)} title="Ver comprobante" aria-label={`Ver comprobante de ${ticket.buyer_name}`}>
                            <FileText className="h-4 w-4" />
                          </Button>
                        ) : ticketIsPaid ? <AdminReceiptUpload ticketId={ticket.id} compact /> : null}
                        <Button type="button" variant="ghost" size="icon-sm" className={`shrink-0 ${ticketIsPaid && !ticketReceiptUrl ? "text-destructive hover:text-destructive" : ""}`} aria-expanded={isExpanded} onClick={() => togglePurchaseExpanded(group.key)} title="Ver detalle" aria-label={`Ver detalle de ${ticket.buyer_name}`}>
                          <ChevronRight className="h-4 w-4" />
                        </Button>
                      </div>
                    </article>
                  )
                })}
                {isExpanded && (
                  <div className={`relative ${group.tickets.length > 1 ? "ml-4 space-y-2 border-l-2 border-primary/30 pl-3" : "space-y-2"}`}>
                    <Button type="button" variant="ghost" size="icon-sm" className="absolute right-2 top-2 z-10" onClick={() => togglePurchaseExpanded(group.key)} aria-expanded="true" aria-label="Contraer detalle" title="Contraer detalle">
                      <ChevronUp className="h-4 w-4" />
                    </Button>
                    {group.tickets.map((ticket, ticketIndex) => (
                  <article key={ticket.id} className={`rounded-2xl border p-4 pr-14 shadow-sm ${group.tickets.length > 1 ? "border-primary/15 bg-primary/[0.035]" : "bg-card"}`}>
                    <div className="flex items-start gap-3">
                      <Checkbox checked={selectedIds.has(ticket.id)} onCheckedChange={(checked) => toggleSelected(ticket.id, Boolean(checked))} aria-label={`Seleccionar entrada de ${ticket.buyer_name}`} className="mt-1" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="break-words font-semibold leading-tight">{ticket.attendee_name || ticket.buyer_name || "Titular sin nombre"}</h3>
                            {ticket.attendee_name && <p className="text-xs text-muted-foreground">Comprado por {ticket.buyer_name}</p>}
                            <Badge variant={group.tickets.length > 1 ? "outline" : "secondary"} className="mt-1 text-[10px] font-medium">
                              {group.tickets.length > 1 ? `Entrada ${ticketIndex + 1} de ${group.tickets.length} · compra agrupada` : "Entrada individual"}
                            </Badge>
                          </div>
                          {isConfirmedTicket(ticket) ? <CheckCircle className="h-5 w-5 shrink-0 text-green-600" aria-label="Confirmada" /> : getStatusBadge(ticket.status, ticket)}
                        </div>
                        <p className="mt-1 break-all text-xs text-muted-foreground">{ticket.buyer_email}</p>
                        {!fixedEventId && <p className="mt-3 text-sm font-medium">{ticket.events.title}</p>}
                        <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-muted-foreground">
                          <span>Tipo: <strong className="text-foreground">{ticket.ticket_tiers?.name || "General"}</strong></span>
                          <span>Pago: <strong className="text-foreground">{ticket.payment_status || "—"}</strong></span>
                          <span>Precio por entrada: <strong className="text-foreground">{Number(ticket.final_price) === 0 ? "Gratis" : formatCurrency(ticket.final_price ?? ticket.events.price)}</strong></span>
                          <span>Medio: <strong className="text-foreground">{ticket.payment_method === "free" ? "Gratis" : ticket.payment_method || "—"}</strong></span>
                        </div>
                        <div className="mt-4 flex flex-col gap-2">
                          {group.tickets.length === 1 && (ticket.payment_receipt_url ? <Button variant="outline" size="sm" className="w-full" onClick={() => viewReceipt(ticket.payment_receipt_url!)}><FileText className="mr-2 h-4 w-4" />Comprobante</Button> : Number(ticket.final_price) > 0 && ticket.payment_method !== "free" ? <AdminReceiptUpload ticketId={ticket.id} /> : null)}
                          {ticket.status === "cancelled" && ticket.rejection_reason && <Button size="sm" variant="outline" className="w-full" onClick={() => setTicketToRestoreRejected(ticket)} disabled={loadingId === ticket.id}><RotateCcw className="mr-2 h-4 w-4" />Deshacer rechazo</Button>}
                          <Button size="sm" className="w-full" onClick={() => viewTicketDetails(ticket)}><Eye className="mr-2 h-4 w-4" />Detalles</Button>
                        </div>
                      </div>
                    </div>
                  </article>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <div className="hidden overflow-x-auto rounded-lg border md:block">
          <table className="w-full">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-4 w-10">
                  <Checkbox
                    checked={allVisibleSelected}
                    onCheckedChange={(checked) => toggleSelectAll(Boolean(checked))}
                    aria-label="Seleccionar todas las entradas visibles"
                  />
                </th>
                {!fixedEventId && <th className="text-left p-4 font-medium text-xs">Evento</th>}
                <th className="text-left p-4 font-medium text-xs">Comprador</th>
                <th className="text-left p-4 font-medium text-xs">Tipo</th>
                <th className="text-left p-4 font-medium text-xs">Promoción</th>
                <th className="text-left p-4 font-medium text-xs">Precio</th>
                <th className="text-left p-4 font-medium text-xs">Medio de pago</th>
                <th className="text-left p-4 font-medium text-xs">Estado</th>
                <th className="text-left p-4 font-medium text-xs">Pago</th>
                <th className="text-left p-4 font-medium text-xs">Comprobante</th>
                <th className="text-left p-4 font-medium text-xs">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {visiblePurchaseGroups.map((group) => {
                const isExpanded = expandedPurchaseGroups.has(group.key)
                const isGroupSelected = group.tickets.every((ticket) => selectedIds.has(ticket.id))
                const groupReceiptUrl = group.tickets.find((ticket) => ticket.payment_receipt_url)?.payment_receipt_url
                const hasPaidTicket = group.tickets.some((ticket) => Number(ticket.final_price) > 0 && ticket.payment_method !== "free")
                return (
                  <Fragment key={group.key}>
                    {group.tickets.length > 1 && (
                      <tr className="border-t bg-muted/20">
                        <td colSpan={fixedEventId ? 10 : 11} className="p-0">
                          <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                            <div className="flex min-w-0 items-start gap-3">
                              <Checkbox checked={isGroupSelected} onCheckedChange={(checked) => togglePurchaseSelection(group, Boolean(checked))} aria-label={`Seleccionar compra de ${group.tickets[0].buyer_name}`} className="mt-1" />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-semibold">{group.tickets[0].buyer_name}</span>
                                  <Badge variant="secondary">{group.tickets.length} entradas</Badge>
                                </div>
                                <p className="text-xs text-muted-foreground">{group.tickets[0].buyer_email}</p>
                                <p className="mt-1 text-xs text-muted-foreground">{group.tickets[0].events.title}</p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 sm:justify-end">
                              <div className="text-sm"><span className="text-muted-foreground">Precio por entrada: </span><span className="font-medium">{group.perTicketPrice === null ? "Variable" : formatCurrency(group.perTicketPrice)}</span></div>
                              <div className="text-sm"><span className="text-muted-foreground">Subtotal entradas: </span><span className="font-medium">{formatCurrency(group.unitTotal)}</span></div>
                              <div className="text-sm"><span className="text-muted-foreground">Total de compra: </span><span className="font-semibold">{formatCurrency(group.purchaseTotal)}</span></div>
                              {groupReceiptUrl ? <Button type="button" variant="outline" size="sm" onClick={() => viewReceipt(groupReceiptUrl)}><FileText className="mr-2 h-4 w-4" />Comprobante</Button> : hasPaidTicket ? <AdminReceiptUpload ticketId={group.tickets[0].id} /> : null}
                              <Button type="button" variant="ghost" size="sm" aria-expanded={isExpanded} onClick={() => togglePurchaseExpanded(group.key)}>
                                {isExpanded ? <ChevronDown className="mr-2 h-4 w-4" /> : <ChevronRight className="mr-2 h-4 w-4" />}
                                {isExpanded ? "Ocultar entradas" : "Ver entradas"}
                              </Button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                    {(group.tickets.length === 1 || isExpanded) && group.tickets.map((ticket, ticketIndex) => (
                <tr key={ticket.id} className={`border-t text-sm hover:bg-muted/30 ${group.tickets.length > 1 ? "bg-primary/[0.035]" : ""}`}>
                  <td className={`p-4 ${group.tickets.length > 1 ? "border-l-4 border-l-primary/40 pl-5" : ""}`}>
                    <Checkbox
                      checked={selectedIds.has(ticket.id)}
                      onCheckedChange={(checked) => toggleSelected(ticket.id, Boolean(checked))}
                      aria-label={`Seleccionar entrada de ${ticket.buyer_name}`}
                    />
                  </td>
                  {!fixedEventId && <td className="p-4 font-medium">{ticket.events.title}</td>}
                  <td className="p-4">
                    <div className="flex flex-col gap-0.5">
                      <span className="font-medium">{ticket.attendee_name || ticket.buyer_name}</span>
                      {ticket.attendee_name && <span className="text-xs text-muted-foreground">Comprado por {ticket.buyer_name}</span>}
                      <Badge variant={group.tickets.length > 1 ? "outline" : "secondary"} className="w-fit text-[10px] font-medium">
                        {group.tickets.length > 1 ? `Entrada ${ticketIndex + 1} de ${group.tickets.length} · compra agrupada` : "Entrada individual"}
                      </Badge>
                      <span className="text-xs text-muted-foreground">{ticket.buyer_email}</span>
                      {ticket.buyer_phone && <span className="text-xs text-muted-foreground">Tel: {ticket.buyer_phone}</span>}
                    </div>
                  </td>
                  <td className="p-4 text-xs">
                    {ticket.ticket_tiers?.name ? (
                      <Badge variant="outline">{ticket.ticket_tiers.name}</Badge>
                    ) : (
                      <span className="text-muted-foreground">General</span>
                    )}
                  </td>
                  <td className="p-4 text-xs">
                    {ticket.ticket_promotions && ticket.ticket_promotions.length > 0 ? (
                      <div className="flex flex-col gap-1">
                        {ticket.ticket_promotions.map((promo) => (
                          <Badge key={promo.id} variant="secondary" className="text-xs">
                            {promo.promotion_codes.promotion_type === "protocol" || ticket.final_price === 0 ? `${promo.promotion_codes.code} · Gratis` : promo.promotion_codes.promotion_type === "fixed_price" ? `${promo.promotion_codes.code} · Precio fijo` : `${promo.promotion_codes.code} · Descuento`}
                          </Badge>
                        ))}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                  </td>
  <td className="p-4 font-semibold">{Number(ticket.final_price) === 0 ? <Badge variant="secondary">Gratis</Badge> : formatCurrency(ticket.final_price ?? ticket.events.price)}</td>
  <td className="p-4 text-xs">{ticket.payment_method === "mercado_pago" ? "Mercado Pago (+10%)" : ticket.payment_method === "external_link" ? "Link MP" : ticket.payment_method === "transfer" ? "Transferencia" : ticket.payment_method === "free" ? "Gratis" : "—"}</td>
  <td className="p-4">{getStatusBadge(ticket.status, ticket)}</td>
                  <td className="p-4">{getPaymentBadge(ticket.payment_status)}</td>
                  <td className="p-4">
                    {group.tickets.length === 1 && (ticket.payment_receipt_url ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => viewReceipt(ticket.payment_receipt_url!)}
                        title="Ver comprobante"
                      >
                        <FileText className="h-4 w-4" />
                      </Button>
                    ) : (
                      Number(ticket.final_price) > 0 && ticket.payment_method !== "free" ? <AdminReceiptUpload ticketId={ticket.id} /> : null
                    ))}
                  </td>
                  <td className="p-4">
                    <div className="flex items-center gap-1">
                      {ticket.status === "confirmed" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setTicketToMarkUsed(ticket)}
                          disabled={loadingId === ticket.id}
                          aria-label={`Marcar usada manualmente la entrada de ${ticket.buyer_name}`}
                          title="Registrar ingreso manualmente"
                        >
                          <CheckCircle className="mr-1 h-4 w-4" />
                          Marcar usada
                        </Button>
                      )}
                      {ticket.status === "cancelled" && ticket.rejection_reason && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setTicketToRestoreRejected(ticket)}
                          disabled={loadingId === ticket.id}
                          aria-label={`Deshacer rechazo de la entrada de ${ticket.buyer_name}`}
                          title="Recuperar la entrada sin enviar email"
                        >
                          <RotateCcw className="mr-1 h-4 w-4" />
                          Deshacer rechazo
                        </Button>
                      )}
                      {canRestoreUsedTickets && ticket.status === "used" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setTicketToRestoreUsed(ticket)}
                          disabled={loadingId === ticket.id}
                          aria-label={`Revertir uso de la entrada de ${ticket.buyer_name}`}
                          title="Volver a dejar la entrada como confirmada"
                        >
                          <RotateCcw className="mr-1 h-4 w-4" />
                          Revertir uso
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => viewTicketDetails(ticket)} title="Ver detalles">
                        <Eye className="h-4 w-4" />
                      </Button>
                      {ticket.buyer_phone && <Button size="sm" variant="ghost" className="text-green-600 hover:text-green-700" onClick={() => openWhatsApp(ticket)} title={`Escribir por WhatsApp a ${ticket.buyer_name}`}>
                        <MessageCircle className="h-4 w-4" />
                        <span className="sr-only">Escribir por WhatsApp</span>
                      </Button>}
                    </div>
                  </td>
                </tr>
                    ))}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>

        {filteredTickets.length === 0 && (
          <div className="text-center py-8 text-muted-foreground">
            {searchTerm || selectedEventId !== "all"
              ? "No se encontraron entradas que coincidan con los filtros."
              : listView === "confirmed"
                ? "Todavía no hay entradas confirmadas."
                : listView === "pending"
                  ? "No hay entradas pendientes para revisar."
                  : "No hay entradas canceladas."}
          </div>
        )}

        {listView === "confirmed" && doorSales.length > 0 && (
          <section aria-label="Ventas en puerta" className="mb-4 rounded-lg border border-dashed bg-muted/20 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-semibold">Ventas en puerta</p>
                <p className="text-sm text-muted-foreground">Detalle de cada operación registrada durante el evento.</p>
              </div>
              <div className="text-right">
                <p className="font-semibold">{doorTicketCount} {doorTicketCount === 1 ? "entrada" : "entradas"} en puerta</p>
                <p className="text-sm text-muted-foreground">{formatCurrency(doorSalesAmount)}</p>
              </div>
            </div>
            <div className="mt-4 overflow-x-auto rounded-md border bg-background">
              <table className="w-full min-w-[680px] text-sm">
                <thead className="border-b bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Fecha y hora</th>
                    <th className="px-3 py-2 font-medium">Comprador</th>
                    <th className="px-3 py-2 text-right font-medium">Cantidad</th>
                    <th className="px-3 py-2 text-right font-medium">Valor unitario</th>
                    <th className="px-3 py-2 text-right font-medium">Total</th>
                    <th className="px-3 py-2 font-medium">Observación</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {doorSales.map((sale) => {
                    const quantity = Number(sale.quantity) || 0
                    const unitPrice = Number(sale.unit_price) || 0
                    const saleDate = new Date(sale.created_at)
                    const formattedDate = Number.isNaN(saleDate.getTime())
                      ? "—"
                      : new Intl.DateTimeFormat("es-AR", { dateStyle: "short", timeStyle: "short" }).format(saleDate)
                    return (
                      <tr key={sale.id}>
                        <td className="whitespace-nowrap px-3 py-2">{formattedDate}</td>
                        <td className="px-3 py-2">{sale.buyer_name || "Sin nombre"}</td>
                        <td className="px-3 py-2 text-right">{quantity}</td>
                        <td className="px-3 py-2 text-right">{formatCurrency(unitPrice)}</td>
                        <td className="px-3 py-2 text-right font-medium">{formatCurrency(quantity * unitPrice)}</td>
                        <td className="max-w-[220px] truncate px-3 py-2 text-muted-foreground" title={sale.buyer_note || undefined}>{sale.buyer_note || "—"}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section aria-label="Resumen de ventas" className="grid grid-cols-1 gap-3 rounded-lg bg-muted/30 p-4 sm:grid-cols-2">
          <div>
            <p className="text-sm text-muted-foreground">Entradas vendidas</p>
            <p className="text-2xl font-bold">{saleTickets.length + doorTicketCount}</p>
          </div>
          <div>
            <p className="text-sm text-muted-foreground">Total vendido</p>
            <p className="text-2xl font-bold">{formatCurrency(soldAmount)}</p>
          </div>
        </section>
      </div>

      <section className="ticket-export-print">
        <h1 style={{ margin: 0, fontSize: 20 }}>Entradas</h1>
        <p style={{ margin: "4px 0 14px", color: "#555", fontSize: 12 }}>{selectedEventId !== "all" ? eventOptions.find((event) => event.id === selectedEventId)?.title ?? "" : "Lista filtrada"}</p>
        <div style={{ borderTop: "1px solid #222", fontSize: 12 }}>
          {filteredTickets.map((ticket, index) => {
            const isTwoForOne = ticket.ticket_promotions?.some((promotion) => promotion.promotion_codes.promotion_type === "2x1")
            const isFree = ticket.payment_method === "free" || Number(ticket.final_price) === 0
            const status = ticket.status === "confirmed" || ticket.payment_status === "approved" ? "Confirmada" : "Sin confirmar"
            return <div key={ticket.id} style={{ display: "grid", gridTemplateColumns: "32px 1fr 130px 78px 92px", gap: 8, padding: "7px 0", borderBottom: "1px solid #ddd", alignItems: "center" }}><span>{index + 1}</span><strong>{ticket.buyer_name}</strong><span style={{ fontFamily: "monospace" }}>{ticket.qr_code}</span><span>{isFree ? "Gratis" : isTwoForOne ? "2x1" : "Paga"}</span><span>{status}</span></div>
          })}
        </div>
        <p style={{ marginTop: 12, fontSize: 11, color: "#555" }}>{filteredTickets.length} entrada(s)</p>
      </section>

      <AlertDialog
        open={Boolean(ticketToMarkUsed)}
        onOpenChange={(open) => {
          if (!open && loadingId !== ticketToMarkUsed?.id) setTicketToMarkUsed(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Registrar el ingreso manualmente?</AlertDialogTitle>
            <AlertDialogDescription>
              {ticketToMarkUsed
                ? `La entrada de ${ticketToMarkUsed.buyer_name} para ${ticketToMarkUsed.events.title} se marcará como usada y no podrá validarse otra vez.`
                : "La entrada se marcará como usada y no podrá validarse otra vez."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(ticketToMarkUsed && loadingId === ticketToMarkUsed.id)}>
              Cancelar
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleManualCheckIn}
              disabled={Boolean(ticketToMarkUsed && loadingId === ticketToMarkUsed.id)}
            >
              {ticketToMarkUsed && loadingId === ticketToMarkUsed.id ? "Registrando..." : "Sí, marcar usada"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={Boolean(ticketToRestoreUsed)}
        onOpenChange={(open) => {
          if (!open && loadingId !== ticketToRestoreUsed?.id) setTicketToRestoreUsed(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Revertir el uso de esta entrada?</AlertDialogTitle>
            <AlertDialogDescription>
              {ticketToRestoreUsed
                ? `La entrada de ${ticketToRestoreUsed.buyer_name} para ${ticketToRestoreUsed.events.title} volverá a quedar confirmada. El QR podrá validarse nuevamente.`
                : "La entrada volverá a quedar confirmada y podrá validarse nuevamente."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(ticketToRestoreUsed && loadingId === ticketToRestoreUsed.id)}>
              Cancelar
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRestoreUsedTicket}
              disabled={Boolean(ticketToRestoreUsed && loadingId === ticketToRestoreUsed.id)}
            >
              {ticketToRestoreUsed && loadingId === ticketToRestoreUsed.id ? "Revirtiendo..." : "Sí, revertir uso"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={Boolean(ticketToRestoreRejected)}
        onOpenChange={(open) => {
          if (!open && loadingId !== ticketToRestoreRejected?.id) setTicketToRestoreRejected(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Deshacer el rechazo de esta entrada?</AlertDialogTitle>
            <AlertDialogDescription>
              {ticketToRestoreRejected
                ? `La entrada de ${ticketToRestoreRejected.buyer_name} para ${ticketToRestoreRejected.events.title} volverá a quedar ${ticketToRestoreRejected.payment_status === "approved" ? "confirmada" : "pendiente"}. No se enviará ningún email al comprador.`
                : "La entrada volverá a su estado anterior. No se enviará ningún email al comprador."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(ticketToRestoreRejected && loadingId === ticketToRestoreRejected.id)}>
              Seguir rechazada
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRestoreRejectedTicket}
              disabled={Boolean(ticketToRestoreRejected && loadingId === ticketToRestoreRejected.id)}
            >
              {ticketToRestoreRejected && loadingId === ticketToRestoreRejected.id ? "Recuperando..." : "Deshacer rechazo"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={isReceiptDialogOpen} onOpenChange={setIsReceiptDialogOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Comprobante de Pago</DialogTitle>
          </DialogHeader>

          {selectedReceipt && (
            <div className="space-y-4">
              <div className="border rounded-lg overflow-hidden bg-muted/30">
                <img
                  src={selectedReceipt || "/placeholder.svg"}
                  alt="Comprobante de pago"
                  className="w-full h-auto max-h-[70vh] object-contain"
                />
              </div>
              <Button variant="outline" size="sm" asChild className="w-full bg-transparent">
                <a href={selectedReceipt} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="mr-2 h-4 w-4" />
                  Abrir en nueva pestaña
                </a>
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Detalles de la Entrada</DialogTitle>
            <DialogDescription>
              Información completa del ticket, tipo, promoción y comprobante de pago
            </DialogDescription>
          </DialogHeader>

          {selectedTicket && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-sm text-muted-foreground mb-1">Comprador</p>
                  <p className="font-medium">{selectedTicket.buyer_name}</p>
                  {selectedTicket.attendee_name && <p className="text-sm">A nombre de: <strong>{selectedTicket.attendee_name}</strong></p>}
            <p className="text-sm text-muted-foreground">{selectedTicket.buyer_email}</p>
            {selectedTicket.buyer_phone && <><p className="text-sm text-muted-foreground">Tel: {selectedTicket.buyer_phone}</p><Button type="button" size="sm" variant="outline" className="mt-2 text-green-600 hover:text-green-700" onClick={() => openWhatsApp(selectedTicket)}><MessageCircle className="mr-2 h-4 w-4" />Escribir por WhatsApp</Button></>}
          </div>
                <div>
                  <p className="text-sm text-muted-foreground mb-1">Evento</p>
                  <p className="font-medium">{selectedTicket.events.title}</p>
                </div>
                <div>
                  <p className="text-sm text-muted-foreground mb-1">Tipo de Entrada</p>
                  <p className="font-medium">{selectedTicket.ticket_tiers?.name || "General"}</p>
                </div>
                <div>
                  <p className="text-sm text-muted-foreground mb-1">Estado</p>
                  {getStatusBadge(selectedTicket.status, selectedTicket)}
                </div>
              </div>

              {selectedTicket.ticket_promotions && selectedTicket.ticket_promotions.length > 0 && (
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
                  <p className="text-sm font-medium text-blue-900 mb-2">Promoción Aplicada</p>
                  {selectedTicket.ticket_promotions.map((promo) => (
                    <div key={promo.id} className="space-y-1 text-sm">
                      <p>
                        <strong>Código:</strong> {promo.promotion_codes.code}
                      </p>
                      <p>
                        <strong>Tipo:</strong> {promo.promotion_codes.promotion_type === "fixed_price" ? "Precio fijo" : promo.promotion_codes.promotion_type}
                      </p>
                      <p>
                        <strong>{promo.promotion_codes.promotion_type === "fixed_price" ? "Precio fijo del código:" : "Descuento:"}</strong>{" "}
                        {promo.promotion_codes.promotion_type === "fixed_price" ? formatCurrency(promo.promotion_codes.discount_value) : formatCurrency(promo.discount_amount)}
                      </p>
                      <p>
                        <strong>Precio Final:</strong> {formatCurrency(promo.final_price)}
                      </p>
                    </div>
                  ))}
                </div>
              )}

              <div className="bg-muted/50 border rounded-lg p-4">
                <p className="text-sm font-medium mb-2">Resumen de Precios</p>
                <div className="space-y-1 text-sm">
                  <div className="flex justify-between">
                    <span>Precio Original:</span>
                    <span>{formatCurrency(selectedTicket.events.price)}</span>
                  </div>
                  {selectedTicket.ticket_promotions && selectedTicket.ticket_promotions.length > 0 && (
                    <div className="flex justify-between text-red-600">
                      <span>Descuento:</span>
                      <span>-{formatCurrency(selectedTicket.ticket_promotions[0].discount_amount)}</span>
                    </div>
                  )}
  <div className="flex justify-between font-semibold border-t pt-1 mt-1">
  <span>Total cobrado:</span>
  <span>{formatCurrency(selectedTicket.charged_amount ?? selectedTicket.final_price ?? selectedTicket.events.price)}</span>
  </div>
  <div className="flex justify-between text-sm"><span>Gastos / comisión:</span><span>{formatCurrency(selectedTicket.payment_fee_amount ?? 0)}</span></div>
  <div className="flex justify-between text-sm"><span>Neto:</span><span>{formatCurrency(selectedTicket.net_amount ?? selectedTicket.final_price ?? selectedTicket.events.price)}</span></div>
                </div>
              </div>

              {selectedTicket.payment_notes && (
                <div>
                  <p className="text-sm text-muted-foreground mb-1">Notas del comprador</p>
                  <p className="text-sm bg-muted p-3 rounded">{selectedTicket.payment_notes}</p>
                </div>
              )}

              {selectedTicket.payment_receipt_url && (
                <div>
                  <p className="text-sm text-muted-foreground mb-2">Comprobante de Pago</p>
                  <div className="border rounded-lg overflow-hidden">
                    <img
                      src={selectedTicket.payment_receipt_url || "/placeholder.svg"}
                      alt="Comprobante de pago"
                      className="w-full h-auto"
                    />
                  </div>
                  <Button variant="outline" size="sm" asChild className="mt-2 bg-transparent">
                    <a href={selectedTicket.payment_receipt_url} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="mr-2 h-4 w-4" />
                      Abrir en nueva pestaña
                    </a>
                  </Button>
                </div>
              )}

              {selectedTicket.rejection_reason && (
                <div className="bg-destructive/10 border border-destructive/20 rounded-lg p-4">
                  <p className="text-sm font-medium text-destructive mb-1">Motivo del rechazo</p>
                  <p className="text-sm">{selectedTicket.rejection_reason}</p>
                </div>
              )}
            </div>
          )}

          <DialogFooter className="gap-2">
          {selectedTicket?.status === "confirmed" && <Button variant="outline" onClick={() => handleResendTicket(selectedTicket.id)} disabled={loadingId === selectedTicket.id}>
          {loadingId === selectedTicket.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Mail className="mr-2 h-4 w-4" />}
          {loadingId === selectedTicket.id ? "Enviando..." : "Reenviar entrada con QR"}
          </Button>}
          {selectedTicket && (selectedTicket.payment_method === "mercado_pago" || selectedTicket.payment_method === "external_link" || selectedTicket.payment_provider === "mercadopago") && <Button variant="outline" onClick={() => handleVerifyPayment(selectedTicket.id)} disabled={loadingId === selectedTicket.id}>
  <ExternalLink className="mr-2 h-4 w-4" />
  Verificar en Mercado Pago
  </Button>}
  {selectedTicket?.status === "pending" && (
  <>
  <Button variant="outline" onClick={() => handleResendPaymentLink(selectedTicket.id)} disabled={loadingId === selectedTicket.id}>
  {loadingId === selectedTicket.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Mail className="mr-2 h-4 w-4" />}
  {loadingId === selectedTicket.id ? "Enviando..." : "Reenviar enlace de pago"}
  </Button>
                <Button
                  onClick={() => handleStatusChange(selectedTicket.id, "confirmed")}
                  disabled={loadingId === selectedTicket.id}
                >
                  {loadingId === selectedTicket.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle className="mr-2 h-4 w-4" />}
                  {loadingId === selectedTicket.id ? "Confirmando..." : isAwaitingApproval(selectedTicket) ? "Aprobar solicitud" : "Confirmar Entrada"}
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => {
                    setIsRejectDialogOpen(true)
                  }}
                  disabled={loadingId === selectedTicket.id}
                >
                  <XCircle className="mr-2 h-4 w-4" />
                  Rechazar
                </Button>
              </>
            )}
            {selectedTicket?.status === "confirmed" && (
              <Button
                variant="destructive"
                onClick={() => setIsRejectDialogOpen(true)}
                disabled={loadingId === selectedTicket.id || selectedTicket.cancellation_request_status === "pending"}
              >
                <XCircle className="mr-2 h-4 w-4" />
                {selectedTicket.cancellation_request_status === "pending" ? "Reversión pendiente" : "Solicitar reversión"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isRejectDialogOpen} onOpenChange={setIsRejectDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{selectedTicket?.status === "confirmed" ? "Solicitar reversión" : "Rechazar Entrada"}</DialogTitle>
            <DialogDescription>
              {selectedTicket?.status === "confirmed"
                ? "La entrada no se cancelará ahora. El motivo será enviado al superadmin para su aprobación."
                : "Ingresa el motivo del rechazo. El comprador recibirá un email con esta información."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div>
              <label className="text-sm font-medium mb-2 block">Motivo del rechazo</label>
              <Textarea
                placeholder="Ej: El comprobante de pago no coincide con el monto del ticket..."
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                rows={4}
                className="resize-none"
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setIsRejectDialogOpen(false)
                setRejectionReason("")
              }}
            >
              Cancelar
            </Button>
            <Button
              variant="destructive"
              onClick={handleRejectWithReason}
              disabled={!rejectionReason.trim() || loadingId === selectedTicket?.id}
            >
              <XCircle className="mr-2 h-4 w-4" />
              {selectedTicket?.status === "confirmed" ? "Enviar solicitud" : "Rechazar Entrada"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isBulkRejectDialogOpen} onOpenChange={setIsBulkRejectDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rechazar {selectedIds.size} entrada(s)</DialogTitle>
            <DialogDescription>
              Ingresa el motivo del rechazo. Cada comprador recibirá un email con esta información.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div>
              <label className="text-sm font-medium mb-2 block">Motivo del rechazo</label>
              <Textarea
                placeholder="Ej: El comprobante de pago no coincide con el monto del ticket..."
                value={bulkRejectionReason}
                onChange={(e) => setBulkRejectionReason(e.target.value)}
                rows={4}
                className="resize-none"
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setIsBulkRejectDialogOpen(false)
                setBulkRejectionReason("")
              }}
              disabled={isBulkLoading}
            >
              Cancelar
            </Button>
            <Button
              variant="destructive"
              onClick={handleBulkReject}
              disabled={!bulkRejectionReason.trim() || isBulkLoading}
            >
              <XCircle className="mr-2 h-4 w-4" />
              Rechazar {selectedIds.size} entrada(s)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
