-- A pageant's standings on the LED wall.
--
-- activities.led_standings: the standings the wall shows in place of the candidate on air: 'preliminary' for the
-- preliminary's, or a cut sub-activity's id for that cut's; null for the candidate on air.
--
-- Run in the Supabase SQL editor after 053, or let the release pipeline run it. Safe to run again. Until it's run,
-- putting standings on the wall says it needs this update. On a brand-new database this does nothing, and schema.sql
-- creates it.

do $migration$
begin
  if to_regclass('public.activities') is null then
    return;
  end if;
  alter table public.activities add column if not exists led_standings text;
end;
$migration$;
