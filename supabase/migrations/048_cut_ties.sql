-- The chair of the board of judges breaks a tie at a cut.
--
-- rounds.cut_ties: for a cut with tied candidates, the chair's picks for each tie ([{ "key": the tied candidates' ids
-- sorted and joined with commas, "picks": the ones who go through, or all of them in the order they place }]), sent
-- from their screen once every score the cut counts is in and signed off. The organizer then confirms the cut in that
-- order. Written only by the server, as cut_entry_ids is.
--
-- Run in the Supabase SQL editor after 047, or let the release pipeline run it. Safe to run again. Additive: until it's
-- run, a cut with a tie can't be confirmed. On a brand-new database this does nothing, and schema.sql creates it.

do $migration$
begin
  if to_regclass('public.rounds') is null then
    return;
  end if;
  alter table public.rounds add column if not exists cut_ties jsonb;
end;
$migration$;
