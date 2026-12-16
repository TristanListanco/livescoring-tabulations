-- Tabulous schema. Paste into the Supabase SQL editor and run once.
-- All writes go through the Next.js server with the secret key; the browser
-- only reads public tables (for realtime) with the publishable key.

create extension if not exists pgcrypto;

-- Organizer accounts -----------------------------------------------------------
-- Managed by the super admin (ADMIN_PASSWORD). No row level security policies, so only the
-- server's secret key can read them: emails and password hashes never reach a browser.

create table if not exists public.admins (
  id             uuid primary key default gen_random_uuid(),
  email          text not null unique check (email = lower(btrim(email)) and position('@' in email) > 1),
  name           text not null check (length(btrim(name)) > 0),
  photo_path     text,
  password_hash  text not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
-- Signature lines from before they were per activity (see activities.signatories): no longer read.
alter table public.admins add column if not exists signatories jsonb not null default '[]'::jsonb;

-- Admin sessions: one row per sign-in, its id carried in the session cookie. Signing out deletes it, ending the session
-- wherever the cookie is. admin_id null: the super admin, who has no account row. Server only.
create table if not exists public.admin_sessions (
  id          uuid primary key default gen_random_uuid(),
  admin_id    uuid references public.admins (id) on delete cascade,
  label       text not null default '' check (char_length(label) <= 80),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index if not exists admin_sessions_admin_idx on public.admin_sessions (admin_id);

-- Passkeys an organizer, or the super admin (admin_id null), signs in with (migration 052). The super admin's carry
-- ADMIN_PASSWORD's fingerprint (password_version), so changing it ends them; an organizer's go with a new password.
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

-- The super admin's profile photo (migration 053): one row, since they have no account row in admins.
create table if not exists public.super_admin (
  id         boolean primary key default true check (id),
  photo_path text,
  updated_at timestamptz not null default now()
);

-- Activities ---------------------------------------------------------------

create table if not exists public.activities (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(btrim(name)) > 0),
  public_id   text not null unique,
  min_score   numeric(7, 2) not null,
  max_score   numeric(7, 2) not null,
  decimals    smallint not null default 0 check (decimals in (0, 1, 2, 3)),
  show_rank   boolean not null default true,
  created_at  timestamptz not null default now(),
  check (min_score >= 0),
  check (max_score > min_score)
);


-- Judges -------------------------------------------------------------------

create table if not exists public.judges (
  id           uuid primary key default gen_random_uuid(),
  activity_id  uuid not null references public.activities (id) on delete cascade,
  name         text not null check (length(btrim(name)) > 0),
  photo_path   text,
  position     integer not null default 0,
  created_at   timestamptz not null default now()
);
-- First and last name; name stays the full name. The LED wall shows the first name, the PDF the full name.
alter table public.judges add column if not exists first_name text;
alter table public.judges add column if not exists last_name text;
-- The chair of the board of judges can move to the previous or next entry from their own screen.
alter table public.judges add column if not exists is_chair boolean not null default false;
-- Pageants: which segments the judge judges. all (the default), or only the preliminary or pageant proper.
alter table public.judges add column if not exists panel text not null default 'all';
-- Events judged in parts whose parts have their own judges: the parts (rounds) a judge scores; null, every part
-- (migration 055).
alter table public.judges add column if not exists part_ids uuid[];
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'judges_panel_check') then
    alter table public.judges add constraint judges_panel_check check (panel in ('all', 'preliminary', 'proper'));
  end if;
end;
$$;
-- One chair per board: an activity has one, and a pageant with separate boards one for each segment.
drop index if exists public.judges_one_chair_idx;
create unique index if not exists judges_one_chair_per_board_idx on public.judges (activity_id, panel) where is_chair;
create index if not exists judges_activity_idx on public.judges (activity_id, position);

-- Bumped whenever a judge's devices change, so open screens refresh over realtime.
alter table public.judges add column if not exists devices_updated_at timestamptz;

-- Access codes live apart from judges so the public role can never read them.
create table if not exists public.judge_access (
  judge_id  uuid primary key references public.judges (id) on delete cascade,
  code      text not null unique
);
-- A code kept sealed (migration 044): a keyed hash to find it by and the code encrypted, both with keys from DATA_KEY
-- that the database never sees (see src/lib/code-vault.ts). `code` holds one kept in the clear: from before DATA_KEY
-- was set, until it's next read and sealed.
alter table public.judge_access add column if not exists code_lookup text;
alter table public.judge_access add column if not exists code_sealed text;
alter table public.judge_access alter column code drop not null;
create unique index if not exists judge_access_code_lookup_idx on public.judge_access (code_lookup);
do $sealed$
begin
  if not exists (select 1 from pg_constraint where conname = 'judge_access_code_kept') then
    alter table public.judge_access add constraint judge_access_code_kept
      check (code is not null or (code_lookup is not null and code_sealed is not null));
  end if;
end;
$sealed$;

