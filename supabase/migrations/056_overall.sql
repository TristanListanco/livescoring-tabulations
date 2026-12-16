-- Overalls: several events (its quests), each with its own entries and judges and a weight, and the teams their
-- entries represent. Teams are ranked on each quest's result for their entry times its weight (src/lib/overall.ts).
--
-- overalls (name, owner_id as an activity's), overall_teams; activities.overall_id and overall_weight (0 to 100);
-- entries.team_id, at most one entry per team in each quest. Only the server reads them (RLS on, no policies).
--
-- Run in the Supabase SQL editor after 055, or let the release pipeline run it. Safe to run again. Additive: until it's
-- run, making an overall says it needs this update. On a brand-new database this does nothing, and schema.sql creates
-- it.

do $migration$
begin
  if to_regclass('public.activities') is null then
    return;
  end if;
  create table if not exists public.overalls (
    id         uuid primary key default gen_random_uuid(),
    name       text not null check (length(btrim(name)) > 0),
    -- The organizer who owns it, as an activity's owner_id: null means only the super admin manages it.
    owner_id   uuid references public.admins (id) on delete set null,
    created_at timestamptz not null default now()
  );
  create index if not exists overalls_owner_idx on public.overalls (owner_id);
  create table if not exists public.overall_teams (
    id         uuid primary key default gen_random_uuid(),
    overall_id uuid not null references public.overalls (id) on delete cascade,
    name       text not null check (length(btrim(name)) > 0),
    position   integer not null default 0
  );
  create index if not exists overall_teams_overall_idx on public.overall_teams (overall_id);
  -- A quest: an event in an overall, and its weight there.
  alter table public.activities add column if not exists overall_id uuid references public.overalls (id) on delete set null;
  alter table public.activities add column if not exists overall_weight numeric(5, 2);
  alter table public.activities drop constraint if exists activities_overall_weight_check;
  alter table public.activities add constraint activities_overall_weight_check check (overall_weight is null or (overall_weight > 0 and overall_weight <= 100));
  create index if not exists activities_overall_idx on public.activities (overall_id) where overall_id is not null;
  -- The team an entry represents; a team has at most one entry in each quest.
  alter table public.entries add column if not exists team_id uuid references public.overall_teams (id) on delete set null;
  create unique index if not exists entries_one_per_team_idx on public.entries (activity_id, team_id) where team_id is not null;
  alter table public.overalls enable row level security;
  alter table public.overall_teams enable row level security;
end;
$migration$;
