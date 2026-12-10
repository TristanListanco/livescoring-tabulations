-- A late score stays with where it was given, and some reads get the index they need.
--
-- activities.previous_round_id, previous_closes_at: the sub-activity on screen, and when its scoring closed, as judges
-- were moved on from the entry before (note_entry_shown keeps them with previous_entry_id). A score for that entry still
-- on its way counts only in that sub-activity, and only if it was given before its timer closed (see scoreWindowOpen
-- and pageantScoreRound in src/lib/judging.ts).
--
-- Indexes: sign_in_failures by when (clearing out old rows), a judge's calls for help newest first (their screen reads the
-- latest), and an activity's scores in the order they're read a page at a time.
--
-- Run in the Supabase SQL editor after 048, or let the release pipeline run it. Safe to run again. Additive: until it's
-- run, a late score is held to the entry alone, as before. On a brand-new database this does nothing, and schema.sql
-- creates it.

do $migration$
begin
  if to_regclass('public.activities') is null then
    return;
  end if;
  alter table public.activities add column if not exists previous_round_id uuid references public.rounds (id) on delete set null;
  alter table public.activities add column if not exists previous_closes_at timestamptz;

  create or replace function public.note_entry_shown()
  returns trigger
  language plpgsql
  as $fn$
  begin
    if new.current_entry_id is distinct from old.current_entry_id then
      new.previous_entry_id := old.current_entry_id;
      new.previous_round_id := old.current_round_id;
      new.previous_closes_at := old.scoring_closes_at;
      new.entry_shown_at := now();
    end if;
    return new;
  end;
  $fn$;

  create index if not exists sign_in_failures_created_idx on public.sign_in_failures (created_at);
  create index if not exists assistance_judge_idx on public.assistance_requests (judge_id, created_at desc);
  create index if not exists scores_activity_order_idx on public.scores (activity_id, created_at, id);
end;
$migration$;
