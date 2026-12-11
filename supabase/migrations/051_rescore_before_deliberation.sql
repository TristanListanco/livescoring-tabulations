-- Before its deliberation, an event without live scoring lets a judge score again any entry they've scored.
--
-- forbid_score_update: a score can change, besides through a recorded correction, while its event (one without live
-- scoring) is still being judged: the same judge's score for the same entry and part, nothing else. Once the
-- deliberation starts, only a correction changes it, with its reason, as before.
--
-- Run in the Supabase SQL editor after 050, or let the release pipeline run it. Safe to run again. Until it's run, a
-- judge who changes a score before the deliberation is told the database needs this update. On a brand-new database
-- this does nothing, and schema.sql creates it.

do $migration$
begin
  if to_regclass('public.scores') is null then
    return;
  end if;
  create or replace function public.forbid_score_update()
  returns trigger
  language plpgsql
  as $fn$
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
  $fn$;
end;
$migration$;