-- Every device that signs in with a judge's code waits for the organizer's approval; one per judge
-- is approved. Server only, like judge_access.
create table if not exists public.judge_devices (
  id            uuid primary key default gen_random_uuid(),
  judge_id      uuid not null references public.judges (id) on delete cascade,
  pairing_code  text not null,
  label         text not null,
  status        text not null default 'pending' check (status in ('pending', 'approved', 'revoked')),
  created_at    timestamptz not null default now(),
  decided_at    timestamptz
);
create index if not exists judge_devices_judge_idx on public.judge_devices (judge_id);
-- A judge has at most one approved device: approving one revokes the rest (migration 029 made it a rule, so two
-- approvals crossing can't leave two).
create unique index if not exists judge_devices_one_approved_idx on public.judge_devices (judge_id) where status = 'approved';

-- Failed sign-ins (admin passwords, judge codes), counted per network address and per account so too many in a short
-- time are refused for a while. Server only, like judge_access.
create table if not exists public.sign_in_failures (
  id          bigint generated always as identity primary key,
  -- What failed: "admin-ip:<address>", "admin:<email or super>" or "judge-ip:<address>".
  key         text not null check (char_length(key) between 1 and 300),
  created_at  timestamptz not null default now()
);
create index if not exists sign_in_failures_key_idx on public.sign_in_failures (key, created_at);
-- Clearing out old rows reads by when alone (migration 049).
create index if not exists sign_in_failures_created_idx on public.sign_in_failures (created_at);

-- Entries ------------------------------------------------------------------

create table if not exists public.entries (
  id           uuid primary key default gen_random_uuid(),
  activity_id  uuid not null references public.activities (id) on delete cascade,
  name         text not null check (length(btrim(name)) > 0),
  position     integer not null default 0,
  created_at   timestamptz not null default now()
);
create index if not exists entries_activity_idx on public.entries (activity_id, position);
-- The entry's details, by the activity's entry_fields id (migration 033).
alter table public.entries add column if not exists details jsonb not null default '{}'::jsonb;
-- An optional photo per entry, shown on the LED wall.
alter table public.entries add column if not exists photo_path text;
-- An entry the organizer marked withdrawn, and why (migration 043): it isn't ranked or waited for, and gets no new scores
-- (check_score); the scores it had stay on record.
alter table public.entries add column if not exists withdrawn_at timestamptz;
alter table public.entries add column if not exists withdrawn_reason text;
do $withdrawn$
begin
  if not exists (select 1 from pg_constraint where conname = 'entries_withdrawn_reason') then
    alter table public.entries add constraint entries_withdrawn_reason check (
      (withdrawn_at is null and withdrawn_reason is null)
      or (withdrawn_at is not null and char_length(btrim(withdrawn_reason)) between 1 and 120)
    );
  end if;
end;
$withdrawn$;

-- Settings added after the first release (also in supabase/migrations/).
alter table public.activities add column if not exists show_rank boolean not null default true;
-- The entry currently on the LED wall output; null shows only the green screen.
alter table public.activities add column if not exists led_entry_id uuid references public.entries (id) on delete set null;
-- The organizer who owns the activity; null means only the super admin manages it.
alter table public.activities add column if not exists owner_id uuid references public.admins (id) on delete set null;
create index if not exists activities_owner_idx on public.activities (owner_id);
-- The super admin's list of organizers' activities, read newest first a page at a time.
create index if not exists activities_listed_idx on public.activities (created_at desc) where owner_id is not null;
-- LED wall: full-screen scoresheet instead of the green overlay; hold scores until every judge has scored.
alter table public.activities add column if not exists led_fullscreen boolean not null default false;
alter table public.activities add column if not exists led_hold_scores boolean not null default false;
-- LED wall animation: no longer read (the wall always fades); kept so older deployments still work.
alter table public.activities add column if not exists led_transition text not null default 'fade';
-- LED wall: keep judges anonymous (a "?" in place of each judge's name and photo).
alter table public.activities add column if not exists led_anonymous boolean not null default false;
-- LED wall: its look. A font, a colour theme and how rounded its panels are (see src/lib/led-style.ts).
alter table public.activities add column if not exists led_font text not null default 'default';
alter table public.activities add column if not exists led_theme text not null default 'navy';
alter table public.activities add column if not exists led_shape text not null default 'square';
-- Recreated each run, so a database set up before a theme was added takes the new list.
alter table public.activities drop constraint if exists activities_led_look_check;
alter table public.activities add constraint activities_led_look_check check (
  led_font in ('default', 'elegant', 'modern', 'condensed', 'classic')
  and led_theme in ('navy', 'gold', 'crimson', 'emerald', 'royal', 'teal', 'rose', 'sunset', 'berry', 'graphite', 'pearl', 'champagne', 'sky')
  and led_shape in ('square', 'soft', 'round')
);
-- LED wall: its finish, metal and glass or flat (see .led-glass in src/app/globals.css).
alter table public.activities add column if not exists led_finish text not null default 'glass';
alter table public.activities drop constraint if exists activities_led_finish_check;
alter table public.activities add constraint activities_led_finish_check check (led_finish in ('glass', 'flat'));
-- The LED wall's average to its own decimal places while scores come in live (null: as the results), the special awards
-- (a name and the criteria they rank by), and the award the wall shows (migration 050).
alter table public.activities add column if not exists led_average_decimals smallint;
alter table public.activities drop constraint if exists activities_led_average_decimals_check;
alter table public.activities add constraint activities_led_average_decimals_check check (led_average_decimals is null or led_average_decimals between 0 and 3);
alter table public.activities add column if not exists special_awards jsonb not null default '[]'::jsonb;
alter table public.activities add column if not exists led_award_id text;
-- A pageant's standings the wall shows in place of the candidate on air: 'preliminary', or a cut sub-activity's id.
alter table public.activities add column if not exists led_standings text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'activities_led_transition_check') then
    alter table public.activities
      add constraint activities_led_transition_check check (led_transition in ('fade', 'wipe'));
  end if;
end;
$$;
-- Scoring: simple (min to max) or criteria (max points adding up to 100; the score is the total).
alter table public.activities add column if not exists scoring_mode text not null default 'simple';
alter table public.activities add column if not exists criteria jsonb not null default '[]'::jsonb;
alter table public.activities add column if not exists criteria_display text not null default 'percent';
-- Decimal places for averages and criteria totals in results (0 to 4); judges enter 0 to 3.
alter table public.activities add column if not exists result_decimals smallint not null default 2;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'activities_result_decimals_check') then
    alter table public.activities
      add constraint activities_result_decimals_check check (result_decimals between 0 and 4);
  end if;
end;
$$;
-- Pageant mode: event (the default) or pageant; the preliminary segment's share of a pageant's overall score
-- (pageant proper gets the rest); and when scoring closes for the candidate on screen while a timer runs.
alter table public.activities add column if not exists kind text not null default 'event';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'activities_kind_check') then
    alter table public.activities add constraint activities_kind_check check (kind in ('event', 'pageant'));
  end if;
end;
$$;
alter table public.activities add column if not exists preliminary_weight numeric(5, 2) not null default 0;
alter table public.activities add column if not exists scoring_closes_at timestamptz;
-- Judging session: draft (not started), live, deliberation (an event without live scoring, once every entry is
-- scored) or ended; and the entry judges are scoring now.
alter table public.activities add column if not exists session_state text not null default 'draft';
alter table public.activities add column if not exists session_started_at timestamptz;
alter table public.activities add column if not exists current_entry_id uuid references public.entries (id) on delete set null;
-- Dropped and added again, so a database set up before deliberation (and three decimal places) takes the new lists.
alter table public.activities drop constraint if exists activities_session_state_check;
alter table public.activities
  add constraint activities_session_state_check check (session_state in ('draft', 'live', 'deliberation', 'ended'));
