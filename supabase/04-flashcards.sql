-- =====================================================================
-- App francés · Paso 4: flashcards
-- Pegar entero en Supabase → SQL Editor → New query → Run.
-- =====================================================================

create table if not exists public.flashcards (
  id          uuid        primary key default gen_random_uuid(),
  usuario     uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  tipo        text        not null default 'vocabulario' check (tipo in ('vocabulario', 'gramatica')),
  categoria   text        not null,                  -- Verbos, Nombres, Adjetivos, Expresiones…
  clave       text        not null,                  -- para no guardar dos veces la misma tarjeta
  frente      text        not null,                  -- savais · femme · avoir besoin de
  persona     text,                                  -- je, tu, il/elle… (solo verbos)
  base        text,                                  -- savoir
  traduccion  text,
  detalle     jsonb       not null default '{}'::jsonb, -- tiempo verbal, género, palabra original…
  ejemplo     text,                                  -- la frase de la serie
  episodio    text,
  segundo     real,
  srs         jsonb,                                 -- estado de la repetición espaciada (FSRS)
  vence       timestamptz not null default now(),    -- cuándo toca repasarla
  creado      timestamptz not null default now(),
  unique (usuario, tipo, clave)
);

create index if not exists flashcards_por_vencimiento on public.flashcards (usuario, vence);

alter table public.flashcards enable row level security;

drop policy if exists "ver mis tarjetas" on public.flashcards;
create policy "ver mis tarjetas" on public.flashcards
  for select to authenticated using (usuario = (select auth.uid()));

drop policy if exists "crear mis tarjetas" on public.flashcards;
create policy "crear mis tarjetas" on public.flashcards
  for insert to authenticated with check (usuario = (select auth.uid()));

drop policy if exists "cambiar mis tarjetas" on public.flashcards;
create policy "cambiar mis tarjetas" on public.flashcards
  for update to authenticated using (usuario = (select auth.uid())) with check (usuario = (select auth.uid()));

drop policy if exists "borrar mis tarjetas" on public.flashcards;
create policy "borrar mis tarjetas" on public.flashcards
  for delete to authenticated using (usuario = (select auth.uid()));

revoke all on public.flashcards from anon;
grant select, insert, update, delete on public.flashcards to authenticated;
grant all on public.flashcards to service_role;

-- Comprobación: una fila con flashcards y rls_activado = true
select relname as tabla, relrowsecurity as rls_activado
from pg_class where oid = 'public.flashcards'::regclass;
