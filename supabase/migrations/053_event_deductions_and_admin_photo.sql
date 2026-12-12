-- An event's deductions, and the super admin's profile photo.
--
-- activities.deduction_types: an event's deductions, named when it's created ([{id, name, perJudge}]); null when it
-- has none. The organizer gives them at the desk, typing the points, into deductions (until now a pageant's alone).
-- deductions.per_judge: its points come off each judge's score, rather than once off the judges' scores added up.
--
-- super_admin: one row, the super admin's profile photo (they have no account row in admins).
--
-- Run in the Supabase SQL editor after 052, or let the release pipeline run it. Safe to run again. Until it's run,
-- creating an event with deductions, and the super admin's photo, say they need this update. On a brand-new database
-- this does nothing, and schema.sql creates it.

do $migration$
begin
  if to_regclass('public.activities') is null then
    return;
  end if;
  alter table public.activities add column if not exists deduction_types jsonb;
  alter table public.deductions add column if not exists per_judge boolean not null default false;
  create table if not exists public.super_admin (
    id         boolean primary key default true check (id),
    photo_path text,
    updated_at timestamptz not null default now()
  );
  alter table public.super_admin enable row level security;
end;
$migration$;
