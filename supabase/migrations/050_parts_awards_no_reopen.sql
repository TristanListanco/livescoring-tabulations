-- An ended session stays ended; an event can be judged in parts; the LED wall's average gets its own decimal places;
-- special awards.
--
-- check_session_reopen: an ended session never goes back to live. A signed-off one can be deliberated again, and Reset
-- scores starts it over once its scores are gone; pageant proper's reset alone leaves an ended pageant live between the
-- segments (proper_started_at cleared).
--
-- check_deliberation: an event judged in parts (rounds under one, as a pageant sub-activity in parts) starts its
-- deliberation once every judge has scored every entry on every part, not once per entry.
--
-- activities.led_average_decimals (0 to 3, null: as the results), the LED wall's average while scores come in live;
-- activities.special_awards ([{ id, name, criteria: [{ roundId, criterionId }] }]), awards ranked on a few criteria;
-- activities.led_award_id, the award the wall shows.
--
-- Run in the Supabase SQL editor after 049, or let the release pipeline run it. Safe to run again. Additive: until it's
-- run, an ended session can still be reopened on the database's side (the app no longer offers it). On a brand-new
-- database this does nothing, and schema.sql creates it.

do $migration$
begin
  if to_regclass('public.activities') is null then
    return;
  end if;
  alter table public.activities add column if not exists led_average_decimals smallint;
  alter table public.activities drop constraint if exists activities_led_average_decimals_check;
  alter table public.activities add constraint activities_led_average_decimals_check check (led_average_decimals is null or led_average_decimals between 0 and 3);
  alter table public.activities add column if not exists special_awards jsonb not null default '[]'::jsonb;
  alter table public.activities add column if not exists led_award_id text;

  create or replace function public.check_session_reopen() returns trigger
  language plpgsql
  as $fn$
  begin
    if old.session_state = 'ended' and new.session_state = 'live'
       and not (old.proper_started_at is not null and new.proper_started_at is null) then
      raise exception 'Judging has ended, so it can''t be reopened.' using errcode = '55000';
    end if;
    return new;
  end;
  $fn$;
  drop trigger if exists check_session_reopen on public.activities;
  create trigger check_session_reopen before update on public.activities for each row execute function public.check_session_reopen();

  create or replace function public.check_deliberation() returns trigger
  language plpgsql
  as $fn$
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
  $fn$;
end;
$migration$;
