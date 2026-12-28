import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { CheckCircle2, CreditCard } from "lucide-react"

const ERROR_MESSAGES: Record<string, string> = {
  state: "La conexión se canceló o expiró. Volvé a intentar.",
  authorization: "Mercado Pago no autorizó la cuenta. Revisá las credenciales de la aplicación.",
  storage: "No se pudo guardar la conexión. Verificá que el script SQL de Mercado Pago esté corrido en Supabase.",
  config: "Faltan variables de entorno de Mercado Pago en Vercel.",
  unavailable: "La conexión de Mercado Pago todavía no está habilitada para organizadores.",
  disconnect: "No se pudo desconectar la cuenta. Intentá de nuevo.",
}

export function MercadoPagoConnect({
  connected = false,
  isSuperadmin = false,
  status,
}: {
  connected?: boolean
  isSuperadmin?: boolean
  status?: { connected?: boolean; disconnected?: boolean; error?: string | null }
}) {
  const errorMessage = status?.error ? ERROR_MESSAGES[status.error] || "No se pudo completar la operación con Mercado Pago." : null

  return (
    <section className="mb-8 flex flex-col gap-4 rounded-lg border border-border bg-card p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <CreditCard className="mt-1 h-5 w-5 text-primary" />
          <div>
            <h2 className="font-semibold">Cobros con Mercado Pago</h2>
            <p className="text-sm text-muted-foreground">
              {isSuperadmin
                ? "Conectá tu cuenta para recibir pagos de tus propios eventos vía Checkout Pro."
                : "Conectá tu cuenta para recibir pagos de tus eventos."}
            </p>
          </div>
        </div>
        {isSuperadmin ? (
          connected ? (
            <div className="flex flex-col items-start gap-2 sm:items-end">
              <span className="inline-flex items-center gap-2 text-sm text-primary">
                <CheckCircle2 className="h-4 w-4" />
                Cuenta conectada
              </span>
              <Button asChild variant="outline" size="sm">
                <Link href="/api/mercadopago/oauth/disconnect">Desconectar</Link>
              </Button>
            </div>
          ) : (
            <Button asChild>
              <Link href="/api/mercadopago/oauth/connect">Conectar Mercado Pago</Link>
            </Button>
          )
        ) : (
          <span className="inline-flex cursor-not-allowed items-center rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
            Disponible próximamente
          </span>
        )}
      </div>

      {status?.connected && (
        <Alert>
          <AlertDescription>Mercado Pago quedó conectado correctamente.</AlertDescription>
        </Alert>
      )}
      {status?.disconnected && (
        <Alert>
          <AlertDescription>Se desconectó la cuenta de Mercado Pago.</AlertDescription>
        </Alert>
      )}
      {errorMessage && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      )}
    </section>
  )
}
