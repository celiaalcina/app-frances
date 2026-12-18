-- =====================================================================
-- App francés · Paso 1: tabla de episodios
-- Pegar entero en Supabase → SQL Editor → New query → Run.
-- Se puede ejecutar más de una vez sin romper nada.
-- =====================================================================

-- Cada episodio capturado por la extensión: subtítulos y, cuando termine, su análisis.
create table if not exists public.episodios (
  usuario     uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id          text        not null,                       -- identificador de Netflix (de la URL /watch/…)
  titulo      text,
  idioma      text,                                       -- idioma de los subtítulos (fr)
  subtitulos  jsonb       not null,                       -- [{start, end, text}, …]
  estado      text        not null default 'pendiente'
              check (estado in ('pendiente', 'analizando', 'listo', 'error')),
  error       text,
  analisis    jsonb,                                      -- resultado del análisis (frases, palabras, expresiones)
  creado      timestamptz not null default now(),
  analizado   timestamptz,
  primary key (usuario, id)
);

-- Seguridad por filas: cada usuaria solo ve y toca sus propios episodios.
alter table public.episodios enable row level security;

drop policy if exists "ver mis episodios" on public.episodios;
create policy "ver mis episodios" on public.episodios
  for select to authenticated using (usuario = (select auth.uid()));

drop policy if exists "crear mis episodios" on public.episodios;
create policy "crear mis episodios" on public.episodios
  for insert to authenticated with check (usuario = (select auth.uid()));

drop policy if exists "cambiar mis episodios" on public.episodios;
create policy "cambiar mis episodios" on public.episodios
  for update to authenticated using (usuario = (select auth.uid())) with check (usuario = (select auth.uid()));

drop policy if exists "borrar mis episodios" on public.episodios;
create policy "borrar mis episodios" on public.episodios
  for delete to authenticated using (usuario = (select auth.uid()));

-- Permisos de la API: solo para usuarios con sesión iniciada (nunca para visitantes anónimos)
-- y para el análisis de GitHub, que usa la clave secreta (service_role).
revoke all on public.episodios from anon;
grant select, insert, update, delete on public.episodios to authenticated;
grant all on public.episodios to service_role;

-- Comprobación: debe devolver una fila con rls_activado = true
select relname as tabla, relrowsecurity as rls_activado
from pg_class where oid = 'public.episodios'::regclass;
