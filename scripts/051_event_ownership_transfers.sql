-- Transferencia de dueño de un evento: el dueño actual pide pasárselo a otro
-- organizador, y esa persona lo acepta o lo rechaza.
-- Idempotente: se puede correr aunque la tabla ya exista.

create table if not exists public.event_ownership_transfers (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  current_owner_id uuid not null references public.profiles(id),
  proposed_owner_id uuid not null references public.profiles(id),
  proposed_owner_email text not null,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected', 'cancelled')),
  created_at timestamp with time zone default now(),
  responded_at timestamp with time zone
);

create index if not exists event_ownership_transfers_event_id_idx
  on public.event_ownership_transfers(event_id);

create index if not exists event_ownership_transfers_proposed_owner_idx
  on public.event_ownership_transfers(proposed_owner_id, status);

create unique index if not exists event_ownership_transfers_one_pending_per_event
  on public.event_ownership_transfers(event_id)
  where status = 'pending';

comment on table public.event_ownership_transfers is
  'Solicitudes para pasar el organizer_id de un evento a otro usuario registrado.';

alter table public.event_ownership_transfers enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'event_ownership_transfers'
      and policyname = 'event_ownership_transfers_select_involved'
  ) then
    create policy "event_ownership_transfers_select_involved"
      on public.event_ownership_transfers for select
      using (auth.uid() = current_owner_id or auth.uid() = proposed_owner_id);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'event_ownership_transfers'
      and policyname = 'event_ownership_transfers_insert_current_owner'
  ) then
    create policy "event_ownership_transfers_insert_current_owner"
      on public.event_ownership_transfers for insert
      with check (
        auth.uid() = current_owner_id
        and status = 'pending'
        and exists (
          select 1 from public.events e
          where e.id = event_id and e.organizer_id = auth.uid()
        )
      );
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'event_ownership_transfers'
      and policyname = 'event_ownership_transfers_update_involved'
  ) then
    create policy "event_ownership_transfers_update_involved"
      on public.event_ownership_transfers for update
      using (
        (auth.uid() = current_owner_id or auth.uid() = proposed_owner_id)
        and status = 'pending'
      )
      with check (
        (auth.uid() = current_owner_id and status = 'cancelled')
        or (auth.uid() = proposed_owner_id and status in ('accepted', 'rejected'))
      );
  end if;
end
$$;

notify pgrst, 'reload schema';