alter table public.activities drop constraint if exists activities_decimals_check;
alter table public.activities add constraint activities_decimals_check check (decimals in (0, 1, 2, 3));
-- Live scoring (the default): the audience sees scores as they come in, and a submitted score is final. Without it the
-- audience sees no scores until the judges have signed, a judge can ask to correct a score, and the judges deliberate
-- once every entry is scored. signed_off_at: when the session ended with every judge's signature.
alter table public.activities add column if not exists live_scoring boolean not null default true;
alter table public.activities add column if not exists signed_off_at timestamptz;
-- Only an event without live scoring deliberates, and its session ends from deliberation only once every judge has signed.
create or replace function public.check_deliberation() returns trigger
language plpgsql
as $$
begin
  if new.session_state = 'deliberation' and old.session_state is distinct from 'deliberation'
     and (new.live_scoring or new.kind <> 'event') then
    raise exception 'Only an event without live scoring has a deliberation.';
  end if;
  -- It starts (or starts again) only once every judge has scored every entry still in (not withdrawn): no one can
  -- score during it.
  if new.session_state = 'deliberation' and old.session_state is distinct from 'deliberation' and exists (
    select 1 from public.entries e join public.judges j on j.activity_id = e.activity_id
    where e.activity_id = new.id
      and e.withdrawn_at is null
      and (
        -- An event in parts (migration 050): every part, each a round with no parts of its own.
        exists (
          select 1 from public.rounds r
          where r.activity_id = new.id
            and not exists (select 1 from public.rounds p where p.parent_id = r.id)
            -- Only the parts the judge judges, where the parts have their own judges (migration 055).
            and (j.part_ids is null or r.id = any(j.part_ids))
            and not exists (select 1 from public.scores s where s.entry_id = e.id and s.judge_id = j.id and s.round_id = r.id)
        )
        or (
          not exists (select 1 from public.rounds r where r.activity_id = new.id)
          and not exists (select 1 from public.scores s where s.entry_id = e.id and s.judge_id = j.id and s.round_id is null)
        )
      )
  ) then
    raise exception 'Every judge scores every entry before the deliberation.' using errcode = '55000';
  end if;
  if old.session_state = 'deliberation' and new.session_state = 'ended' and exists (
    select 1 from public.judges j
    where j.activity_id = new.id and not exists (select 1 from public.judge_signatures s where s.judge_id = j.id)
  ) then
    raise exception 'Every judge signs before the session ends.';
  end if;
  if old.session_state = 'deliberation' and new.session_state = 'ended'
     and not exists (select 1 from public.activity_signoffs o where o.activity_id = new.id) then
    raise exception 'The organizer signs before the session ends.';
  end if;
  return new;
end;
$$;
drop trigger if exists check_deliberation on public.activities;
create trigger check_deliberation before update on public.activities for each row execute function public.check_deliberation();
-- A session goes back to not started only once its scores are gone (Reset scores, on a test site, deletes them first).
-- Otherwise reopening its judges, running order and program would let the results be changed after scoring.
create or replace function public.check_session_restart() returns trigger
language plpgsql
as $$
begin
  if new.session_state = 'draft' and old.session_state is distinct from 'draft'
     and exists (select 1 from public.scores s where s.activity_id = new.id) then
    raise exception 'A session with scores can''t go back to not started.';
  end if;
  return new;
end;
$$;
drop trigger if exists check_session_restart on public.activities;
create trigger check_session_restart before update on public.activities for each row execute function public.check_session_restart();
-- An ended session stays ended (migration 050): nothing takes it back to live. A signed-off one can be deliberated
-- again, and Reset scores starts it over once its scores are gone; pageant proper's reset alone leaves an ended pageant
-- live between the segments (proper_started_at cleared).
create or replace function public.check_session_reopen() returns trigger
language plpgsql
as $$
begin
  if old.session_state = 'ended' and new.session_state = 'live'
     and not (old.proper_started_at is not null and new.proper_started_at is null) then
    raise exception 'Judging has ended, so it can''t be reopened.' using errcode = '55000';
  end if;
  return new;
end;
$$;
drop trigger if exists check_session_reopen on public.activities;
create trigger check_session_reopen before update on public.activities for each row execute function public.check_session_reopen();
-- When the session last ended (the live results show it), and when the activity was archived. Only an ended session
-- can be archived, it stays ended (no reopening, no reset), and archiving is for good.
alter table public.activities add column if not exists session_ended_at timestamptz;
alter table public.activities add column if not exists archived_at timestamptz;
-- Names and designations printed as signature lines on the activity's results PDFs (admins.signatories, from before
-- they were per activity, is no longer read).
alter table public.activities add column if not exists signatories jsonb not null default '[]'::jsonb;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'activities_archived_ended_check') then
    alter table public.activities
      add constraint activities_archived_ended_check check (archived_at is null or session_state = 'ended');
  end if;
end;
$$;
create or replace function public.forbid_unarchive() returns trigger
language plpgsql
as $$
begin
  if old.archived_at is not null and new.archived_at is distinct from old.archived_at then
    raise exception 'An archived activity stays archived.';
  end if;
  return new;
end;
$$;
drop trigger if exists forbid_unarchive on public.activities;
create trigger forbid_unarchive before update on public.activities for each row execute function public.forbid_unarchive();

-- Pageant sub-activities -----------------------------------------------------
-- A pageant's sub-activities (rounds), in the preliminary or pageant proper segment, each with its own scoring.

