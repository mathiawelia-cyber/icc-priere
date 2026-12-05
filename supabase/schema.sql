-- =====================================================================
--  Chaîne de prière ICC Beauvais — structure complète de la base Supabase
--  (projet « icc-priere », ref ryxvdqlneuzxryzxvgfj, région Paris)
--
--  Ce fichier sert de référence et permet de recréer la base de zéro dans
--  un nouveau projet Supabase (SQL Editor → coller → Run).
--  Il ne contient AUCUN secret : remplacer les <...> avant de l'exécuter.
-- =====================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;
create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

-- Une réservation = un soir (night, lundi→vendredi) + un créneau (slot 0..5)
-- slot 0 = 22h00, 1 = 22h30, 2 = 23h00, 3 = 23h30, 4 = 00h00, 5 = 00h30
create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  night date not null,
  slot smallint not null check (slot between 0 and 5),
  name text not null check (char_length(btrim(name)) between 1 and 40),
  starts_at timestamptz not null,
  cancel_token uuid not null default gen_random_uuid(), -- gardé dans le téléphone, permet de libérer son créneau
  created_at timestamptz not null default now(),
  unique (night, slot)                                   -- un seul nom par créneau
);

-- Abonnement aux notifications push de la personne + rappels déjà envoyés
create table public.push_subs (
  booking_id uuid primary key references public.bookings(id) on delete cascade,
  subscription jsonb not null,
  sent_60 boolean not null default false,
  sent_30 boolean not null default false,
  sent_5 boolean not null default false
);

-- Réglages privés : clés VAPID (push) et code responsable (chiffré)
create table public.app_config (
  key text primary key,
  value text not null
);

-- Journal des codes responsables faux (anti-devinette : 10 max / 15 min)
create table public.admin_attempts (
  at timestamptz not null default now(),
  ok boolean not null
);

-- RLS activé SANS politique : personne ne lit/écrit les tables directement.
-- Tout passe par les fonctions ci-dessous (security definer).
alter table public.bookings enable row level security;
alter table public.push_subs enable row level security;
alter table public.app_config enable row level security;
alter table public.admin_attempts enable row level security;

-- ---------------------------------------------------------------------
-- Fonctions publiques (appelées par le site via /rest/v1/rpc/...)
-- ---------------------------------------------------------------------

-- Créneaux pris entre deux dates (affichage de la grille)
create or replace function public.get_slots(p_from date, p_to date)
returns table (night date, slot smallint, name text)
language sql stable security definer set search_path = public as $$
  select b.night, b.slot, b.name from public.bookings b
  where b.night between p_from and p_to
  order by b.night, b.slot;
$$;

-- Réserver un créneau (rappels obligatoires : p_sub requis)
create or replace function public.book_slot(p_night date, p_slot int, p_name text, p_sub jsonb default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_start timestamptz;
  v_id uuid;
  v_token uuid;
begin
  if p_sub is null or coalesce(p_sub->>'endpoint', '') = '' then
    raise exception 'RAPPELS_OBLIGATOIRES';
  end if;
  if extract(isodow from p_night) not between 1 and 5 then
    raise exception 'Seuls les soirs du lundi au vendredi sont disponibles';
  end if;
  if p_slot not between 0 and 5 then
    raise exception 'Créneau invalide';
  end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 40 then
    raise exception 'Nom invalide';
  end if;
  v_start := ((p_night + time '22:00') + make_interval(mins => p_slot * 30)) at time zone 'Europe/Paris';
  if v_start <= now() then
    raise exception 'Ce créneau est déjà passé';
  end if;
  if p_night > (now() at time zone 'Europe/Paris')::date + 21 then
    raise exception 'Trop loin dans le futur';
  end if;

  begin
    insert into public.bookings (night, slot, name, starts_at)
    values (p_night, p_slot, btrim(p_name), v_start)
    returning id, cancel_token into v_id, v_token;
  exception when unique_violation then
    raise exception 'DEJA_PRIS';
  end;

  insert into public.push_subs (booking_id, subscription, sent_60, sent_30, sent_5)
  values (v_id, p_sub,
          v_start - now() < interval '50 minutes',
          v_start - now() < interval '25 minutes',
          v_start - now() < interval '3 minutes');
  return v_token;
end;
$$;

-- Libérer son créneau (avec le jeton gardé dans le téléphone)
create or replace function public.cancel_booking(p_token uuid)
returns boolean
language sql security definer set search_path = public as $$
  with d as (delete from public.bookings where cancel_token = p_token returning 1)
  select exists(select 1 from d);
$$;

-- « Mes créneaux » : réservations correspondant aux jetons du téléphone
create or replace function public.get_my_bookings(p_tokens uuid[])
returns table (night date, slot smallint, name text, starts_at timestamptz, cancel_token uuid, has_push boolean)
language sql stable security definer set search_path = public as $$
  select b.night, b.slot, b.name, b.starts_at, b.cancel_token, (p.booking_id is not null)
  from public.bookings b left join public.push_subs p on p.booking_id = b.id
  where b.cancel_token = any(p_tokens)
  order by b.starts_at;
$$;

-- (Ré)activer les rappels d'une réservation existante
create or replace function public.set_subscription(p_token uuid, p_sub jsonb)
returns boolean
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_start timestamptz;
begin
  select id, starts_at into v_id, v_start from public.bookings where cancel_token = p_token;
  if v_id is null then return false; end if;
  insert into public.push_subs (booking_id, subscription, sent_60, sent_30, sent_5)
  values (v_id, p_sub,
          v_start - now() < interval '50 minutes',
          v_start - now() < interval '25 minutes',
          v_start - now() < interval '3 minutes')
  on conflict (booking_id) do update set subscription = excluded.subscription;
  return true;
end;
$$;

-- ---------------------------------------------------------------------
-- Espace responsable (protégé par code)
-- ---------------------------------------------------------------------

-- Renvoie null si le code est bon, sinon un message (ne lève pas d'erreur,
-- pour que les tentatives ratées restent enregistrées)
create or replace function public._admin_check(p_code text)
returns text
language plpgsql security definer set search_path = public, extensions as $$
declare v_hash text; v_fails int;
begin
  select count(*) into v_fails from public.admin_attempts where not ok and at > now() - interval '15 minutes';
  if v_fails >= 10 then
    return 'Trop de tentatives, réessaie dans 15 minutes';
  end if;
  select value into v_hash from public.app_config where key = 'admin_code_hash';
  if v_hash is null or p_code is null or extensions.crypt(upper(btrim(p_code)), v_hash) <> v_hash then
    insert into public.admin_attempts(ok) values (false);
    perform pg_sleep(1);
    return 'CODE_INVALIDE';
  end if;
  return null;
end;
$$;

create or replace function public.admin_bookings(p_code text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_err text;
begin
  v_err := public._admin_check(p_code);
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  return jsonb_build_object('rows', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', b.id, 'night', b.night, 'slot', b.slot, 'name', b.name,
      'starts_at', b.starts_at, 'created_at', b.created_at, 'has_push', p.booking_id is not null
    ) order by b.starts_at)
    from public.bookings b left join public.push_subs p on p.booking_id = b.id
  ), '[]'::jsonb));
