"use client";

import { useEffect, useOptimistic, useState, useTransition } from "react";
import { LedOutput } from "@/components/led/led-graphic";
import { LED_THEMES, type LedFinish, type LedFont, type LedTheme } from "@/lib/led-style";
import { entryNeighbors } from "@/lib/judging";
import { judgesFor, roundLabel, withRoundRules } from "@/lib/pageant";
import { reach } from "@/lib/reach";
import { sampleRound, standingsChoices } from "@/lib/led";
import type { Board, Entry, Judge, Round, Score } from "@/lib/types";
import { useMediaQuery } from "@/lib/use-media-query";
import { JUDGING_OVER, useLiveRefresh } from "@/lib/use-live-refresh";
import { setLedOptions } from "../../actions";
import { FormMessage } from "../form-message";
import { LinkField } from "../link-field";

type LedOptions = {
  fullscreen: boolean;
  holdScores: boolean;
  anonymous: boolean;
  font: LedFont;
  theme: LedTheme;
  finish: LedFinish;
  averageDecimals: number | null;
  /** A special award shown in place of the entry on air, or null. */
  awardId: string | null;
  /** A pageant's standings shown in place of the candidate on air, or null. */
  standings: string | null;
};

/** A choice's radio, unseen over its whole label: the label is drawn as the control, and a tap anywhere on it is the radio's. */
const COVER = "absolute inset-0 size-full cursor-pointer appearance-none opacity-0 disabled:cursor-not-allowed";

