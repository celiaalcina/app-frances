-- =====================================================================
-- App francés · Paso 2: avisar a GitHub cuando llega un episodio nuevo
-- Requisito: haber guardado antes el token de GitHub en el Vault con el nombre
-- 'github_token' (ese paso se hace aparte y el token nunca se escribe en este archivo).
-- Pegar entero en Supabase → SQL Editor → New query → Run.
-- =====================================================================

-- Extensión para hacer peticiones HTTP desde la base de datos
create extension if not exists pg_net with schema extensions;

-- Envía a GitHub la orden «analizar» con la usuaria y el episodio.
-- security definer: se ejecuta con permisos del propietario para poder leer el token del Vault,
-- que las usuarias de la app no pueden ver.
create or replace function public.pedir_analisis()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  token text;
begin
  select decrypted_secret into token from vault.decrypted_secrets where name = 'github_token' limit 1;
  if token is null then
    raise warning 'pedir_analisis: no hay github_token en el Vault';
    return new;
  end if;
  perform net.http_post(
    url := 'https://api.github.com/repos/celiaalcina/app-frances/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || token,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'app-frances-supabase',
      'Content-Type', 'application/json'
    ),
    body := jsonb_build_object(
      'event_type', 'analizar',
      'client_payload', jsonb_build_object('usuario', new.usuario, 'episodio', new.id)
    ),
    timeout_milliseconds := 10000
  );
  return new;
end;
$$;

-- Nadie puede llamar a la función directamente desde la API: solo el disparador.
revoke all on function public.pedir_analisis() from public, anon, authenticated;

-- Se dispara al crear un episodio, o al volver a subir sus subtítulos, si queda pendiente.
-- (Cuando GitHub cambia el estado a «analizando» o «listo» no se vuelve a disparar.)
drop trigger if exists episodio_pendiente on public.episodios;
create trigger episodio_pendiente
  after insert or update of subtitulos on public.episodios
  for each row
  when (new.estado = 'pendiente')
  execute function public.pedir_analisis();

-- Comprobación: debe salir una fila con el disparador y token_guardado = true
select tgname as disparador,
       exists (select 1 from vault.decrypted_secrets where name = 'github_token') as token_guardado
from pg_trigger where tgname = 'episodio_pendiente';