end;
$$;

create or replace function public.admin_delete(p_code text, p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_err text;
begin
  v_err := public._admin_check(p_code);
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  delete from public.bookings where id = p_id;
  return jsonb_build_object('ok', found);
end;
$$;

-- ---------------------------------------------------------------------
-- Droits : le site (rôle anon) ne peut appeler QUE ces fonctions
-- ---------------------------------------------------------------------
revoke all on function public._admin_check(text) from public, anon, authenticated;
revoke all on function public.get_slots(date, date) from public;
revoke all on function public.book_slot(date, int, text, jsonb) from public;
revoke all on function public.cancel_booking(uuid) from public;
revoke all on function public.get_my_bookings(uuid[]) from public;
revoke all on function public.set_subscription(uuid, jsonb) from public;
revoke all on function public.admin_bookings(text) from public;
revoke all on function public.admin_delete(text, uuid) from public;
grant execute on function public.get_slots(date, date) to anon, authenticated;
grant execute on function public.book_slot(date, int, text, jsonb) to anon, authenticated;
grant execute on function public.cancel_booking(uuid) to anon, authenticated;
grant execute on function public.get_my_bookings(uuid[]) to anon, authenticated;
grant execute on function public.set_subscription(uuid, jsonb) to anon, authenticated;
grant execute on function public.admin_bookings(text) to anon, authenticated;
grant execute on function public.admin_delete(text, uuid) to anon, authenticated;

-- ---------------------------------------------------------------------
-- Réglages (à remplir — NE JAMAIS committer les vraies valeurs)
-- ---------------------------------------------------------------------
-- Clés VAPID : générer avec  npx web-push generate-vapid-keys
-- insert into public.app_config(key, value) values
--   ('vapid_public',  '<CLE_PUBLIQUE_VAPID>'),   -- aussi à mettre dans public/app.js (VAPID_PUBLIC)
--   ('vapid_private', '<CLE_PRIVEE_VAPID>'),
--   ('vapid_subject', 'https://mathiawelia-cyber.github.io/icc-priere/');
--
-- Code responsable (saisi en MAJUSCULES) :
-- insert into public.app_config(key, value)
-- values ('admin_code_hash', extensions.crypt('<CODE-EN-MAJUSCULES>', extensions.gen_salt('bf', 10)))
-- on conflict (key) do update set value = excluded.value;

-- ---------------------------------------------------------------------
-- Tâches planifiées (pg_cron)
-- ---------------------------------------------------------------------
-- Envoi des rappels : chaque minute, appelle l'Edge Function send-reminders
-- select cron.schedule('send-prayer-reminders', '* * * * *', $$
--   select net.http_post(
--     url := 'https://<PROJECT_REF>.supabase.co/functions/v1/send-reminders',
--     headers := '{"Content-Type":"application/json","Authorization":"Bearer <ANON_KEY>"}'::jsonb,
--     body := '{}'::jsonb
--   );
-- $$);
--
-- Ménage nocturne (historique technique)
-- select cron.schedule('cleanup-cron-history', '15 3 * * *', $$
--   delete from cron.job_run_details where end_time < now() - interval '7 days';
--   delete from public.admin_attempts where at < now() - interval '1 day';
-- $$);
