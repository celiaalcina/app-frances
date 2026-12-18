-- =====================================================================
-- App francés · Paso 3: canal privado en directo (ordenador → móvil)
-- La extensión envía por el canal «tv:<tu id>» el segundo de reproducción;
-- el móvil lo escucha. Solo la propia usuaria puede enviar y recibir en su canal.
-- Pegar entero en Supabase → SQL Editor → New query → Run.
-- =====================================================================

drop policy if exists "recibir en mi canal tv" on realtime.messages;
create policy "recibir en mi canal tv" on realtime.messages
  for select to authenticated
  using (
    (select realtime.topic()) = 'tv:' || (select auth.uid())::text
    and realtime.messages.extension in ('broadcast')
  );

drop policy if exists "enviar a mi canal tv" on realtime.messages;
create policy "enviar a mi canal tv" on realtime.messages
  for insert to authenticated
  with check (
    (select realtime.topic()) = 'tv:' || (select auth.uid())::text
    and realtime.messages.extension in ('broadcast')
  );

-- Comprobación: deben salir las dos reglas
select policyname, cmd from pg_policies
where schemaname = 'realtime' and tablename = 'messages' and policyname like '%canal tv%'
order by policyname;
