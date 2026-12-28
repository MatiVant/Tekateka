-- =============================================================================
-- 052 — Integración Mercado Pago (Checkout Pro + OAuth por organizador)
-- =============================================================================
-- Qué hace:
--   1) Columnas de pago en tickets (si faltan)
--   2) Tabla mercadopago_connections (tokens OAuth por productor)
--   3) Tabla external_payment_notifications (pagos de links externos)
--   4) Tabla platform_movements (movimientos de cobros aprobados)
--   5) RPC process_mercadopago_payment (idempotente)
--   6) Índices + RLS
--
-- Cómo correrlo:
--   Pegá este archivo en el SQL Editor de Supabase (proyecto de producción) y ejecutalo.
--   Es idempotente: usa IF NOT EXISTS / CREATE OR REPLACE.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) Columnas de tickets usadas por checkout / webhook / verify / resume
-- -----------------------------------------------------------------------------
alter table public.tickets
  add column if not exists payment_method text,
  add column if not exists payment_status text,
  add column if not exists payment_provider text,
  add column if not exists payment_id text,
  add column if not exists mercado_pago_reference text,
  add column if not exists charged_amount numeric(12,2),
  add column if not exists payment_fee_amount numeric(12,2) not null default 0,
  add column if not exists net_amount numeric(12,2),
  add column if not exists paid_at timestamptz,
  add column if not exists payment_resume_token_hash text,
  add column if not exists payment_resume_expires_at timestamptz,
  add column if not exists purchase_group_id uuid;

create index if not exists tickets_payment_id_idx on public.tickets(payment_id);
create index if not exists tickets_mercado_pago_reference_idx on public.tickets(mercado_pago_reference);
create index if not exists tickets_payment_resume_token_hash_idx on public.tickets(payment_resume_token_hash);
create index if not exists tickets_purchase_group_id_idx on public.tickets(purchase_group_id);
create index if not exists tickets_payment_status_idx on public.tickets(payment_status);

comment on column public.tickets.payment_provider is 'Proveedor de cobro: mercadopago, etc.';
comment on column public.tickets.mercado_pago_reference is 'Preference ID de Checkout Pro';
comment on column public.tickets.payment_id is 'Payment ID de Mercado Pago una vez informado';
comment on column public.tickets.payment_fee_amount is 'Recargo al comprador por costos de MP (no marketplace_fee)';

-- -----------------------------------------------------------------------------
-- 2) Conexiones OAuth por organizador/productor
-- -----------------------------------------------------------------------------
create table if not exists public.mercadopago_connections (
  id uuid primary key default gen_random_uuid(),
  producer_id uuid not null references public.profiles(id) on delete cascade,
  mp_user_id text not null,
  access_token text not null,
  refresh_token text,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (producer_id),
  unique (mp_user_id)
);

create index if not exists mercadopago_connections_mp_user_id_idx
  on public.mercadopago_connections(mp_user_id);

alter table public.mercadopago_connections enable row level security;

do $$ begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'mercadopago_connections'
      and policyname = 'mercadopago_connections_select_own'
  ) then
    create policy "mercadopago_connections_select_own"
      on public.mercadopago_connections
      for select
      using (
        producer_id = auth.uid()
        or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'superadmin')
      );
  end if;
end $$;

-- Sin policies de insert/update/delete para clientes: solo service role (API routes).

comment on table public.mercadopago_connections is 'Tokens OAuth de Mercado Pago por organizador. Solo escribe el backend con service role.';

-- -----------------------------------------------------------------------------
-- 3) Notificaciones de pagos externos (link de MP cargado a mano en el evento)
-- -----------------------------------------------------------------------------
create table if not exists public.external_payment_notifications (
  id uuid primary key default gen_random_uuid(),
  payment_id text not null,
  producer_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending_review',
  amount numeric(12,2),
  currency text,
  payer_email text,
  payment_date timestamptz,
  raw_status text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (payment_id)
);

create index if not exists external_payment_notifications_producer_id_idx
  on public.external_payment_notifications(producer_id);

alter table public.external_payment_notifications enable row level security;

