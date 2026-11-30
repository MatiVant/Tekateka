'use server'

import { createClient } from '@/lib/supabase/server'
import { createClient as createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'
import { isMissingOwnershipTable, OWNERSHIP_TABLE_DISABLED_MESSAGE } from '@/lib/event-ownership'

type ActionResult = { success: true; message: string } | { success: false; error: string }

function fail(error: string): ActionResult {
  return { success: false, error }
}

function ok(message: string): ActionResult {
  return { success: true, message }
}

function normalizeEmail(value: string) {
  return value.trim().toLowerCase()
}

function escapeIlike(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
}

function revalidateEvent(eventId: string) {
  revalidatePath('/admin')
  revalidatePath(`/admin/events/${eventId}`)
  revalidatePath(`/admin/events/${eventId}/edit`)
}

async function findProfileByEmail(email: string) {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('profiles')
    .select('id, email, role')
    .ilike('email', escapeIlike(email))
    .maybeSingle()

  if (error) throw error
  return data
}

export async function requestOwnershipTransfer(eventId: string, targetEmail: string): Promise<ActionResult> {
  try {
    const email = normalizeEmail(targetEmail)
    if (!email.includes('@') || email.length > 180) {
      return fail('Ingresá un email válido.')
    }

    const supabase = await createClient()
    const { data: { user: currentUser } } = await supabase.auth.getUser()
    if (!currentUser) return fail('Tenés que iniciar sesión.')

    const { data: event, error: eventError } = await supabase
      .from('events')
      .select('id, organizer_id, title')
      .eq('id', eventId)
      .eq('organizer_id', currentUser.id)
      .maybeSingle()

    if (eventError || !event) {
      return fail('Evento no encontrado o no tenés permisos.')
    }

    const targetProfile = await findProfileByEmail(email)
    if (!targetProfile) {
      return fail('No hay un usuario registrado con ese email. La otra persona tiene que haberse creado una cuenta en Tekateka.')
    }

    if (targetProfile.id === currentUser.id) {
      return fail('No podés transferirte el evento a vos mismo.')
    }

    if (targetProfile.role !== 'organizer' && targetProfile.role !== 'superadmin') {
      return fail('Esa persona tiene que ser organizadora para poder recibir el evento.')
    }

    const { data: existingTransfer, error: existingError } = await supabase
      .from('event_ownership_transfers')
      .select('id')
      .eq('event_id', eventId)
      .eq('status', 'pending')
      .maybeSingle()

    if (existingError) {
      if (isMissingOwnershipTable(existingError)) return fail(OWNERSHIP_TABLE_DISABLED_MESSAGE)
      throw existingError
    }

    if (existingTransfer) {
      return fail('Ya existe una solicitud pendiente para este evento.')
    }

    const { error: createError } = await supabase
      .from('event_ownership_transfers')
      .insert({
        event_id: eventId,
        current_owner_id: currentUser.id,
        proposed_owner_id: targetProfile.id,
        proposed_owner_email: targetProfile.email || email,
      })

    if (createError) {
      if (isMissingOwnershipTable(createError)) return fail(OWNERSHIP_TABLE_DISABLED_MESSAGE)
      throw createError
    }

    revalidateEvent(eventId)
    return ok('Solicitud de transferencia creada.')
  } catch (error) {
    console.error('[ownership] Error requesting transfer:', error)
    return fail('No se pudo crear la solicitud. Intentá de nuevo.')
  }
}

export async function acceptOwnershipTransfer(transferId: string): Promise<ActionResult> {
  try {
    const supabase = await createClient()
    const { data: { user: currentUser } } = await supabase.auth.getUser()
    if (!currentUser) return fail('Tenés que iniciar sesión.')

    const { data: transfer, error: fetchError } = await supabase
      .from('event_ownership_transfers')
      .select('*')
      .eq('id', transferId)
      .eq('proposed_owner_id', currentUser.id)
      .eq('status', 'pending')
      .maybeSingle()

    if (fetchError) {
      if (isMissingOwnershipTable(fetchError)) return fail(OWNERSHIP_TABLE_DISABLED_MESSAGE)
      throw fetchError
    }
    if (!transfer) return fail('Solicitud no encontrada.')

    const adminSupabase = createAdminClient()

    // Primero el evento: si esto falla, la solicitud sigue pendiente.
    const { data: updatedEvent, error: updateEventError } = await adminSupabase
      .from('events')
      .update({ organizer_id: currentUser.id })
      .eq('id', transfer.event_id)
      .eq('organizer_id', transfer.current_owner_id)
      .select('id')
      .maybeSingle()

    if (updateEventError) throw updateEventError
    if (!updatedEvent) {
      return fail('El evento ya no está a nombre de quien envió la solicitud. Actualizá la página.')
    }

    const { error: updateTransferError } = await adminSupabase
      .from('event_ownership_transfers')
      .update({ status: 'accepted', responded_at: new Date().toISOString() })
      .eq('id', transferId)
      .eq('status', 'pending')

    if (updateTransferError) throw updateTransferError

    revalidateEvent(transfer.event_id)
    return ok('Transferencia aceptada.')
  } catch (error) {
    console.error('[ownership] Error accepting transfer:', error)
    return fail('No se pudo aceptar la transferencia. Intentá de nuevo.')
  }
}

export async function rejectOwnershipTransfer(transferId: string): Promise<ActionResult> {
  try {
    const supabase = await createClient()
    const { data: { user: currentUser } } = await supabase.auth.getUser()
    if (!currentUser) return fail('Tenés que iniciar sesión.')

    const { data: transfer, error: fetchError } = await supabase
      .from('event_ownership_transfers')
      .select('id')
      .eq('id', transferId)
      .eq('proposed_owner_id', currentUser.id)
      .eq('status', 'pending')
      .maybeSingle()

    if (fetchError) {
      if (isMissingOwnershipTable(fetchError)) return fail(OWNERSHIP_TABLE_DISABLED_MESSAGE)
      throw fetchError
    }
    if (!transfer) return fail('Solicitud no encontrada.')

    const { error: updateError } = await supabase
      .from('event_ownership_transfers')
      .update({
        status: 'rejected',
        responded_at: new Date().toISOString(),
      })
      .eq('id', transferId)
      .eq('status', 'pending')

    if (updateError) {
      if (isMissingOwnershipTable(updateError)) return fail(OWNERSHIP_TABLE_DISABLED_MESSAGE)
      throw updateError
    }

    revalidatePath('/admin')
    return ok('Transferencia rechazada.')
  } catch (error) {
    console.error('[ownership] Error rejecting transfer:', error)
    return fail('No se pudo rechazar la solicitud. Intentá de nuevo.')
  }
}

export async function cancelOwnershipTransfer(transferId: string): Promise<ActionResult> {
  try {
    const supabase = await createClient()
    const { data: { user: currentUser } } = await supabase.auth.getUser()
    if (!currentUser) return fail('Tenés que iniciar sesión.')

    const { data: transfer, error: fetchError } = await supabase
      .from('event_ownership_transfers')
      .select('event_id')
      .eq('id', transferId)
      .eq('current_owner_id', currentUser.id)
      .eq('status', 'pending')
      .maybeSingle()

    if (fetchError) {
      if (isMissingOwnershipTable(fetchError)) return fail(OWNERSHIP_TABLE_DISABLED_MESSAGE)
      throw fetchError
    }
    if (!transfer) return fail('Solicitud no encontrada.')

    const { error: updateError } = await supabase
      .from('event_ownership_transfers')
      .update({
        status: 'cancelled',
        responded_at: new Date().toISOString(),
      })
      .eq('id', transferId)
      .eq('status', 'pending')

    if (updateError) {
      if (isMissingOwnershipTable(updateError)) return fail(OWNERSHIP_TABLE_DISABLED_MESSAGE)
      throw updateError
    }

    revalidateEvent(transfer.event_id)
    return ok('Solicitud de transferencia cancelada.')
  } catch (error) {
    console.error('[ownership] Error cancelling transfer:', error)
    return fail('No se pudo cancelar la solicitud. Intentá de nuevo.')
  }
}