/** One of a few choices, side by side in a pill, the chosen one filled: the Display. */
function Segmented<T extends string | boolean>({
  legend,
  name,
  options,
  value,
  onChange,
  disabled,
}: {
  legend: string;
  name: string;
  options: { value: T; label: string; icon?: React.ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  disabled: boolean;
}) {
  // On a narrow screen an option's words wrap inside it rather than run into the next.
  return (
    <fieldset className="min-w-0">
      <legend className="label">{legend}</legend>
      <div className="flex rounded-full border border-line bg-white p-1">
        {options.map((o) => (
          <label
            key={String(o.value)}
            className="relative flex min-h-9 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full px-2.5 py-1 text-center text-sm leading-tight font-semibold text-prussian/80 transition-colors hover:text-prussian has-checked:bg-regal has-checked:text-mint has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-regal has-disabled:cursor-not-allowed pointer-coarse:min-h-11"
          >
            <input type="radio" name={name} className={COVER} checked={value === o.value} onChange={() => onChange(o.value)} disabled={disabled} />
            {o.icon}
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** How long each beat of the sample lasts: nothing yet, then each judge's score, then the average held a moment. */
const SAMPLE_BEAT_MS = 1400;
/** Sample scores, as a share of the way from the lowest score to the highest, judge by judge. */
const SAMPLE_SHARES = [0.86, 0.92, 0.81, 0.95, 0.88, 0.84, 0.9];

/**
 * Before the show, the preview plays what the wall does once judging starts: the first entry comes up, each judge's
 * score arrives in turn (or "Scored", when scores wait for every judge), then the average, and it starts again. With the
 * activity's own entries and judges where it has them, and the look chosen; the scores are made up. A pageant's plays
 * on `round` (see sampleRound: pageant proper's first part scored live), with its panel and scoring. With reduced
 * motion, it stays on the finished entry.
 */
function useSample(board: Board, playing: boolean, round: Round | null): Board {
  const { activity } = board;
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const panel = round ? judgesFor(board, round) : board.judges;
  const judges: Judge[] = panel.length
    ? panel
    : ["Judge 1", "Judge 2", "Judge 3"].map((name, position) => ({ id: `sample-${position}`, name, firstName: name, lastName: null, photoUrl: null, position, isChair: false, panel: "all" }));
  const entry: Entry = board.entries[0] ?? { id: "sample-entry", name: round ? "Your first candidate" : "Your first entry", photoUrl: null, position: 0 };
  const beats = judges.length + 3;
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    if (!playing || still) return;
    const timer = setInterval(() => setBeat((b) => (b + 1) % beats), SAMPLE_BEAT_MS);
    return () => clearInterval(timer);
  }, [playing, still, beats]);
  if (!playing) return board;

  const rules = round ? withRoundRules(activity, round) : activity;
  const [low, high] = rules.scoringMode === "criteria" ? [0, 100] : [rules.min, rules.max];
  const rounded = (n: number) => Number(n.toFixed(rules.decimals));
  const scored = still ? judges.length : Math.min(beat, judges.length);
  const scores: Score[] = judges
    .slice(0, scored)
    .map((j, i) => ({ entryId: entry.id, judgeId: j.id, roundId: round?.id ?? null, value: rounded(low + (high - low) * SAMPLE_SHARES[i % SAMPLE_SHARES.length]) }));
  return {
    ...board,
    // The wall narrows a pageant's judges to the sub-activity's panel itself.
    judges: panel.length ? board.judges : judges,
    entries: board.entries.length ? board.entries : [entry],
    scores,
    activity: { ...activity, ledEntryId: entry.id, ...(round ? { currentRoundId: round.id } : {}) },
  };
}

/**
 * Everything the wall can be set to, in one compact panel beside the preview: how it's shown, its finish (metal and
 * glass, or flat), then its colour, each
 * choice drawn as what it looks like (its panels are always rounded; its font is always Modern). Saves on change; the wall follows within
 * seconds. Whether scores wait for every judge, and whether judges stay anonymous, are with the
 * activity's other settings (they change the live results too).
 */
function WallSettings({
  options,
  onChange,
  disabled,
  live,
  resultDecimals,
  awards,
  standings,
}: {
  options: LedOptions;
  onChange: (next: Partial<LedOptions>) => void;
  disabled: boolean;
  /** Scores go out live (the event, or one of its sub-activities): the wall shows an average as they come in. */
  live: boolean;
  resultDecimals: number;
  /** The event's special awards, any of which the wall can show in place of the entry on air. */
  awards: { id: string; name: string }[];
  /** A pageant's standings the wall can show in place of the candidate on air (see standingsChoices); null for an event. */
  standings: { value: string; label: string }[] | null;
}) {
  // An event's awards, or a pageant's standings, in place of what's on air.
  const choices = standings ?? awards.map((a) => ({ value: a.id, label: `Special award: ${a.name}` }));
  const chosen = standings ? options.standings : options.awardId;
  return (
    <div className="space-y-6">
      {choices.length > 0 && (
        <div>
          <label htmlFor="led-award" className="label">
            On the wall
          </label>
          <select
            id="led-award"
            className="field"
            value={chosen ?? ""}
            onChange={(e) => onChange(standings ? { standings: e.target.value || null } : { awardId: e.target.value || null })}
            disabled={disabled}
            aria-describedby="led-award-hint"
          >
            <option value="">{standings ? "The candidate on air" : "The entry on air"}</option>
            {choices.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
          <p id="led-award-hint" className="hint mt-1.5">
            {standings
              ? "Standings show the totals as the scores come in, so put them up when you’re ready to show them. Once you confirm a cut, those who don’t go through gray out."
              : "An award shows once the results are out and every judge has given the points it counts."}
          </p>
        </div>
      )}
      {live && (
        <Segmented
          legend="Average on the wall"
          name="led-average"
          options={[
            { value: "results", label: `As results (${resultDecimals})` },
            { value: "1", label: "1 place" },
            { value: "2", label: "2 places" },
            { value: "3", label: "3 places" },
          ]}
          value={options.averageDecimals === null ? "results" : String(options.averageDecimals)}
          onChange={(v) => onChange({ averageDecimals: v === "results" ? null : Number(v) })}
          disabled={disabled}
        />
      )}
      <Segmented
        legend="Display"
        name="led-display"
        options={[
          { value: false, label: "Green screen" },
          { value: true, label: "Full screen" },
        ]}
        value={options.fullscreen}
        onChange={(fullscreen) => onChange({ fullscreen })}
        disabled={disabled}
      />
      <Segmented
        legend="Finish"
        name="led-finish"
        options={[
          { value: "glass", label: "Metal and glass" },
          { value: "flat", label: "Flat" },
        ]}
        value={options.finish}
        onChange={(finish) => onChange({ finish })}
        disabled={disabled}
      />
      <fieldset>
        {/* Swatches alone, so all ten fit in two rows: the chosen one is named beside the legend, every one on hover. */}
        <legend className="label">
          Colour{" "}
          <span aria-hidden className="font-normal text-prussian/75">
            · {LED_THEMES.find((t) => t.value === options.theme)?.label}
          </span>
        </legend>
        <div className="grid grid-cols-5 gap-1.5">
          {LED_THEMES.map((t) => (
            <label key={t.value} title={t.label} className="choice relative p-1">
              <input type="radio" name="led-theme" className={COVER} checked={options.theme === t.value} onChange={() => onChange({ theme: t.value })} disabled={disabled} />
              <span className="sr-only">{t.label}</span>
              {/* The bar in the theme: its text on its base, and its highlight. */}
              <span aria-hidden className="flex h-9 w-full items-center justify-center gap-1 rounded-lg ring-1 ring-line" style={{ backgroundColor: t.colors.base }}>
                <span className="text-[13px] font-bold" style={{ color: t.colors.ink }}>
                  9.5
                </span>
                <span className="size-2 rounded-full" style={{ backgroundColor: t.colors.muted }} />
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

export function LedTab({ board, ledUrl }: { board: Board; ledUrl: string }) {
  useLiveRefresh(board.activity.id, board.activity.sessionState === "ended" ? JUDGING_OVER : {});
  const { activity, entries } = board;
  const [options, setOptions] = useOptimistic<LedOptions, Partial<LedOptions>>(
    {
      fullscreen: activity.ledFullscreen,
      holdScores: activity.ledHoldScores,
      anonymous: activity.ledAnonymous,
      font: activity.ledFont,
      theme: activity.ledTheme,
      finish: activity.ledFinish,
      averageDecimals: activity.ledAverageDecimals,
      awardId: activity.ledAwardId,
      standings: activity.ledStandings,
    },
    (current, change) => ({ ...current, ...change }),
  );
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const changeOptions = (change: Partial<LedOptions>) =>
    startTransition(async () => {
      setOptions(change);
      const result = await reach(() => setLedOptions(activity.id, change));
      setError(result.ok ? null : result.error);
    });

  const { index, entry: current } = entryNeighbors(entries, activity.ledEntryId);
  // Before the session starts, the preview plays a sample of the wall at work: a pageant's on a part scored live, once
  // its program has one (a part after a deliberation would show only ticks).
  const pageant = activity.kind === "pageant";
  const sample = pageant ? sampleRound(board.rounds) : null;
  const sampling = activity.sessionState === "draft" && (!pageant || sample !== null);
  const deliberatedOnly = pageant && activity.sessionState === "draft" && board.rounds.length > 0 && sample === null;
  const preview: Board = {
    ...board,
    activity: {
      ...activity,
      ledFullscreen: options.fullscreen,
      ledHoldScores: options.holdScores,
      ledAnonymous: options.anonymous,
      ledFont: options.font,
      ledTheme: options.theme,
      ledFinish: options.finish,
      ledAverageDecimals: options.averageDecimals as Board["activity"]["ledAverageDecimals"],
      ledAwardId: options.awardId,
      ledStandings: options.standings,
    },
  };

  const shown = useSample(preview, sampling, sample);

  return (
    <div className="space-y-8">
      <div>
        <h2 className="sr-only">LED wall</h2>
        <LinkField url={ledUrl} openLabel="LED wall" className="mt-4" />
      </div>

      {/* Wide enough, the preview stands beside the settings (and stays in view) so each change shows next to its control. */}
      <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,28rem)_minmax(0,1fr)] xl:items-start xl:gap-10">
        <div className="space-y-4">
          <WallSettings
            options={options}
            onChange={changeOptions}
            disabled={pending}
            live={activity.kind === "event" ? activity.liveScoring : board.rounds.some((r) => r.liveScoring)}
            resultDecimals={activity.resultDecimals}
            awards={activity.specialAwards}
            standings={pageant ? standingsChoices(board.rounds) : null}
          />
          <FormMessage state={error ? { ok: false, error } : null} small />
        </div>

        <figure className="max-w-4xl xl:sticky xl:top-6">
          {/*
            The preview keeps the wall's own colours in dark mode. It's a picture of the wall, so screen readers hear the
            caption rather than every name and score on it again.
          */}
          <div aria-hidden>
            <LedOutput board={shown} className="keep-light aspect-video w-full rounded-lg ring-1 ring-line" />
          </div>
          <figcaption className="hint mt-2">
            <span className="sr-only">Preview of the LED wall: </span>
            {sampling ? (
              <>
                <span className="font-semibold text-prussian">A sample, with made-up scores:</span>{" "}
                {sample
                  ? `${roundLabel(board.rounds, sample)}’s judges, as the wall will show them. Once the preliminary starts, the wall follows the candidate you show and fills in as the judges score.`
                  : "once the session starts, the wall follows the entry you show and fills in as the judges score."}
              </>
            ) : deliberatedOnly ? (
              "Every part’s results come after a deliberation: the wall shows a tick for each score until its deliberation is signed off, then the scores."
            ) : current ? (
              <>
                Showing <span className="tabular">No. {index + 1}</span> {current.name}
              </>
            ) : (
              pageant ? "No candidate yet" : "No entry yet"
            )}
          </figcaption>
        </figure>
      </div>
    </div>
  );
}
