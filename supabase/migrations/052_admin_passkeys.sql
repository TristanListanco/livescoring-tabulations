-- Passkeys for the admin panel: an organizer, or the super admin, can add a passkey on their Profile (after their
-- password) and sign in with it instead of a password. The password still works.
--
-- admin_passkeys: one row a passkey. admin_id null: the super admin's, which has no account row; its password_version
-- is ADMIN_PASSWORD's fingerprint when it was added, so changing ADMIN_PASSWORD ends it. An organizer's go when their
-- password is changed or reset. credential_id and public_key are base64url; counter is the authenticator's sign count.
--
-- Run in the Supabase SQL editor after 051, or let the release pipeline run it. Safe to run again. Until it's run, the
-- sign-in page offers no passkey and Profile says it needs this update. On a brand-new database this does nothing, and
-- schema.sql creates it.

do $migration$
begin
  if to_regclass('public.admins') is null then
    return;
  end if;
  create table if not exists public.admin_passkeys (
    id               uuid primary key default gen_random_uuid(),
    admin_id         uuid references public.admins (id) on delete cascade,
    credential_id    text not null unique check (char_length(credential_id) <= 1400),
    public_key       text not null check (char_length(public_key) <= 4000),
    counter          bigint not null default 0,
    transports       text[] not null default '{}',
    password_version text,
    name             text not null default '' check (char_length(name) <= 80),
    created_at       timestamptz not null default now(),
    last_used_at     timestamptz
  );
  create index if not exists admin_passkeys_admin_idx on public.admin_passkeys (admin_id);
  alter table public.admin_passkeys enable row level security;
end;
$migration$;