do $$ begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'external_payment_notifications'
      and policyname = 'external_payment_notifications_select_own'
  ) then
    create policy "external_payment_notifications_select_own"
      on public.external_payment_notifications
      for select
      using (
        producer_id = auth.uid()
        or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'superadmin')
      );
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 4) Movimientos de plataforma (cobros aprobados, etc.)
-- -----------------------------------------------------------------------------
create table if not exists public.platform_movements (
  id uuid primary key default gen_random_uuid(),
  event_id uuid references public.events(id) on delete set null,
  organizer_id uuid references public.profiles(id) on delete set null,
  ticket_id uuid references public.tickets(id) on delete set null,
  movement_type text not null,
  amount numeric(12,2) not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists platform_movements_event_id_idx on public.platform_movements(event_id);
create index if not exists platform_movements_organizer_id_idx on public.platform_movements(organizer_id);
create index if not exists platform_movements_movement_type_idx on public.platform_movements(movement_type);
create index if not exists platform_movements_payment_id_idx
  on public.platform_movements ((metadata->>'payment_id'));

-- Evita movimientos duplicados del mismo payment_id + tipo para el mismo evento.
create unique index if not exists platform_movements_event_type_payment_uidx
  on public.platform_movements (event_id, movement_type, (metadata->>'payment_id'))
  where metadata ? 'payment_id';

alter table public.platform_movements enable row level security;

do $$ begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'platform_movements'
      and policyname = 'platform_movements_select_own_or_superadmin'
  ) then
    create policy "platform_movements_select_own_or_superadmin"
      on public.platform_movements
      for select
      using (
        organizer_id = auth.uid()
        or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'superadmin')
      );
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 5) RPC idempotente para aplicar estado de pago MP sobre entradas
-- -----------------------------------------------------------------------------
create or replace function public.process_mercadopago_payment(
  p_ticket_ids uuid[],
  p_payment_id text,
  p_payment_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer := 0;
  v_status text := lower(coalesce(p_payment_status, 'pending'));
begin
  if p_ticket_ids is null or array_length(p_ticket_ids, 1) is null then
    return jsonb_build_object('updated', 0, 'status', v_status);
  end if;

  if v_status = 'approved' then
    update public.tickets
    set
      payment_id = p_payment_id,
      payment_provider = 'mercadopago',
      payment_method = coalesce(payment_method, 'mercado_pago'),
      payment_status = 'approved',
      status = case when status = 'pending' then 'confirmed' else status end,
      paid_at = coalesce(paid_at, now())
    where id = any(p_ticket_ids)
      and status is distinct from 'cancelled';
    get diagnostics v_updated = row_count;

  elsif v_status = 'refunded' then
    -- Marca el pago como reembolsado sin tocar stock ni cancelar entradas usadas.
    update public.tickets
    set
      payment_id = p_payment_id,
      payment_provider = 'mercadopago',
      payment_status = 'refunded'
    where id = any(p_ticket_ids)
      and status is distinct from 'cancelled';
    get diagnostics v_updated = row_count;

  elsif v_status in ('rejected', 'cancelled') then
    update public.tickets
    set
      payment_id = p_payment_id,
      payment_provider = 'mercadopago',
      payment_status = 'rejected'
    where id = any(p_ticket_ids)
      and status is distinct from 'cancelled'
      and coalesce(payment_status, '') is distinct from 'approved';
    get diagnostics v_updated = row_count;

  else
    -- pending / in_process / etc.: no degrada un aprobado.
    update public.tickets
    set
      payment_id = coalesce(p_payment_id, payment_id),
      payment_provider = 'mercadopago',
      payment_status = 'pending'
    where id = any(p_ticket_ids)
      and status is distinct from 'cancelled'
      and coalesce(payment_status, '') is distinct from 'approved';
    get diagnostics v_updated = row_count;
  end if;

  return jsonb_build_object(
    'updated', v_updated,
    'status', v_status,
    'payment_id', p_payment_id
  );
end;
$$;

revoke all on function public.process_mercadopago_payment(uuid[], text, text) from public;
grant execute on function public.process_mercadopago_payment(uuid[], text, text) to service_role;

comment on function public.process_mercadopago_payment(uuid[], text, text) is
  'Aplica estado de pago de Mercado Pago a entradas de forma idempotente. No modifica stock.';