create table if not exists public.rounds (
  id               uuid primary key default gen_random_uuid(),
  activity_id      uuid not null references public.activities (id) on delete cascade,
  segment          text not null check (segment in ('preliminary', 'proper')),
  name             text not null check (length(btrim(name)) > 0),
  position         integer not null default 0,
  -- Share of its segment, in percent; a segment's sub-activities add up to 100.
  weight           numeric(5, 2) not null check (weight > 0 and weight <= 100),
  scoring_mode     text not null default 'simple' check (scoring_mode in ('simple', 'criteria')),
  min_score        numeric(7, 2) not null,
  max_score        numeric(7, 2) not null,
  decimals         smallint not null default 0 check (decimals in (0, 1, 2)),
  criteria         jsonb not null default '[]'::jsonb,
  criteria_display text not null default 'percent',
  -- Seconds judges get to score each candidate once shown; null for no limit.
  timer_seconds    integer check (timer_seconds between 5 and 3600),
  -- After this sub-activity the top N go through. The basis lists what ranks them: 'preliminary' and/or round ids.
  cut_size         integer check (cut_size > 0),
  cut_basis        jsonb not null default '[]'::jsonb,
  -- Who went through, best first, once the organizer confirmed the cut.
  cut_entry_ids    jsonb,
  created_at       timestamptz not null default now(),
  check (min_score >= 0),
  check (max_score > min_score)
);
create index if not exists rounds_activity_idx on public.rounds (activity_id, position);
-- A part of a sub-activity (e.g. the Q&A of a closed-door interview). The sub-activity is then only a container.
alter table public.rounds add column if not exists parent_id uuid references public.rounds (id) on delete cascade;
create index if not exists rounds_parent_idx on public.rounds (parent_id);
-- A sub-activity scored live (its scores show as they come in), or that deliberates: its scores stay from the audience
-- until its judges have reviewed and signed them, and the organizer has too (migration 040). Its parts follow it.
alter table public.rounds add column if not exists live_scoring boolean not null default true;
alter table public.rounds add column if not exists deliberation_started_at timestamptz;
-- A sub-activity that deliberates can have its judges score its candidates in any order, at their own pace, with no
-- timer (migration 041). Its parts follow it.
alter table public.rounds add column if not exists independent_scoring boolean not null default false;
-- A sub-activity scored live by criteria shown as percentages can show its totals out of 10 on the LED wall alone
-- (migration 042). Its parts follow it.
alter table public.rounds add column if not exists led_out_of_ten boolean not null default false;
-- A preliminary sub-activity in parts can be judged candidate by candidate: each candidate scored on every part before
-- the next one is shown, with no timer (migration 045). Set on the sub-activity, never on its parts.
alter table public.rounds add column if not exists candidate_order boolean not null default false;
-- A cut with tied candidates: the chair of the board of judges' picks for each tie ([{ key, picks }], the key being the
-- tied candidates' ids sorted and joined with commas), before the organizer confirms the cut (migration 048).
alter table public.rounds add column if not exists cut_ties jsonb;
-- The sub-activity being judged now.
alter table public.activities add column if not exists current_round_id uuid references public.rounds (id) on delete set null;
-- A pageant's segments as sessions of their own (migration 040): the session runs from the preliminary's start
-- (session_started_at) to pageant proper's end; between them the preliminary ends, then pageant proper starts.
alter table public.activities add column if not exists preliminary_ended_at timestamptz;
alter table public.activities add column if not exists proper_started_at timestamptz;
-- A pageant paused in the break between the two (migration 047), so its organizer can sign out until pageant proper.
alter table public.activities add column if not exists paused_at timestamptz;
-- The violations an organizer can deduct points for during the preliminary; null when a pageant has no deductions.
alter table public.activities add column if not exists violations jsonb;
-- An event's deductions, named when it's created ([{id, name, perJudge}], migration 053); null when it has none.
alter table public.activities add column if not exists deduction_types jsonb;

-- Deductions -----------------------------------------------------------------
-- Points off a candidate's preliminary score for a violation, with its reason; or off an event entry's score, named
-- for its deduction. per_judge (migration 053): off each judge's score, rather than once off them added up. No row
-- level security policies, so only the server reads them: the public results never list them.

create table if not exists public.deductions (
  id          uuid primary key default gen_random_uuid(),
  activity_id uuid not null references public.activities (id) on delete cascade,
  entry_id    uuid not null references public.entries (id) on delete cascade,
  points      numeric(5, 2) not null check (points > 0 and points <= 100),
  reason      text not null check (char_length(reason) between 1 and 80),
  created_at  timestamptz not null default now()
);
create index if not exists deductions_activity_idx on public.deductions (activity_id, created_at);
alter table public.deductions add column if not exists per_judge boolean not null default false;

-- Drafts ---------------------------------------------------------------------
-- Activities still being set up, saved from the create form. No row level security policies, so only the server
-- reads them. owner_id null is the super admin's.

