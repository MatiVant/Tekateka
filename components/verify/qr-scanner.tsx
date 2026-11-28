"use client";

import { useState, useEffect, useRef, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { CheckCircle, XCircle, AlertTriangle, Camera, Keyboard, Loader2, Search, UserRoundCheck, Undo2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { alreadyUsedMessage, normalizeQrCode } from '@/lib/door-check-in-format';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

type ManualTicket = {
  id: string;
  buyer_name: string | null;
  attendee_name?: string | null;
  buyer_email?: string | null;
  status: string;
  purchased_at: string | null;
  verified_at?: string | null;
  tier_name?: string | null;
};

type DoorSale = {
  id: string;
  quantity: number;
  unit_price: number;
  buyer_name: string | null;
  buyer_note: string | null;
  created_at: string;
};

type ScanFeedback = {
  type: 'success' | 'error' | 'warning';
  message: string;
  name?: string | null;
  tierName?: string | null;
  ticketId?: string;
};

interface QRScannerProps {
  userId?: string;
  eventId?: string;
  checkerToken?: string;
}

const FEEDBACK_MS = 2000;
const SAME_QR_COOLDOWN_MS = 2500;

function guestName(ticket: { attendee_name?: string | null; buyer_name?: string | null } | null | undefined) {
  return ticket?.attendee_name || ticket?.buyer_name || null;
}

function signalCheckIn(type: ScanFeedback['type']) {
  try {
    if (typeof navigator !== 'undefined') {
      if (type === 'success') navigator.vibrate?.(80);
      else navigator.vibrate?.([80, 60, 120]);
    }
  } catch { /* algunos navegadores no tienen vibración */ }
  try {
    const AudioCtx = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = 'sine';
    osc.frequency.value = type === 'success' ? 880 : type === 'warning' ? 392 : 220;
    gain.gain.value = 0.07;
    osc.start();
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
    osc.stop(ctx.currentTime + 0.22);
    osc.onended = () => void ctx.close();
  } catch { /* iOS puede bloquear el audio si no hubo un gesto */ }
}

export function QRScanner({ eventId, checkerToken }: QRScannerProps) {
  const [scanMode, setScanMode] = useState<'camera' | 'manual'>('camera');
  const [manualCode, setManualCode] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualEmail, setManualEmail] = useState('');
  const [manualTickets, setManualTickets] = useState<ManualTicket[]>([]);
  const [allTickets, setAllTickets] = useState<ManualTicket[]>([]);
  const [ticketSearch, setTicketSearch] = useState('');
  const [doorSales, setDoorSales] = useState<DoorSale[]>([]);
  const [isLoadingAllTickets, setIsLoadingAllTickets] = useState(false);
  const [allTicketsError, setAllTicketsError] = useState<string | null>(null);
  const [manualLookupError, setManualLookupError] = useState<string | null>(null);
  const [isSearchingManual, setIsSearchingManual] = useState(false);
  const [checkingInId, setCheckingInId] = useState<string | null>(null);
  const [manualSearchOpen, setManualSearchOpen] = useState(false);
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null);
  const [undoTicket, setUndoTicket] = useState<{ id: string; name: string } | null>(null);
  const [isUndoing, setIsUndoing] = useState(false);
  const [ticketToRevert, setTicketToRevert] = useState<ManualTicket | null>(null);
  const [confirmRevertFromFeedback, setConfirmRevertFromFeedback] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const scannerControlsRef = useRef<{ stop: () => void } | null>(null);
  const verifyInFlightRef = useRef(false);
  const lastQrRef = useRef<{ code: string; at: number } | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  const canListTickets = Boolean(checkerToken || eventId);

  const doorRequest = useCallback(async (body: Record<string, unknown>) => {
    if (checkerToken) {
      return fetch('/api/check-ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: checkerToken, ...body }),
        cache: 'no-store',
      });
    }
    return fetch('/api/verify-ticket', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId, ...body }),
      cache: 'no-store',
    });
  }, [checkerToken, eventId]);

  const showFeedback = useCallback((next: ScanFeedback) => {
    if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
    setConfirmRevertFromFeedback(false);
    setFeedback(next);
    signalCheckIn(next.type);
    // El cartel ámbar de "ya ingresó" se queda más tiempo, para alcanzar a revertir.
    const delay = next.type === 'warning' && next.ticketId ? 8000 : FEEDBACK_MS;
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      setConfirmRevertFromFeedback(false);
    }, delay);
  }, []);

  const markLocalTickets = useCallback((ticketId: string, status: string, verifiedAt: string | null) => {
    const update = (ticket: ManualTicket) => ticket.id === ticketId ? { ...ticket, status, verified_at: verifiedAt } : ticket;
    setAllTickets((current) => current.map(update));
    setManualTickets((current) => current.map(update));
  }, []);

  const offerUndo = useCallback((ticketId: string, name: string) => {
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    setUndoTicket({ id: ticketId, name });
    undoTimerRef.current = window.setTimeout(() => setUndoTicket(null), 8000);
  }, []);

  const verifyTicket = useCallback(async (rawCode: string) => {
    const qrCode = normalizeQrCode(rawCode);
    if (!qrCode || verifyInFlightRef.current) return;
    const now = Date.now();
    if (lastQrRef.current && lastQrRef.current.code === qrCode && now - lastQrRef.current.at < SAME_QR_COOLDOWN_MS) {
      return;
    }
    lastQrRef.current = { code: qrCode, at: now };
    verifyInFlightRef.current = true;
    setIsScanning(true);
    try {
      const response = await doorRequest({ action: 'check_in', qrCode });
      const payload = await response.json().catch(() => null);
      if (!response.ok && !payload?.type) {
        showFeedback({ type: 'error', message: payload?.error || 'No se pudo verificar la entrada.' });
        return;
      }
      const ticket = payload?.ticket as ManualTicket & { attendee_name?: string | null; tier_name?: string | null; verified_at?: string | null } | undefined;
      const type = (payload?.type ?? 'error') as ScanFeedback['type'];
      showFeedback({
        type,
        message: payload?.message || (type === 'success' ? 'Ingreso registrado.' : 'No se pudo verificar la entrada.'),
        name: guestName(ticket),
        tierName: ticket?.tier_name,
        ticketId: ticket?.id,
      });
      if (ticket?.id) {
        markLocalTickets(ticket.id, ticket.status, ticket.verified_at ?? (ticket.status === 'used' ? new Date().toISOString() : null));
        if (type === 'success') offerUndo(ticket.id, guestName(ticket) || 'esta entrada');
      }
    } catch {
      showFeedback({ type: 'error', message: 'Error al verificar la entrada. Intentá de nuevo.' });
    } finally {
      verifyInFlightRef.current = false;
      setIsScanning(false);
    }
  }, [doorRequest, markLocalTickets, offerUndo, showFeedback]);

  const verifyTicketRef = useRef(verifyTicket);
  useEffect(() => {
    verifyTicketRef.current = verifyTicket;
  }, [verifyTicket]);

  useEffect(() => {
    if (scanMode !== 'camera') return;
    let active = true;
    let stopScanner: (() => void) | null = null;

    const startCamera = async () => {
      setCameraError(null);
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Camera access is unavailable in this browser.');
        }
        const { BrowserQRCodeReader } = await import('@zxing/browser');
        if (!active || !videoRef.current) return;
        const reader = new BrowserQRCodeReader();
        const callback = (decoded: { getText: () => string } | undefined) => {
          if (!active || !decoded) return;
          void verifyTicketRef.current(decoded.getText());
        };
        const controls = await reader.decodeFromConstraints(
          { video: { facingMode: { ideal: 'environment' } } },
          videoRef.current,
          callback,
        );
        stopScanner = () => controls.stop();
        if (!active) {
          stopScanner();
          return;
        }
        scannerControlsRef.current = controls;
      } catch (error) {
        console.error('[v0] Error al iniciar lector QR:', error);
        if (active) setCameraError('No se pudo acceder a la cámara. Revisá los permisos o usá el modo manual.');
      }
    };

    void startCamera();
    return () => {
      active = false;
      stopScanner?.();
      scannerControlsRef.current?.stop();
      scannerControlsRef.current = null;
    };
  }, [scanMode]);

  useEffect(() => () => {
    if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
    if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
  }, []);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const value = manualCode.trim();
    if (!value) return;
    void verifyTicket(value);
    setManualCode('');
  };

  const loadAllTickets = useCallback(async () => {
    if (!canListTickets || isLoadingAllTickets) return;
    setIsLoadingAllTickets(true);
    setAllTicketsError(null);
    try {
      const response = await doorRequest({ action: 'list_all' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'No se pudo cargar la lista de entradas.');
      setAllTickets(payload.tickets ?? []);
      setDoorSales(payload.doorSales ?? []);
    } catch (error) {
      setAllTicketsError(error instanceof Error ? error.message : 'No se pudo cargar la lista de entradas.');
    } finally {
      setIsLoadingAllTickets(false);
    }
  }, [canListTickets, doorRequest, isLoadingAllTickets]);

  const loadAllTicketsRef = useRef(loadAllTickets);
  useEffect(() => {
    loadAllTicketsRef.current = loadAllTickets;
  }, [loadAllTickets]);

  useEffect(() => {
    if (canListTickets) void loadAllTicketsRef.current();
  }, [canListTickets]);

  const searchManualTickets = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!checkerToken || !manualEmail.trim() || isSearchingManual) return;
    setIsSearchingManual(true);
    setManualLookupError(null);
    setManualTickets([]);
    try {
      const response = await doorRequest({ action: 'search_by_email', email: manualEmail.trim() });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'No se pudieron buscar las entradas.');
      setManualTickets(payload.tickets ?? []);
      if (!payload.tickets?.length) setManualLookupError('No encontramos entradas con ese email para este evento. Revisá que esté escrito igual al de la compra.');
    } catch (error) {
      setManualLookupError(error instanceof Error ? error.message : 'No se pudieron buscar las entradas.');
    } finally {
      setIsSearchingManual(false);
    }
  };

  const checkInFromList = async (ticket: ManualTicket) => {
    if (checkingInId || ticket.status !== 'confirmed') return;
    setCheckingInId(ticket.id);
    const previous = { status: ticket.status, verified_at: ticket.verified_at ?? null };
    markLocalTickets(ticket.id, 'used', new Date().toISOString());
    try {
      const response = await doorRequest({ action: 'check_in', ticketId: ticket.id });
      const payload = await response.json().catch(() => null);
      if (!response.ok && !payload?.type) throw new Error(payload?.error || 'No se pudo registrar el ingreso.');
      if (payload?.type !== 'success') {
        markLocalTickets(ticket.id, payload?.ticket?.status ?? previous.status, payload?.ticket?.verified_at ?? previous.verified_at);
        setManualLookupError(payload?.message || 'La entrada no se pudo marcar como usada.');
        return;
      }
      markLocalTickets(ticket.id, 'used', payload.ticket?.verified_at ?? new Date().toISOString());
      offerUndo(ticket.id, guestName(ticket) || 'esta entrada');
    } catch (error) {
      markLocalTickets(ticket.id, previous.status, previous.verified_at);
      setManualLookupError(error instanceof Error ? error.message : 'No se pudo registrar el ingreso.');
    } finally {
      setCheckingInId(null);
    }
  };

  const revertCheckIn = async (ticketId: string) => {
    if (!ticketId || isUndoing) return;
    setIsUndoing(true);
    try {
      const response = await doorRequest({ action: 'undo_check_in', ticketId });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.type === 'error') throw new Error(payload?.error || payload?.message || 'No se pudo revertir el ingreso.');
      markLocalTickets(ticketId, 'confirmed', null);
      setUndoTicket((current) => current?.id === ticketId ? null : current);
      setTicketToRevert(null);
      setConfirmRevertFromFeedback(false);
      setFeedback(null);
    } catch (error) {
      setManualLookupError(error instanceof Error ? error.message : 'No se pudo revertir el ingreso.');
    } finally {
      setIsUndoing(false);
    }
  };

  const normalizedTicketSearch = ticketSearch.trim().toLocaleLowerCase('es-AR');
  const filteredTickets = normalizedTicketSearch
    ? allTickets.filter((ticket) => `${ticket.attendee_name || ''} ${ticket.buyer_name || ''} ${ticket.buyer_email || ''}`.toLocaleLowerCase('es-AR').includes(normalizedTicketSearch))
    : allTickets;
  const enteredCount = allTickets.filter((ticket) => ticket.status === 'used').length;

  const feedbackTitle = feedback?.type === 'success' ? 'INGRESO OK' : feedback?.type === 'warning' ? 'ATENCIÓN' : 'NO VÁLIDA';
  const FeedbackIcon = feedback?.type === 'success' ? CheckCircle : feedback?.type === 'warning' ? AlertTriangle : XCircle;

  return (
    <div className="min-w-0 space-y-6">
      {feedback && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
          role="alert"
          aria-live="assertive"
          onClick={() => {
            setFeedback(null);
            setConfirmRevertFromFeedback(false);
          }}
        >
          <div
            className={`w-full max-w-md rounded-3xl p-8 text-center shadow-2xl ${
              feedback.type === 'success'
                ? 'bg-green-600 text-white'
                : feedback.type === 'warning'
                  ? 'bg-amber-500 text-neutral-950'
                  : 'bg-red-600 text-white'
            }`}
            onClick={(event) => event.stopPropagation()}
          >
            <FeedbackIcon className="mx-auto h-16 w-16" aria-hidden="true" />
            <p className="mt-4 text-3xl font-black tracking-wide">{feedbackTitle}</p>
            {feedback.name && <p className="mt-3 text-2xl font-semibold leading-tight">{feedback.name}</p>}
            {feedback.tierName && <p className="mt-1 text-base opacity-90">{feedback.tierName}</p>}
            <p className="mt-3 text-sm font-medium opacity-90">{feedback.message}</p>
            {feedback.type === 'warning' && feedback.ticketId && (
              confirmRevertFromFeedback ? (
                <div className="mt-5 space-y-3">
                  <p className="text-sm font-medium">¿Revertir el ingreso de {feedback.name || 'esta entrada'}? Va a volver a quedar habilitada.</p>
                  <div className="flex gap-2">
                    <Button type="button" variant="secondary" className="flex-1" onClick={() => setConfirmRevertFromFeedback(false)} disabled={isUndoing}>Cancelar</Button>
                    <Button type="button" className="flex-1 bg-neutral-950 text-white hover:bg-neutral-800" onClick={() => void revertCheckIn(feedback.ticketId!)} disabled={isUndoing}>
                      {isUndoing ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Undo2 className="mr-1 h-4 w-4" />}
                      Sí, revertir
                    </Button>
                  </div>
                </div>
              ) : (
                <Button type="button" variant="secondary" className="mt-5 w-full" onClick={() => {
                  if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
                  setConfirmRevertFromFeedback(true);
                }} disabled={isUndoing}>
                  <Undo2 className="mr-2 h-4 w-4" />
                  Revertir ingreso
                </Button>
              )
            )}
          </div>
        </div>
      )}

      {undoTicket && (
        <div className="flex items-center justify-between gap-3 rounded-xl border bg-card p-3 text-sm shadow-sm" role="status">
          <p>Ingresó <strong>{undoTicket.name}</strong>.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void revertCheckIn(undoTicket.id)} disabled={isUndoing}>
            {isUndoing ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Undo2 className="mr-1 h-4 w-4" />}
            Deshacer
          </Button>
        </div>
      )}

      {/* Selector de modo */}
      <div className="flex gap-2 p-1 bg-muted rounded-lg">
        <Button
          type="button"
          variant={scanMode === 'camera' ? 'default' : 'ghost'}
          className="flex-1"
          onClick={() => setScanMode('camera')}
        >
          <Camera className="mr-2 h-4 w-4" />
          Cámara
        </Button>
        <Button
          type="button"
          variant={scanMode === 'manual' ? 'default' : 'ghost'}
          className="flex-1"
          onClick={() => setScanMode('manual')}
        >
          <Keyboard className="mr-2 h-4 w-4" />
          Manual
        </Button>
      </div>

      {/* Modo cámara: se mantiene encendida, el resultado aparece encima */}
      {scanMode === 'camera' && (
        <div className="space-y-4">
          {cameraError ? <Alert variant="destructive"><Camera className="h-4 w-4" /><AlertDescription>{cameraError}</AlertDescription></Alert> : (
            <div className="overflow-hidden rounded-xl border bg-black">
              <div className="relative">
                <video ref={videoRef} className="aspect-[3/4] w-full object-cover sm:aspect-video" muted playsInline />
                {isScanning && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/45">
                    <div className="rounded-full bg-white px-5 py-3 text-sm font-black tracking-[0.2em] text-primary shadow-lg" role="status" aria-live="polite">VERIFICANDO…</div>
                  </div>
                )}
              </div>
              <p className="p-3 text-center text-sm font-bold tracking-[0.18em] text-white" role="status" aria-live="polite">{isScanning ? 'VERIFICANDO…' : 'ESCANEANDO'}</p>
              <p className="pb-3 text-center text-xs text-white/70">Apuntá la cámara al QR de la entrada. Si está ok, el ingreso se registra solo.</p>
            </div>
          )}
          <Button type="button" variant="outline" className="w-full" onClick={() => setScanMode('manual')} disabled={isScanning}>Usar modo manual</Button>
        </div>
      )}

      {/* Modo manual */}
      {scanMode === 'manual' && (
        <form onSubmit={handleManualSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="qrCode">Código QR del Ticket</Label>
            <Input
              id="qrCode"
              type="text"
              placeholder="Código o enlace /ticket/..."
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
              }}
              autoFocus
              className="font-mono"
            />
            <p className="text-xs text-muted-foreground">
              Pegá el código QR o el enlace completo de la entrada
            </p>
          </div>
          <Button type="submit" className="w-full" disabled={isScanning || !manualCode.trim()}>
            {isScanning ? <><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Verificando...</> : 'Dar ingreso'}
          </Button>
        </form>
      )}

      {canListTickets && (
        <div className="flex flex-col gap-4">
          <section className="rounded-xl border bg-card p-4 sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-semibold">Lista de entradas</h2>
                <p className="text-sm text-muted-foreground">Registrá el ingreso acá si no podés leer el QR. La lista no se cierra.</p>
                {allTickets.length > 0 && (
                  <p className="mt-1 text-sm font-medium" aria-live="polite">Ingresaron {enteredCount} de {allTickets.length}</p>
                )}
              </div>
              <Button type="button" variant="outline" onClick={() => void loadAllTickets()} disabled={isLoadingAllTickets}>
                {isLoadingAllTickets ? <><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Cargando…</> : allTickets.length || doorSales.length ? 'Actualizar lista' : 'Ver todas las entradas'}
              </Button>
            </div>
            {allTicketsError && <p role="alert" className="mt-3 text-sm text-destructive">{allTicketsError}</p>}
            {allTickets.length > 0 && (
              <>
              <div className="relative mt-4">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input
                  type="search"
                  value={ticketSearch}
                  onChange={(event) => setTicketSearch(event.target.value)}
                  placeholder="Buscar por nombre, email o a nombre de"
                  aria-label="Buscar entrada por nombre, email o a nombre de"
                  className="pl-9"
                />
              </div>
              <p className="mt-2 text-xs text-muted-foreground" aria-live="polite">
                {filteredTickets.length} {filteredTickets.length === 1 ? 'entrada encontrada' : 'entradas encontradas'}
              </p>
              {filteredTickets.length > 0 ? <>
              <div className="mt-4 hidden overflow-x-auto rounded-lg border md:block">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="bg-muted/60 text-left">
                    <tr>
                      <th className="px-3 py-2 font-medium">Titular</th>
                      <th className="px-3 py-2 font-medium">Tipo</th>
                      <th className="px-3 py-2 font-medium">Estado</th>
                      <th className="px-3 py-2 font-medium">¿Ingresó?</th>
                      <th className="px-3 py-2 text-right font-medium">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {filteredTickets.map((ticket) => {
                      const entered = ticket.status === 'used';
                      return (
                        <tr key={ticket.id}>
                          <td className="px-3 py-3">
                            <p className="font-medium">{ticket.attendee_name || ticket.buyer_name || 'Titular sin nombre'}</p>
                            {ticket.attendee_name && <p className="text-xs text-muted-foreground">Comprado por {ticket.buyer_name}</p>}
                            {ticket.buyer_email && <p className="text-xs text-muted-foreground">{ticket.buyer_email}</p>}
                          </td>
                          <td className="px-3 py-3 text-muted-foreground">{ticket.tier_name || 'General'}</td>
                          <td className="px-3 py-3 text-muted-foreground">{ticket.status === 'confirmed' ? 'Confirmada' : 'Utilizada'}</td>
                          <td className="px-3 py-3">
                            <Badge variant={entered ? 'default' : 'outline'}>{entered ? 'Sí' : 'No'}</Badge>
                          </td>
                          <td className="px-3 py-3 text-right">
                            {ticket.status === 'confirmed' && (
                              <Button type="button" size="sm" onClick={() => void checkInFromList(ticket)} disabled={checkingInId === ticket.id || isUndoing}>
                                {checkingInId === ticket.id ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <CheckCircle className="mr-1 h-4 w-4" />}
                                Dar ingreso
                              </Button>
                            )}
                            {entered && (
                              <Button type="button" size="sm" variant="outline" onClick={() => setTicketToRevert(ticket)} disabled={isUndoing}>
                                <Undo2 className="mr-1 h-4 w-4" />
                                Revertir ingreso
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="mt-4 space-y-2 md:hidden" aria-label="Entradas disponibles">
                {filteredTickets.map((ticket) => {
                  const entered = ticket.status === 'used';
                  return (
                    <article key={ticket.id} className="rounded-xl border bg-background p-3">
                      <div className="flex min-w-0 items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="break-words font-medium leading-tight">{ticket.attendee_name || ticket.buyer_name || 'Titular sin nombre'}</p>
                          {ticket.attendee_name && <p className="mt-0.5 text-xs text-muted-foreground">Comprado por {ticket.buyer_name}</p>}
                          {ticket.buyer_email && <p className="mt-1 truncate text-xs text-muted-foreground">{ticket.buyer_email}</p>}
                          {ticket.tier_name && <p className="mt-1 text-xs text-muted-foreground">{ticket.tier_name}</p>}
                        </div>
                        {entered ? (
                          <Badge variant="default" className="shrink-0 text-[10px]">Ingresó</Badge>
                        ) : (
                          <Badge variant="outline" className="shrink-0 text-[10px]">No ingresó</Badge>
                        )}
                      </div>
                      {entered && ticket.verified_at && (
                        <p className="mt-2 text-xs text-muted-foreground">{alreadyUsedMessage(ticket.verified_at)}</p>
                      )}
                      {ticket.status === 'confirmed' && (
                        <Button type="button" size="sm" className="mt-3 w-full" onClick={() => void checkInFromList(ticket)} disabled={checkingInId === ticket.id || isUndoing}>
                          {checkingInId === ticket.id ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <CheckCircle className="mr-1 h-4 w-4" />}
                          Dar ingreso
                        </Button>
                      )}
                      {entered && (
                        <Button type="button" size="sm" variant="outline" className="mt-3 w-full" onClick={() => setTicketToRevert(ticket)} disabled={isUndoing}>
                          <Undo2 className="mr-1 h-4 w-4" />
                          Revertir ingreso
                        </Button>
                      )}
                    </article>
                  );
                })}
              </div>
              </> : <p className="mt-4 rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">No encontramos entradas con esa búsqueda.</p>}
              </>
            )}
            {doorSales.length > 0 && (
              <div className="mt-6">
                <h3 className="font-semibold">Ventas en puerta</h3>
                <p className="text-sm text-muted-foreground">No generan QR; quedan registradas como ventas cobradas en el acceso.</p>
                <div className="mt-3 hidden overflow-x-auto rounded-lg border md:block">
                  <table className="w-full min-w-[640px] text-sm">
                    <thead className="bg-muted/60 text-left">
                      <tr>
                        <th className="px-3 py-2 font-medium">Comprador</th>
                        <th className="px-3 py-2 font-medium">Origen</th>
                        <th className="px-3 py-2 font-medium">Cantidad</th>
                        <th className="px-3 py-2 font-medium">Precio</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {doorSales.map((sale) => (
                        <tr key={sale.id}>
                          <td className="px-3 py-3">
                            <p className="font-medium">{sale.buyer_name || 'Venta sin nombre'}</p>
                            {sale.buyer_note && <p className="text-xs text-muted-foreground">{sale.buyer_note}</p>}
                          </td>
                          <td className="px-3 py-3 text-muted-foreground">Puerta</td>
                          <td className="px-3 py-3">{sale.quantity}</td>
                          <td className="px-3 py-3">{new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(Number(sale.unit_price))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-3 space-y-2 md:hidden" aria-label="Ventas en puerta">
                  {doorSales.map((sale) => (
                    <article key={sale.id} className="rounded-xl border bg-background p-3">
                      <div className="flex min-w-0 items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{sale.buyer_name || 'Venta sin nombre'}</p>
                          {sale.buyer_note && <p className="truncate text-xs text-muted-foreground">{sale.buyer_note}</p>}
                        </div>
                        <Badge variant="secondary" className="shrink-0">{sale.quantity} {sale.quantity === 1 ? 'entrada' : 'entradas'}</Badge>
                      </div>
                      <p className="mt-2 text-sm text-muted-foreground">{new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(Number(sale.unit_price))} por entrada · Puerta</p>
                    </article>
                  ))}
                </div>
              </div>
            )}
          </section>

          {checkerToken && (
          <section className="rounded-xl border bg-card p-4 sm:p-5">
          <button
            type="button"
            className="flex w-full items-center justify-between gap-3 text-left"
            aria-expanded={manualSearchOpen}
            onClick={() => {
              setManualSearchOpen((open) => !open);
              setManualLookupError(null);
            }}
          >
            <span className="flex items-center gap-3">
              <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><UserRoundCheck aria-hidden="true" /></span>
              <span>
                <span className="block font-medium">¿No se puede leer el QR?</span>
                <span className="mt-0.5 block text-sm text-muted-foreground">Buscá la compra por el email del titular.</span>
              </span>
            </span>
            <Search aria-hidden="true" className="shrink-0 text-muted-foreground" />
          </button>

          {manualSearchOpen && (
            <div className="mt-5 border-t pt-5">
              <form onSubmit={searchManualTickets} className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="grid flex-1 gap-2">
                  <Label htmlFor="manual-buyer-email">Email usado en la compra</Label>
                  <Input
                    id="manual-buyer-email"
                    type="email"
                    autoComplete="off"
                    required
                    maxLength={254}
                    placeholder="nombre@correo.com"
                    value={manualEmail}
                    onChange={(event) => setManualEmail(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
                    }}
                  />
                </div>
                <Button type="submit" variant="outline" disabled={isSearchingManual || !manualEmail.trim()}>
                  <Search className="mr-1 h-4 w-4" />
                  {isSearchingManual ? 'Buscando…' : 'Buscar entradas'}
                </Button>
              </form>

              {manualLookupError && <p role="alert" className="mt-3 text-sm text-destructive">{manualLookupError}</p>}

              {manualTickets.length > 0 && (
                <ul className="mt-4 flex flex-col gap-2" aria-label="Entradas encontradas">
                  {manualTickets.map((ticket) => {
                    const canCheckIn = ticket.status === 'confirmed';
                    const statusLabel = ticket.status === 'confirmed' ? 'Lista para ingresar' : ticket.status === 'used' ? 'Ya utilizada' : ticket.status === 'cancelled' ? 'Cancelada' : 'Pendiente';
                    return (
                      <li key={ticket.id} className="flex flex-col gap-3 rounded-xl border p-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{ticket.attendee_name || ticket.buyer_name || 'Titular sin nombre'}</p>
                          {ticket.attendee_name && <p className="truncate text-xs text-muted-foreground">Comprado por {ticket.buyer_name}</p>}
                          <p className="mt-1 text-xs text-muted-foreground">Compra {ticket.purchased_at ? new Date(ticket.purchased_at).toLocaleDateString('es-AR') : ''}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <Badge variant={ticket.status === 'used' ? 'secondary' : canCheckIn ? 'outline' : 'destructive'}>{statusLabel}</Badge>
                          {canCheckIn && (
                            <Button type="button" size="sm" onClick={() => void checkInFromList(ticket)} disabled={checkingInId === ticket.id || isUndoing}>
                              {checkingInId === ticket.id ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <CheckCircle className="mr-1 h-4 w-4" />}
                              Dar ingreso
                            </Button>
                          )}
                          {ticket.status === 'used' && (
                            <Button type="button" size="sm" variant="outline" onClick={() => setTicketToRevert(ticket)} disabled={isUndoing}>
                              <Undo2 className="mr-1 h-4 w-4" />
                              Revertir ingreso
                            </Button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
          </section>
          )}
        </div>
      )}
      <AlertDialog open={Boolean(ticketToRevert)} onOpenChange={(open) => { if (!open && !isUndoing) setTicketToRevert(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Revertir este ingreso?</AlertDialogTitle>
            <AlertDialogDescription>
              {ticketToRevert
                ? `La entrada de ${guestName(ticketToRevert) || 'este titular'} va a volver a quedar confirmada y se va a poder volver a usar en la puerta.`
                : 'La entrada va a volver a quedar confirmada y se va a poder volver a usar en la puerta.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isUndoing}>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={(event) => { event.preventDefault(); if (ticketToRevert) void revertCheckIn(ticketToRevert.id); }} disabled={isUndoing}>
              {isUndoing ? 'Revirtiendo…' : 'Sí, revertir ingreso'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