create table if not exists public.activity_drafts (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid references public.admins (id) on delete cascade,
  kind        text not null check (kind in ('event', 'pageant')),
  name        text not null default '',
  data        jsonb not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists activity_drafts_owner_idx on public.activity_drafts (owner_id, updated_at desc);

-- Scores -------------------------------------------------------------------

create table if not exists public.scores (
  id           uuid primary key default gen_random_uuid(),
  activity_id  uuid not null references public.activities (id) on delete cascade,
  entry_id     uuid not null references public.entries (id) on delete cascade,
  judge_id     uuid not null references public.judges (id) on delete cascade,
  value        numeric(8, 3) not null,
  created_at   timestamptz not null default now()
);
-- Points per criterion, keyed by criterion id, for criteria-based activities.
alter table public.scores add column if not exists breakdown jsonb;
create index if not exists scores_activity_idx on public.scores (activity_id);
-- An activity's scores in the order they're read a page at a time (readAll, migration 049).
create index if not exists scores_activity_order_idx on public.scores (activity_id, created_at, id);
-- Each judge's screen reads that judge's scores.
create index if not exists scores_judge_idx on public.scores (judge_id);
-- Deleting an entry deletes its scores (the unique indexes below each cover only some of them).
create index if not exists scores_entry_idx on public.scores (entry_id);
-- A pageant score belongs to a sub-activity. A judge scores an event's entry once, and a candidate once per sub-activity.
alter table public.scores add column if not exists round_id uuid references public.rounds (id) on delete cascade;
alter table public.scores drop constraint if exists scores_entry_id_judge_id_key;
create unique index if not exists scores_one_per_entry_idx on public.scores (entry_id, judge_id) where round_id is null;
create unique index if not exists scores_one_per_round_idx on public.scores (round_id, entry_id, judge_id) where round_id is not null;

-- Validate every new score against its sub-activity (pageants) or its activity (events), whoever inserts it.
create or replace function public.check_score()
returns trigger
language plpgsql
as $$
declare
  a public.activities%rowtype;
  e public.entries%rowtype;
  r public.rounds%rowtype;
  judge_parts uuid[];
  lo numeric;
  hi numeric;
  places smallint;
begin
  select * into a from public.activities where id = new.activity_id;
  if not found then
    raise exception 'Activity not found';
  end if;
  -- A new score only while judging is live: not one that arrives as the session ends or the deliberation starts. A
  -- correction (an update) is settled later, in the deliberation too.
  if tg_op = 'INSERT' and a.session_state is distinct from 'live' then
    raise exception 'Judging is not open' using errcode = '55000';
  end if;
  select * into e from public.entries where id = new.entry_id and activity_id = new.activity_id;
  if not found then
    raise exception 'Entry does not belong to this activity';
  end if;
  -- A withdrawn entry gets no new scores (a correction to one it had still goes through).
  if tg_op = 'INSERT' and e.withdrawn_at is not null then
    raise exception 'This entry has withdrawn' using errcode = '55000';
  end if;
  select j.part_ids into judge_parts from public.judges j where j.id = new.judge_id and j.activity_id = new.activity_id;
  if not found then
    raise exception 'Judge does not belong to this activity';
  end if;
  lo := a.min_score;
  hi := a.max_score;
  places := a.decimals;
  if new.round_id is not null then
    select * into r from public.rounds where id = new.round_id and activity_id = new.activity_id;
    if not found then
      raise exception 'Sub-activity does not belong to this activity';
    end if;
    -- A pageant's segments are sessions of their own: the preliminary scores until it ends, pageant proper once it
    -- has started.
    if tg_op = 'INSERT' and r.segment = 'preliminary' and a.preliminary_ended_at is not null then
      raise exception 'The preliminary has ended' using errcode = '55000';
    end if;
    if tg_op = 'INSERT' and r.segment = 'proper' and a.proper_started_at is null then
      raise exception 'Pageant proper has not started' using errcode = '55000';
    end if;
    -- An event whose parts have their own judges (migration 055): a judge scores only their own parts.
    if tg_op = 'INSERT' and r.parent_id is not null and judge_parts is not null and not (r.id = any(judge_parts)) then
      raise exception 'This judge doesn''t judge %', r.name using errcode = '55000';
    end if;
    lo := r.min_score;
    hi := r.max_score;
    places := r.decimals;
  end if;
  if new.value < lo or new.value > hi then
    raise exception 'Score % is outside % to %', new.value, lo, hi;
  end if;
  if new.value <> round(new.value, places) then
    raise exception 'Score % has more than % decimal places', new.value, places;
  end if;
  return new;
end;
$$;

-- The entry on screen before this one, and when judges were moved on from it: a score a judge confirmed just before the
-- move (inside their few seconds to undo it) still counts when it arrives (see scoreWindowOpen in src/lib/judging.ts).
alter table public.activities add column if not exists previous_entry_id uuid references public.entries (id) on delete set null;
alter table public.activities add column if not exists entry_shown_at timestamptz;
-- The sub-activity on screen, and when its scoring closed, as judges were moved on: a late score counts only in that
-- sub-activity, and only if it was given in time (migration 049).
alter table public.activities add column if not exists previous_round_id uuid references public.rounds (id) on delete set null;
alter table public.activities add column if not exists previous_closes_at timestamptz;
-- Judges see each entry's rank and average while they deliberate, never each other's scores (migration 032).
alter table public.activities add column if not exists judges_see_ranking boolean not null default false;
-- An event's correction reasons from a list (migration 033): a judge picks why, or types it under Other.
alter table public.activities add column if not exists correction_reasons boolean not null default false;
-- Judges score at their own pace, in any order, without waiting for the next entry to be shown (migration 034).
alter table public.activities add column if not exists independent_scoring boolean not null default false;
-- An event's scoring timer, seconds per entry, as a pageant sub-activity's (migration 038). Null: none.
alter table public.activities add column if not exists timer_seconds integer;
do $timer$
begin
  if not exists (select 1 from pg_constraint where conname = 'activities_timer_seconds_range') then
    alter table public.activities add constraint activities_timer_seconds_range check (timer_seconds is null or timer_seconds between 5 and 3600);
  end if;
end;
$timer$;
-- Where it happens, when the organizer gives it ("Bldg 2, Room 204"), to tell breakout rooms apart (migration 035).
alter table public.activities add column if not exists location text;
do $location$
begin
  if not exists (select 1 from pg_constraint where conname = 'activities_location_length') then
    alter table public.activities add constraint activities_location_length check (location is null or char_length(location) between 1 and 120);
  end if;
end;
$location$;
-- Up to three details an event keeps about each entry, [{ id, name }] (migration 033): on the Entries tab, the results
-- and under the entry's name on the LED wall, never on judges' screens. Each entry's values are in entries.details, by
-- field id.
alter table public.activities add column if not exists entry_fields jsonb not null default '[]'::jsonb;
-- Judges' phones and tablets hide the screen when tilted off axis while judging (migration 032): on for new activities,
-- off for those from before it.
do $$
begin
  if not exists (
    select 1 from information_schema.columns where table_schema = 'public' and table_name = 'activities' and column_name = 'privacy_screen'
  ) then
    alter table public.activities add column privacy_screen boolean not null default false;
    alter table public.activities alter column privacy_screen set default true;
  end if;
end;
$$;
create or replace function public.note_entry_shown()
returns trigger
language plpgsql
as $$
begin
  if new.current_entry_id is distinct from old.current_entry_id then
    new.previous_entry_id := old.current_entry_id;
    new.previous_round_id := old.current_round_id;
    new.previous_closes_at := old.scoring_closes_at;
    new.entry_shown_at := now();
  end if;
  return new;
end;
$$;
drop trigger if exists activities_entry_shown on public.activities;
create trigger activities_entry_shown
  before update of current_entry_id on public.activities
  for each row execute function public.note_entry_shown();

-- On update too: a corrected score still has to fit its rules.
drop trigger if exists scores_check on public.scores;
create trigger scores_check
  before insert or update on public.scores
  for each row execute function public.check_score();

-- Submitted scores are final. One changes only through a recorded score correction: the judge's own, with its reason,
-- in an event without live scoring; in a pageant, one every other judge agreed to (or the organizer approved, for a
-- judge alone on their panel). settle_score_correction applies it (see Score corrections). Before its deliberation, an
-- event without live scoring also lets a judge score again any entry they've scored (migration 051).
-- Deleting (developer reset) is still allowed.
create or replace function public.forbid_score_update()
returns trigger
language plpgsql
as $$
declare
  correction text := nullif(current_setting('livescoring.correction', true), '');
begin
  if new.activity_id = old.activity_id and new.judge_id = old.judge_id and new.entry_id = old.entry_id
     and new.round_id is not distinct from old.round_id
     and exists (
       select 1 from public.activities a
       where a.id = new.activity_id and a.kind = 'event' and not a.live_scoring and a.session_state = 'live'
     ) then
    return new;
  end if;
  if correction is not null
     and new.activity_id = old.activity_id and new.judge_id = old.judge_id and new.entry_id = old.entry_id
     and new.round_id is not distinct from old.round_id
     and exists (
       select 1 from public.score_corrections c
       where c.id::text = correction and c.status = 'approved'
         and c.judge_id = new.judge_id and c.entry_id = new.entry_id and c.round_id is not distinct from new.round_id
         and c.new_value = new.value and c.new_breakdown is not distinct from new.breakdown
     ) then
    return new;
  end if;
  raise exception 'Submitted scores cannot be changed';
end;
$$;

drop trigger if exists scores_final on public.scores;
create trigger scores_final
  before update on public.scores
  for each row execute function public.forbid_score_update();

-- Judges' notes -------------------------------------------------------------
-- One note per judge per entry (a candidate's note carries through a pageant), written on the judge's screen and read
-- by that judge and the organizer. Server only, like judge_access.

create table if not exists public.judge_notes (
  judge_id     uuid not null references public.judges (id) on delete cascade,
  entry_id     uuid not null references public.entries (id) on delete cascade,
  activity_id  uuid not null references public.activities (id) on delete cascade,
  body         text not null check (char_length(body) between 1 and 2000),
  updated_at   timestamptz not null default now(),
  primary key (judge_id, entry_id)
);
create index if not exists judge_notes_activity_idx on public.judge_notes (activity_id);
-- Deleting an entry deletes its notes.
create index if not exists judge_notes_entry_idx on public.judge_notes (entry_id);

-- Judges' signatures ---------------------------------------------------------
-- Each judge's signature once they've deliberated (an event without live scoring). drawn: drawn on a touchscreen, kept
-- as SVG path data; checked: they ticked "(Sgd.)" on a screen without touch. Server only.

create table if not exists public.judge_signatures (
  judge_id     uuid primary key references public.judges (id) on delete cascade,
  activity_id  uuid not null references public.activities (id) on delete cascade,
  method       text not null check (method in ('drawn', 'checked')),
  drawing      text check (char_length(drawing) between 1 and 20000),
  signed_at    timestamptz not null default now(),
  check ((method = 'drawn') = (drawing is not null))
);
create index if not exists judge_signatures_activity_idx on public.judge_signatures (activity_id);

-- The judges signed the scores as they were: a score that changes after that voids every signature.
create or replace function public.void_signatures() returns trigger
language plpgsql
as $$
begin
  if new.value is distinct from old.value or new.breakdown is distinct from old.breakdown then
    delete from public.judge_signatures where activity_id = new.activity_id;
  end if;
  return null;
end;
$$;
drop trigger if exists void_signatures on public.scores;
create trigger void_signatures after update on public.scores for each row execute function public.void_signatures();

-- Tie breaks: every tie in the ranking is broken before the judges sign. The chair of the board of judges puts the tied
-- entries in order and says why; the scores stay as given. A break holds while exactly those entries stay tied.
create table if not exists public.tie_breaks (
  activity_id  uuid not null references public.activities (id) on delete cascade,
  -- The tied entries as a set (their ids sorted, joined with commas): one break per tie.
  tie_key      text not null,
  -- The tied entries in the order the chair put them, highest first.
  entry_ids    uuid[] not null,
  reason       text not null check (char_length(reason) between 1 and 300),
  judge_id     uuid references public.judges (id) on delete set null,
  created_at   timestamptz not null default now(),
  primary key (activity_id, tie_key)
);

-- The judges sign the order the results print: breaking a tie after they have voids their signatures.
create or replace function public.void_signatures_on_tie_break() returns trigger
language plpgsql
as $$
begin
  delete from public.judge_signatures
    where activity_id = case when tg_op = 'DELETE' then old.activity_id else new.activity_id end;
  return null;
end;
$$;
drop trigger if exists void_signatures on public.tie_breaks;
create trigger void_signatures after insert or update or delete on public.tie_breaks for each row execute function public.void_signatures_on_tie_break();

-- The organizer signs the results (drawn, or "(Sgd.)") as they end a deliberated session: it ends only with this and
-- every judge's signature (see check_deliberation).
create table if not exists public.activity_signoffs (
  activity_id  uuid primary key references public.activities (id) on delete cascade,
  -- Who signed: the organizer's name as their account has it, or "Super admin".
  signed_by    text not null check (char_length(signed_by) between 1 and 120),
  method       text not null check (method in ('drawn', 'checked')),
  drawing      text check (char_length(drawing) between 1 and 20000),
  signed_at    timestamptz not null default now(),
  check ((method = 'drawn') = (drawing is not null))
);

-- A pageant's sub-activity that deliberates (rounds.live_scoring false, migration 040): each judge on its panel signs
-- its scores once they've reviewed them, then the organizer signs, and its results go out. Its own tables, apart from
-- the events', whose triggers act on the whole activity. A score of it that changes voids both.
create table if not exists public.round_signatures (
  round_id     uuid not null references public.rounds (id) on delete cascade,
  judge_id     uuid not null references public.judges (id) on delete cascade,
  activity_id  uuid not null references public.activities (id) on delete cascade,
  method       text not null check (method in ('drawn', 'checked')),
  drawing      text check (char_length(drawing) between 1 and 20000),
  signed_at    timestamptz not null default now(),
  primary key (round_id, judge_id),
  check ((method = 'drawn') = (drawing is not null))
);
create index if not exists round_signatures_activity_idx on public.round_signatures (activity_id);
create table if not exists public.round_signoffs (
  round_id     uuid primary key references public.rounds (id) on delete cascade,
  activity_id  uuid not null references public.activities (id) on delete cascade,
  signed_by    text not null check (char_length(signed_by) between 1 and 120),
  method       text not null check (method in ('drawn', 'checked')),
  drawing      text check (char_length(drawing) between 1 and 20000),
  signed_at    timestamptz not null default now(),
  check ((method = 'drawn') = (drawing is not null))
);
create index if not exists round_signoffs_activity_idx on public.round_signoffs (activity_id);
create or replace function public.void_round_signatures() returns trigger
language plpgsql
as $$
begin
  if new.round_id is not null and (new.value is distinct from old.value or new.breakdown is distinct from old.breakdown) then
    delete from public.round_signatures where round_id = new.round_id;
    delete from public.round_signoffs where round_id = new.round_id;
  end if;
  return null;
end;
$$;
drop trigger if exists void_round_signatures on public.scores;
create trigger void_round_signatures after update on public.scores for each row execute function public.void_round_signatures();

-- Session changes the database makes whole (migration 029), each in the same write as the change itself:
-- - leaving an ended session (reopening it, deliberating again, resetting it) takes back the judges' signatures, the
--   organizer's and when it was signed off, so it can't end again on the old ones;
-- - archiving signs every judge's device out, and their screens hear of it;
-- - no entry is added while the judges deliberate: no one could score it.
create or replace function public.clear_signatures_on_reopen() returns trigger
language plpgsql
as $$
begin
  if old.session_state = 'ended' and new.session_state is distinct from 'ended' then
    new.signed_off_at := null;
    delete from public.judge_signatures where activity_id = new.id;
    delete from public.activity_signoffs where activity_id = new.id;
  end if;
  return new;
end;
$$;
drop trigger if exists clear_signatures_on_reopen on public.activities;
create trigger clear_signatures_on_reopen
  before update of session_state on public.activities
  for each row execute function public.clear_signatures_on_reopen();
create or replace function public.sign_out_on_archive() returns trigger
language plpgsql
as $$
begin
  if old.archived_at is null and new.archived_at is not null then
    delete from public.judge_devices d using public.judges j where d.judge_id = j.id and j.activity_id = new.id;
    update public.judges set devices_updated_at = now() where activity_id = new.id;
  end if;
  return null;
end;
$$;
drop trigger if exists sign_out_on_archive on public.activities;
create trigger sign_out_on_archive
  after update of archived_at on public.activities
  for each row execute function public.sign_out_on_archive();
create or replace function public.check_entry_added() returns trigger
language plpgsql
as $$
begin
  if exists (select 1 from public.activities a where a.id = new.activity_id and a.session_state = 'deliberation') then
    raise exception 'No entry can be added during the deliberation.' using errcode = '55000';
  end if;
  return new;
end;
$$;
drop trigger if exists check_entry_added on public.entries;
create trigger check_entry_added
  before insert on public.entries
  for each row execute function public.check_entry_added();

-- The panel of judges is locked once the session has started, and after it did and the scores were reset
-- (session_started_at stays set), as the server says first (judgesLocked, migration 039). Deleting the activity itself
-- still takes its judges with it.
create or replace function public.check_judges_locked()
returns trigger
language plpgsql
as $fn$
declare
  a public.activities%rowtype;
begin
  -- The activity being deleted takes its judges with it.
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  select * into a from public.activities where id = coalesce(new.activity_id, old.activity_id);
  if found and (a.session_state <> 'draft' or a.session_started_at is not null)
     -- A pageant's own pageant proper judges can still change while the preliminary runs, until pageant proper starts.
     and not (a.kind = 'pageant' and a.session_state = 'live' and a.proper_started_at is null and coalesce(new.panel, old.panel) = 'proper') then
    raise exception 'The session has started, so the panel of judges is locked.' using errcode = '55000';
  end if;
  return coalesce(new, old);
end;
$fn$;
drop trigger if exists judges_locked on public.judges;
create trigger judges_locked
  before insert or delete on public.judges
  for each row execute function public.check_judges_locked();

-- An activity's running order: these entries first, in this order, then any not listed (added meanwhile) in the order
-- they had, numbered from 0. Only before its session starts, checked and written in one step (migration 030), so a
-- session starting meanwhile waits for it rather than beginning on half a new order. Moving an entry and shuffling the
-- order both write through it.
create or replace function public.set_entry_order(activity uuid, entry_ids uuid[]) returns void
language plpgsql
as $$
begin
  -- Holds the activity until the order is written: a session starting meanwhile waits, then starts on it.
  perform 1 from public.activities a where a.id = activity and a.session_state = 'draft' for share;
  if not found then
    raise exception 'The running order is locked once the session has started.' using errcode = '55000';
  end if;
  update public.entries e set position = o.place
  from (
    select x.id, (row_number() over (order by l.n nulls last, x.position, x.created_at) - 1)::integer as place
    from public.entries x
    left join (select u.id, min(u.n) as n from unnest(entry_ids) with ordinality as u(id, n) group by u.id) l on l.id = x.id
    where x.activity_id = activity
  ) o
  where e.id = o.id and e.position is distinct from o.place;
end;
$$;
-- Only the server sets the order.
revoke execute on function public.set_entry_order(uuid, uuid[]) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.set_entry_order(uuid, uuid[]) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.set_entry_order(uuid, uuid[]) to service_role;
  end if;
end;
$$;

-- Another judge takes over as chair, until the session starts (migration 031): from the chair of the same segments
-- (the board's in an event or a pageant with one board, or one of a pageant's separate boards), in one step, so a
-- board never has two chairs or none. A session starting meanwhile waits for it, then starts with the new chair.
create or replace function public.set_judge_chair(judge uuid) returns void
language plpgsql
as $$
declare
  activity uuid;
  j public.judges%rowtype;
begin
  select * into j from public.judges where id = judge;
  activity := j.activity_id;
  -- Holds the activity until the chair has changed: a session starting meanwhile waits, then starts with it. Pageant
  -- proper's own board can still change while the preliminary runs, until pageant proper starts.
  perform 1 from public.activities a
   where a.id = activity
     and (a.session_state = 'draft' or (j.panel = 'proper' and a.kind = 'pageant' and a.session_state = 'live' and a.proper_started_at is null))
     for share;
  if not found then
    raise exception 'The session has started, so the panel of judges is locked.' using errcode = '55000';
  end if;
  select * into j from public.judges where id = judge for update;
  if j.is_chair then
    return;
  end if;
  -- From the chair of the same segments, so each board still has exactly one.
  update public.judges set is_chair = false where activity_id = activity and panel = j.panel and is_chair;
  if not found then
    raise exception 'Only a judge on the same segments as a chair can take over as chair.';
  end if;
  update public.judges set is_chair = true where id = judge;
end;
$$;
-- Only the server changes the chair.
revoke execute on function public.set_judge_chair(uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.set_judge_chair(uuid) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.set_judge_chair(uuid) to service_role;
  end if;
end;
$$;

-- Score corrections ------------------------------------------------------------
-- A judge who entered a wrong score asks to change it; it changes only if every other judge on their panel agrees
-- (or, for a judge alone on their panel, the organizer approves). Server only.

create table if not exists public.score_corrections (
  id             uuid primary key default gen_random_uuid(),
  activity_id    uuid not null references public.activities (id) on delete cascade,
  judge_id       uuid not null references public.judges (id) on delete cascade,
  entry_id       uuid not null references public.entries (id) on delete cascade,
  round_id       uuid references public.rounds (id) on delete cascade,
  old_value      numeric(8, 3) not null,
  new_value      numeric(8, 3) not null,
  old_breakdown  jsonb,
  new_breakdown  jsonb,
  reason         text not null check (char_length(reason) between 1 and 300),
  status         text not null default 'open' check (status in ('open', 'approved', 'rejected', 'withdrawn')),
  -- Who settled it: the judge themself (an event without live scoring), the judges' votes, or the organizer (a judge
  -- alone on their panel).
  decided_by     text check (decided_by in ('judges', 'organizer', 'judge')),
  created_at     timestamptz not null default now(),
  decided_at     timestamptz
);
create index if not exists score_corrections_activity_idx on public.score_corrections (activity_id, created_at);
-- Three decimal places, on databases set up before them.
alter table public.scores alter column value type numeric(8, 3);
-- A correction that broke a tie in the deliberation keeps which one, { place, entryIds } (migration 036).
alter table public.score_corrections add column if not exists broke_tie jsonb;
alter table public.score_corrections alter column old_value type numeric(8, 3);
alter table public.score_corrections alter column new_value type numeric(8, 3);
-- One open request per score at a time.
create unique index if not exists score_corrections_one_open
  on public.score_corrections (judge_id, entry_id, coalesce(round_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'open';

create table if not exists public.correction_votes (
  correction_id  uuid not null references public.score_corrections (id) on delete cascade,
  judge_id       uuid not null references public.judges (id) on delete cascade,
  activity_id    uuid not null references public.activities (id) on delete cascade,
  agree          boolean not null,
  created_at     timestamptz not null default now(),
  primary key (correction_id, judge_id)
);
create index if not exists correction_votes_activity_idx on public.correction_votes (activity_id);

-- Settles an open correction, once: turned down, or approved and the score changed, in one transaction (a score that
-- won't fit its rules undoes the whole thing). The only way a submitted score changes (see forbid_score_update). False
-- when it was no longer open, e.g. two last votes at once.
create or replace function public.settle_score_correction(correction uuid, outcome text, decider text)
returns boolean
language plpgsql
as $$
declare
  c public.score_corrections%rowtype;
begin
  if outcome not in ('approved', 'rejected') or decider not in ('judges', 'organizer', 'judge') then
    raise exception 'Unknown outcome % by %', outcome, decider;
  end if;
  update public.score_corrections set status = outcome, decided_by = decider, decided_at = now()
    where id = correction and status = 'open'
    returning * into c;
  if not found then
    return false;
  end if;
  if outcome = 'approved' then
    perform set_config('livescoring.correction', correction::text, true);
    update public.scores set value = c.new_value, breakdown = c.new_breakdown
      where judge_id = c.judge_id and entry_id = c.entry_id and round_id is not distinct from c.round_id;
    perform set_config('livescoring.correction', '', true);
  end if;
  return true;
end;
$$;
-- Only the server settles corrections.
revoke execute on function public.settle_score_correction(uuid, text, text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.settle_score_correction(uuid, text, text) from anon, authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.settle_score_correction(uuid, text, text) to service_role;
  end if;
end;
$$;

-- Help requests ----------------------------------------------------------------
-- A judge's call for the organizer, from their screen, until the organizer answers it ("On my way") or the judge cancels
-- it. One open call per judge. Each call and answer counts as a change to its activity (see Realtime below).

create table if not exists public.assistance_requests (
  id            uuid primary key default gen_random_uuid(),
  activity_id   uuid not null references public.activities (id) on delete cascade,
  judge_id      uuid not null references public.judges (id) on delete cascade,
  created_at    timestamptz not null default now(),
  -- The organizer is on the way.
  answered_at   timestamptz,
  -- The judge no longer needs it.
  cancelled_at  timestamptz
);
create unique index if not exists assistance_one_open_idx on public.assistance_requests (judge_id) where answered_at is null and cancelled_at is null;
create index if not exists assistance_open_idx on public.assistance_requests (activity_id) where answered_at is null and cancelled_at is null;
-- A judge's calls, newest first: their screen reads the latest on every render (migration 049).
create index if not exists assistance_judge_idx on public.assistance_requests (judge_id, created_at desc);

-- Overalls ---------------------------------------------------------------------
-- An overall (migration 056): several events, its quests, each with its own entries and judges and a weight, and the
-- teams their entries represent. Teams are ranked on each quest's result for their entry times its weight.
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

-- Row level security ---------------------------------------------------------
-- None of these tables has a policy, so only the secret key (the server) can read or write them. The public key
-- reads only activity_changes (see Realtime below).

alter table public.admins       enable row level security;
alter table public.admin_sessions enable row level security;
alter table public.admin_passkeys enable row level security;
alter table public.super_admin  enable row level security;
alter table public.activities   enable row level security;
alter table public.judges       enable row level security;
alter table public.judge_access enable row level security;
alter table public.judge_devices enable row level security;
alter table public.sign_in_failures enable row level security;
alter table public.judge_notes enable row level security;
alter table public.score_corrections enable row level security;
alter table public.correction_votes enable row level security;
alter table public.judge_signatures enable row level security;
alter table public.tie_breaks   enable row level security;
alter table public.activity_signoffs enable row level security;
alter table public.round_signatures enable row level security;
alter table public.round_signoffs enable row level security;
alter table public.entries      enable row level security;
alter table public.overalls     enable row level security;
alter table public.overall_teams enable row level security;
alter table public.scores       enable row level security;
alter table public.rounds       enable row level security;
alter table public.activity_drafts enable row level security;
alter table public.deductions   enable row level security;
alter table public.assistance_requests enable row level security;

-- The results tables are server-only: the public key reads none of them (scores stay private until the app shows
-- them). Databases set up before migration 016 had a public read policy on each; these drop it.
drop policy if exists "Public read" on public.activities;
drop policy if exists "Public read" on public.judges;
drop policy if exists "Public read" on public.entries;
drop policy if exists "Public read" on public.scores;
drop policy if exists "Public read" on public.rounds;

-- Realtime -------------------------------------------------------------------
-- Open screens hear that an activity changed, never what changed: one row per activity with the time it last
-- changed, kept up to date by triggers on every write to its settings, judges, entries, scores and program. The
-- screens then reload their data from the server. No link to activities, so a deleted one's last change remains.

create table if not exists public.activity_changes (
  activity_id  uuid primary key,
  changed_at   timestamptz not null default now()
);
alter table public.activity_changes enable row level security;
drop policy if exists "Public read" on public.activity_changes;
create policy "Public read" on public.activity_changes for select to anon, authenticated using (true);

create or replace function public.note_activity_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  changed uuid;
begin
  if tg_table_name = 'activities' then
    changed := case when tg_op = 'DELETE' then old.id else new.id end;
  else
    changed := case when tg_op = 'DELETE' then old.activity_id else new.activity_id end;
  end if;
  insert into public.activity_changes (activity_id, changed_at) values (changed, clock_timestamp())
    on conflict (activity_id) do update set changed_at = excluded.changed_at;
  return null;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array['activities', 'judges', 'entries', 'scores', 'rounds', 'score_corrections', 'correction_votes', 'judge_signatures', 'tie_breaks', 'activity_signoffs', 'round_signatures', 'round_signoffs', 'deductions', 'assistance_requests'] loop
    execute format('drop trigger if exists note_activity_change on public.%I', t);
    execute format('create trigger note_activity_change after insert or update or delete on public.%I for each row execute function public.note_activity_change()', t);
    -- Databases set up before migration 016 sent these tables over realtime.
    if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime drop table public.%I', t);
    end if;
  end loop;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'activity_changes') then
    alter publication supabase_realtime add table public.activity_changes;
  end if;
end;
$$;

-- Judge photos -----------------------------------------------------------------
-- A public bucket: anyone can view a photo by URL; only the server uploads.

insert into storage.buckets (id, name, public)
values ('judge-photos', 'judge-photos', true)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public)
values ('organizer-photos', 'organizer-photos', true)
on conflict (id) do nothing;

-- Both take only what the server uploads: a photo (JPEG, PNG or WebP) under 2 MB (migration 037). Where storage has no
-- such settings, nothing.
do $buckets$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'storage' and table_name = 'buckets' and column_name = 'allowed_mime_types') then
    update storage.buckets
       set file_size_limit = 2 * 1024 * 1024,
           allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
     where id in ('judge-photos', 'organizer-photos');
  end if;
end;
$buckets$;
