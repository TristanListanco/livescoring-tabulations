"use client";

import { KEY_GREEN, ledScene, wallAverageRules, wallAward, wallBoard, wallStandings, wallText, type LedScene, type TileState, type WallStandings } from "@/lib/led";
import { awardTotalText, onPodium } from "@/lib/awards";
import { ledStyle } from "@/lib/led-style";
import { averageText, formatBound, scoreText } from "@/lib/scoring";
import type { Activity, AwardStanding, Board, Judge } from "@/lib/types";
import { useId } from "react";
import { Avatar } from "../avatar";
import { FitText } from "../fit-text";
import { FitStage } from "./fit-stage";
import { LED_FONT_VARIABLES } from "./led-fonts";

function WaitingDots({ label }: { label: string }) {
  return (
    <span className="inline-flex h-[1em] items-center gap-[0.18em] text-powder">
      <span className="sr-only">{label}</span>
      <span className="led-dot size-[0.16em] rounded-full bg-current" />
      <span className="led-dot size-[0.16em] rounded-full bg-current [animation-delay:.2s]" />
      <span className="led-dot size-[0.16em] rounded-full bg-current [animation-delay:.4s]" />
    </span>
  );
}

/**
 * A judge kept anonymous: a "?" in the same circle a photo or initials would fill, drawn (not typed) so it
 * matches the wall's other marks and scales with any tile.
 */
function AnonymousJudge({ size, radius }: { size: number | string; radius?: string }) {
  return (
    <span aria-hidden style={{ width: size, height: size, borderRadius: radius }} className="led-ring inline-flex shrink-0 items-center justify-center rounded-full bg-regal text-mint">
      <svg viewBox="0 0 24 24" className="size-[58%]">
        <path d="M8.6 9a3.4 3.4 0 1 1 5.3 2.8c-1.1.75-1.9 1.4-1.9 2.9v.4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="12" cy="19" r="1.5" fill="currentColor" />
      </svg>
    </span>
  );
}

/** The entry's photo beside its name, with the wall's corners. */
function EntryPhoto({ src, style, className = "" }: { src: string; style?: React.CSSProperties; className?: string }) {
  // Photos are already resized to small squares on upload, so the optimizer adds nothing here.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" data-entry-photo style={{ borderRadius: ROUNDED, ...style }} className={`shrink-0 object-cover ${className}`} />;
}

/** The corner radius chosen on the LED tab (--led-radius, set on the wall's root). */
const ROUNDED = "var(--led-radius, 0px)";

/**
 * A judge's score, a "scored" mark while scores are held back, or dots while they're still deciding. Each state
 * fades in. Scores shrink to fit their tile, so long percentages and extra decimal places never overflow it.
 */
function TileValue({
  judge,
  state,
  value,
  activity,
  align = "start",
}: {
  judge: Judge;
  state: TileState;
  value: number | null;
  activity: Activity;
  align?: "start" | "center";
}) {
  if (state === "waiting") return <WaitingDots key={`${judge.id}-waiting`} label="Waiting for score" />;
  if (state === "submitted") {
    return (
      <span key={`${judge.id}-submitted`} className="led-fade inline-flex h-[1em] items-center gap-[0.15em] text-powder">
        <svg viewBox="0 0 16 16" className="size-[0.55em]" aria-hidden>
          <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="text-[0.42em] font-semibold">Scored</span>
      </span>
    );
  }
  return (
    <FitText key={`${judge.id}-shown`} className="led-fade tabular leading-none font-bold" align={align}>
      {wallText(scoreText(value ?? 0, activity), activity)}
    </FitText>
  );
}

// Green screen ------------------------------------------------------------------

/**
 * Sizes for the photos layout: the judges' photos and type shrink as the panel grows, so every judge keeps a column.
 * `photo` is a judge's square photo; the entry's round one stays the same.
 */
function photoSizes(judgeCount: number) {
  if (judgeCount <= 5) return { photo: 104, name: 20, score: 52, nameBlock: 520, average: 320 };
  if (judgeCount <= 8) return { photo: 88, name: 18, score: 46, nameBlock: 440, average: 290 };
  if (judgeCount <= 12) return { photo: 70, name: 16, score: 40, nameBlock: 360, average: 260 };
  return { photo: 54, name: 14, score: 34, nameBlock: 300, average: 230 };
}

/** The bar's height, and the entry's round photo above its left end, on the 1920×1080 stage. */
const PHOTO_BAR = 128;
const ENTRY_CIRCLE = 208;
/** How far the entry's circle comes down into the bar. */
const CIRCLE_DIP = 26;
/** The bar's corners: on a bar this tall, the "Rounded" choice makes a capsule. */
const BAR_ROUNDED = "calc(var(--led-radius, 0px) * 2.3)";
/** A judge's photo corners: a little rounded at most, as a photo frame. */
const PHOTO_ROUNDED = "calc(var(--led-radius, 0px) / 3)";

/**
 * A bar chart, the average's mark, standing on the bar's top edge. Solid, like everything over the green: anything
 * see-through would take some of the green with it, and key out in patches.
 */
function AverageMark() {
  // In the bar's metal: one gradient across all four, so they share its horizon.
  const metal = useId();
  const fill = `url(#${metal})`;
  return (
    <svg viewBox="0 0 52 40" className="absolute left-1/2 h-[40px] w-[52px] -translate-x-1/2" style={{ top: -30 }} aria-hidden>
      <defs>
        <linearGradient id={metal} x1="0" y1="0" x2="0" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0" style={{ stopColor: "var(--color-mint)" }} />
          <stop offset="0.5" style={{ stopColor: "var(--color-powder)" }} />
          <stop offset="0.62" style={{ stopColor: "color-mix(in srgb, var(--color-powder), black 35%)" }} />
          <stop offset="1" style={{ stopColor: "var(--color-powder)" }} />
        </linearGradient>
      </defs>
      <g className="led-metal-fill" fill={fill}>
        <rect x="4" y="22" width="9" height="18" rx="1.5" />
        <rect x="16" y="8" width="9" height="32" rx="1.5" />
        <rect x="28" y="16" width="9" height="24" rx="1.5" />
        <rect x="40" y="2" width="9" height="38" rx="1.5" />
      </g>
    </svg>
  );
}

/**
 * The photos lower third, on a 1920×1080 stage, as a broadcast pageant's: a dark bar along the bottom with the entry's
 * round photo rising above its left end (when it has one), its name in capitals under it; each judge's
 * photo sitting on the bar's top edge with their first name and score under it; the average at the right, in the
 * theme's highlight. Every shape is solid, in the theme's colours and the corners chosen on the LED tab, so the green
 * around it keys out cleanly.
 */
function PhotoBar({ board, scene, subtitle }: { board: Board; scene: LedScene; subtitle: string }) {
  if (scene.kind === "empty") return null;
  const { activity, judges } = board;
  const size = photoSizes(judges.length);
  const dip = Math.round(size.photo * 0.2);
  const final = scene.average.state === "final";
  const photo = scene.entry.photoUrl;

  return (
    <div
      key={scene.entry.id}
      className="led-glass led-fade absolute inset-x-12 bottom-12 flex text-mint [--led-fill:var(--color-prussian)]"
      style={{ height: PHOTO_BAR, borderRadius: BAR_ROUNDED }}
    >
      {/*
        The entry: its photo in a ring above the bar, its name in the bar below. No number: the name says who it is.
        Without a photo, the name and details sit in the middle of the bar.
      */}
      <div className={`relative flex shrink-0 flex-col pr-6 pl-10 ${photo ? "justify-end pb-4" : "justify-center"}`} style={{ width: size.nameBlock }}>
        {photo && (
          <div className="absolute left-9" style={{ top: CIRCLE_DIP - ENTRY_CIRCLE, width: ENTRY_CIRCLE, height: ENTRY_CIRCLE }}>
            <EntryPhoto src={photo} style={{ width: ENTRY_CIRCLE, height: ENTRY_CIRCLE, borderRadius: "50%" }} className="led-ring border-[5px]" />
          </div>
        )}
        <FitText className="text-[36px] leading-[1.1] font-bold tracking-[0.01em] uppercase" minScale={0.5}>
          {scene.entry.name}
        </FitText>
        {/* What's known about the entry (a school, a town), as the organizer typed it; without it, what's being judged. */}
        <FitText className="mt-0.5 text-[20px] font-semibold tracking-[0.06em] text-powder uppercase" minScale={0.7}>
          {scene.entry.details || subtitle}
        </FitText>
      </div>

      {/* A column per judge: the photo on the bar's edge, then the first name and the score. */}
      <div className="flex min-w-0 flex-1">
        {scene.tiles.map((t) => (
          <div key={t.judge.id} className="relative flex min-w-0 flex-1 flex-col items-center px-1.5 text-center" style={{ paddingTop: dip + 10 }}>
            <div className="absolute left-1/2 -translate-x-1/2" style={{ top: dip - size.photo }}>
              {t.label === null ? (
                <AnonymousJudge size={size.photo} radius={PHOTO_ROUNDED} />
              ) : (
                <Avatar
                  name={t.judge.name}
                  src={t.judge.photoUrl}
                  size={size.photo}
                  radius={PHOTO_ROUNDED}
                  className="led-ring"
                />
              )}
            </div>
            {/*
              The name's row keeps its height whether the name is long (and shrinks), short, or not shown at all, so every
              judge's score sits on the same line. Long names shrink rather than lose their end.
            */}
            <div className="flex w-full items-end" style={{ height: Math.round(size.name * 1.3) }}>
              {t.label !== null && (
                <FitText className="w-full leading-tight font-semibold tracking-[0.06em] text-mint/85 uppercase" style={{ fontSize: size.name }} align="center" minScale={0.4}>
                  {t.label}
                </FitText>
              )}
            </div>
            <div className="mt-1 flex w-full flex-1 items-start justify-center leading-none" style={{ fontSize: size.score }}>
              <div className="w-full">
                <TileValue judge={t.judge} state={t.state} value={t.value} activity={activity} align="center" />
              </div>
            </div>
          </div>
        ))}
      </div>

      {/*
        The average: its mark on the bar's edge, the word, and the number. Final, it's the largest figure on the bar, in the
        theme's highlight; while judges are still scoring it's quieter than their scores, with how many are in.
      */}
      {/* More room on the right, where the capsule's end curves in. */}
      <div className="relative flex shrink-0 flex-col items-center justify-center pt-3 pr-9 pl-5 text-center" style={{ width: size.average }}>
        <AverageMark />
        <span className="text-[17px] leading-none font-semibold tracking-[0.12em] text-mint/85 uppercase">Average</span>
        {scene.average.state === "hidden" ? (
          <p className="mt-2 text-[52px] leading-[0.9]">
            <WaitingDots label="Average appears when every judge has scored" />
          </p>
        ) : final ? (
          <FitText key="final" className="led-fade tabular mt-1 w-full text-[76px] leading-[0.95] font-bold text-powder" align="center">
            {wallText(averageText(scene.average.value, wallAverageRules(activity)), activity)}
          </FitText>
        ) : (
          <>
            <FitText key="running" className="tabular mt-1.5 w-full text-[44px] leading-[0.95] font-bold text-mint/80" align="center">
              {wallText(averageText(scene.average.value, wallAverageRules(activity)), activity)}
            </FitText>
          </>
        )}
      </div>
    </div>
  );
}

// Full screen -------------------------------------------------------------------

/** The height of the "No." box: its two lines of text and padding. The entry photo beside it matches. */
const NUMBER_BOX = "calc(min(1.8cqw, 3.4cqh) + min(6cqw, 11cqh) + 3cqh)";

/**
 * The scoresheet filling the whole screen. Sizes use container units, so it fills any LED wall
 * shape (16:9, ultra-wide, portrait) and the admin preview alike.
 */
function FullScreen({ board, scene, heading }: { board: Board; scene: LedScene; heading: string }) {
  const { activity } = board;

  if (scene.kind === "empty") {
    return (
      <div key="empty" className="led-fade h-full px-[6cqw] py-[8cqh] text-center">
        <FitText wrap className="h-full text-[length:min(7cqw,13cqh)] leading-tight font-bold tracking-tight text-balance">
          {activity.name}
        </FitText>
      </div>
    );
  }

  const final = scene.average.state === "final";
  const columns = `${scene.tiles.length ? `repeat(${scene.tiles.length}, minmax(0, 1fr)) ` : ""}minmax(0, 1.35fr)`;

  return (
    <div key={scene.entry.id} className="led-fade flex h-full flex-col gap-[3cqh] px-[4cqw] py-[5cqh]">
      <FitText className="text-[length:min(2.2cqw,4cqh)] text-powder" minScale={0.6}>
        {heading}
      </FitText>
      <div className="flex min-w-0 items-stretch gap-[2cqw]">
        <div className="led-chrome flex shrink-0 flex-col items-center justify-center bg-mint px-[2.2cqw] py-[1.5cqh] text-prussian" style={{ borderRadius: ROUNDED }}>
          <span className="text-[length:min(1.8cqw,3.4cqh)] leading-none font-semibold">No.</span>
          <span className="tabular text-[length:min(6cqw,11cqh)] leading-none font-bold">{scene.number}</span>
        </div>
        {scene.entry.photoUrl && <EntryPhoto src={scene.entry.photoUrl} style={{ width: NUMBER_BOX, height: NUMBER_BOX }} className="led-ring" />}
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          <FitText className="text-[length:min(8cqw,15cqh)] leading-[1.05] font-bold tracking-tight" minScale={0.4}>
            {scene.entry.name}
          </FitText>
          {scene.entry.details && (
            <FitText className="mt-[0.6cqh] text-[length:min(2.8cqw,5cqh)] font-semibold text-powder" minScale={0.6}>
              {scene.entry.details}
            </FitText>
          )}
        </div>
      </div>
      <div className="led-chrome h-[0.6cqh] rounded-full bg-powder" />

      <div className="grid min-h-0 flex-1 gap-[0.4cqw]" style={{ gridTemplateColumns: columns }}>
        {scene.tiles.map((t) => (
          <div
            key={t.judge.id}
            className="led-glass flex min-w-0 flex-col items-center justify-center gap-[2cqh] px-[1.2cqw]"
            style={{ containerType: "inline-size", borderRadius: ROUNDED }}
          >
            {t.label === null ? (
              <AnonymousJudge size="min(40cqi, 24cqh)" />
            ) : (
              <>
                <Avatar name={t.judge.name} src={t.judge.photoUrl} size="min(40cqi, 24cqh)" className="led-ring" />
                <FitText className="w-full text-[length:min(11cqi,3.6cqh)] font-semibold" align="center" minScale={0.4}>
                  {t.label}
                </FitText>
              </>
            )}
            <div className="w-full text-center text-[length:min(30cqi,14cqh)]">
              <TileValue judge={t.judge} state={t.state} value={t.value} activity={activity} align="center" />
            </div>
          </div>
        ))}

        <div
          key={final ? "final" : "running"}
          className={`flex min-w-0 flex-col items-center justify-center gap-[1.5cqh] px-[1.2cqw] text-center ${final ? "led-fade led-chrome bg-mint text-prussian" : "led-glass [--led-fill:var(--color-regal)]"}`}
          style={{ containerType: "inline-size", borderRadius: ROUNDED }}
        >
          <span className={`text-[length:min(9cqi,3.6cqh)] font-semibold ${final ? "text-regal" : "text-mint/80"}`}>Average</span>
          {scene.average.state === "hidden" ? (
            <span className="text-[length:min(32cqi,20cqh)] leading-none">
              <WaitingDots label="Average appears when every judge has scored" />
            </span>
          ) : (
            <>
              <FitText className="tabular w-full text-[length:min(32cqi,20cqh)] leading-none font-bold" align="center">
                {wallText(averageText(scene.average.value, wallAverageRules(activity)), activity)}
              </FitText>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The LED wall output in the mode chosen in the admin panel, sized to its container, in the look chosen there:
 * its font, colour theme, corners and finish (metal and glass, or flat). A pageant shows the sub-activity being judged: its candidates, its scores (out of
 * 10, if it asks for that on the wall, see wallBoard), and its name under the candidate's.
 */
/** A special award on the full-screen wall: its name, then its top five, the first highlighted most, then 2nd and 3rd. */
function AwardFullScreen({ award, activity }: { award: AwardStanding; activity: Activity }) {
  const rows = award.rows.filter((r) => r.total !== null).slice(0, 5);
  return (
    <div key={`award-${award.id}`} className="led-fade flex h-full flex-col gap-[3cqh] px-[5cqw] py-[6cqh]">
      <FitText className="text-[length:min(2.2cqw,4cqh)] text-powder" minScale={0.6}>
        {activity.name}
      </FitText>
      <FitText className="text-[length:min(5cqw,9cqh)] leading-tight font-bold tracking-tight" minScale={0.5}>
        {award.name}
      </FitText>
      <ol className="flex min-h-0 flex-1 flex-col justify-center gap-[1.6cqh]">
        {rows.map((r) => (
          <li
            key={r.entryId}
            className={`led-chrome flex items-center gap-[2cqw] px-[2.4cqw] py-[1.6cqh] ${r.rank === 1 ? "bg-mint text-prussian" : onPodium(r.rank) ? "bg-regal text-mint" : "bg-oxford text-mint"}`}
            style={{ borderRadius: ROUNDED }}
          >
            <span className="tabular w-[5cqw] shrink-0 text-[length:min(3.6cqw,6.5cqh)] leading-none font-bold">{r.rank}</span>
            <div className="min-w-0 flex-1">
              <FitText className="text-[length:min(3.2cqw,6cqh)] font-semibold" minScale={0.5}>
                {r.name}
              </FitText>
            </div>
            <span className="tabular shrink-0 text-[length:min(3.6cqw,6.5cqh)] leading-none font-bold">{awardTotalText(r.total, activity.resultDecimals)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** A special award on the green screen: a bar like the entry's, with the award's name and its top three. */
function AwardBar({ award, activity }: { award: AwardStanding; activity: Activity }) {
  const rows = award.rows.filter((r) => r.total !== null).slice(0, 3);
  return (
    <div
      key={`award-${award.id}`}
      className="led-glass led-fade absolute inset-x-12 bottom-12 flex items-center gap-10 px-10 text-mint [--led-fill:var(--color-prussian)]"
      style={{ height: PHOTO_BAR, borderRadius: BAR_ROUNDED }}
    >
      <div className="w-[460px] shrink-0">
        <FitText className="text-[20px] font-semibold tracking-[0.06em] text-powder uppercase" minScale={0.7}>
          Special award
        </FitText>
        <FitText className="text-[36px] leading-[1.1] font-bold tracking-[0.01em] uppercase" minScale={0.5}>
          {award.name}
        </FitText>
      </div>
      <ol className="flex min-w-0 flex-1 gap-8">
        {rows.map((r) => (
          <li key={r.entryId} className="flex min-w-0 flex-1 items-baseline gap-3">
            <span className="tabular shrink-0 text-[40px] font-bold">{r.rank}</span>
            <div className="min-w-0 flex-1">
              <FitText className="text-[28px] font-semibold uppercase" minScale={0.5}>
                {r.name}
              </FitText>
            </div>
            <span className="tabular shrink-0 text-[28px] font-bold">{awardTotalText(r.total, activity.resultDecimals)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// A pageant's standings ------------------------------------------------------------

/** An average's mark on the standings: three bars, and a line across them at their mean. */
function AverageIcon({ size }: { size: string }) {
  return (
    <svg viewBox="0 0 24 24" style={{ width: size, height: size }} className="shrink-0" aria-hidden>
      <g fill="currentColor">
        <rect x="3" y="13" width="4.5" height="8" rx="1" />
        <rect x="9.75" y="7" width="4.5" height="14" rx="1" />
        <rect x="16.5" y="15" width="4.5" height="6" rx="1" />
      </g>
      <path d="M1.5 11.3H22.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** The total's mark on the standings: a trophy, since the total decides the placements. */
function TrophyIcon({ size }: { size: string }) {
  return (
    <svg viewBox="0 0 24 24" style={{ width: size, height: size }} className="shrink-0" aria-hidden>
      <path d="M7 3h10v6a5 5 0 0 1-10 0z" fill="currentColor" />
      <path d="M7 5.5H4.5v1a3.5 3.5 0 0 0 3.2 3.5M17 5.5h2.5v1a3.5 3.5 0 0 1-3.2 3.5M12 14v4M8.5 21h7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="9.5" y="17.5" width="5" height="2.5" rx="0.6" fill="currentColor" />
    </svg>
  );
}

/** A share as its column heads it: "30%", "33.33%". */
const share = (weight: number) => `${formatBound(Math.round(weight * 100) / 100)}%`;

/**
 * A pageant's standings as a broadcast's summary table (see wallStandings): the title, and over the columns each
 * segment with its share, then its judges' photos and first names; then a row per candidate, ranked: their photo and
 * name, each judge's score, each segment's average (with two), and the total in its own band. Once the cut is confirmed,
 * those who didn't go through gray out, in solid colours, so nothing lets the green through. The rows share the panel's
 * height and the type scales with them and with the columns, so 5 or 30 candidates, and 3 or 12 judges, fill it. Sized
 * to its own box (container units), so it serves the full screen and the green screen alike.
 */
function StandingsBoard({ table, activity, className = "", style }: { table: WallStandings; activity: Activity; className?: string; style?: React.CSSProperties }) {
  const places = activity.resultDecimals;
  const shown = (v: number | null) => (v === null ? "\u2014" : v.toFixed(places));
  // With two segments, each has its average; with one, the band is its average.
  const averages = table.groups.length > 1;
  const spans = table.groups.map((g) => g.judges.length + (averages ? 1 : 0));
  const scores = spans.reduce((n, s) => n + s, 0);
  const columns = scores + (table.deducting ? 1 : 0);
  // Deductions a little wider, so its head stays legible among many judges.
  const template = `minmax(0, 0.45fr) minmax(0, 3fr) repeat(${scores}, minmax(0, 1fr))${table.deducting ? " minmax(0, 1.4fr)" : ""} minmax(0, 1.15fr)`;
  // One fr's width, in cqw: the panel's width less its padding and the gaps, over the columns' fr.
  const unit = (95.2 - 0.8 * (columns + 2)) / (scores + (table.deducting ? 1.4 : 0) + 4.6);
  // A few candidates don't make giant rows: the type tops out as if there were 6. Numbers fit their column ("100.00").
  const row = `calc(78cqh / ${Math.max(table.rows.length, 6)})`;
  const value = `min(2.3cqw, calc(${row} * 0.42), ${unit / 3.8}cqw)`;
  // Grayed out: the ink mixed into the panel, solid; the total's band likewise.
  const dim = "color-mix(in srgb, var(--color-mint) 38%, var(--color-prussian))";
  const band = "var(--color-regal)";
  const dimBand = "color-mix(in srgb, var(--color-regal) 35%, var(--color-prussian))";
  // Each segment's average, faintly lit down its column: over the opaque panel, so it lets no green through.
  const tint = "color-mix(in srgb, var(--color-mint) 9%, transparent)";
  const head = "leading-tight font-semibold tracking-[0.06em] uppercase";
  // Where each segment's columns start (the rank and name take 1 and 2).
  const starts = spans.map((_, i) => 3 + spans.slice(0, i).reduce((n, s) => n + s, 0));
  const last = 3 + columns;

  return (
    <div
      role="table"
      aria-label={table.title}
      className={`led-glass led-glass-tall led-fade flex flex-col px-[2.4cqw] pt-[2.6cqh] pb-[2cqh] text-mint [--led-fill:var(--color-prussian)] ${className}`}
      style={{ containerType: "size", borderRadius: "calc(var(--led-radius, 0px) * 1.5)", ...style }}
    >
      {/* Two header rows in one grid, so the title, Deductions and the band can span both. */}
      <div className="grid gap-x-[0.8cqw] gap-y-[0.8cqh] pb-[1.2cqh]" style={{ gridTemplateColumns: template, gridTemplateRows: "auto auto" }}>
        <div role="row" className="contents">
          <div role="columnheader" aria-colspan={2} aria-rowspan={2} aria-label="Candidate" className="min-w-0 self-end" style={{ gridColumn: "1 / 3", gridRow: "1 / 3" }}>
            <FitText className="text-[length:min(1.5cqw,2.6cqh)] font-semibold tracking-[0.08em] text-powder uppercase" minScale={0.5}>
              {activity.name}
            </FitText>
            {/* Onto two lines, smaller, rather than cut off, when many judges leave it little room. */}
            <FitText wrap className="text-[length:min(3.6cqw,6.4cqh)] leading-[1.05] font-bold tracking-tight text-balance uppercase" style={{ height: "7.4cqh" }} minScale={0.3}>
              {table.title}
            </FitText>
          </div>
          {table.groups.map((g, i) => (
            <div
              key={g.segment}
              role="columnheader"
              aria-colspan={spans[i]}
              className="min-w-0 self-end border-b-2 border-powder pb-[0.4cqh] text-center"
              style={{ gridColumn: `${starts[i]} / span ${spans[i]}`, gridRow: 1 }}
            >
              <FitText className={`${head} text-[length:min(1.3cqw,2.4cqh)]`} align="center" minScale={0.45}>
                {g.name}
                {averages && <span className="tabular text-powder"> {share(g.weight)}</span>}
              </FitText>
            </div>
          ))}
          {table.deducting && (
            <div role="columnheader" aria-rowspan={2} className="min-w-0 self-end text-center" style={{ gridColumn: last - 1, gridRow: "1 / 3" }}>
              <FitText className={`${head} text-[length:min(1.15cqw,2.1cqh)]`} align="center" minScale={0.45}>
                Deductions
              </FitText>
            </div>
          )}
          <div
            role="columnheader"
            aria-rowspan={2}
            className="flex min-w-0 flex-col items-center justify-end gap-[0.5cqh] px-[0.4cqw] pt-[1cqh] pb-[0.6cqh] text-center"
            style={{ gridColumn: last, gridRow: "1 / 3", background: band, borderRadius: `${ROUNDED} ${ROUNDED} 0 0` }}
          >
            <TrophyIcon size={`min(${unit * 0.5}cqw, 4.8cqh)`} />
            <span className="leading-tight font-bold tracking-[0.08em] uppercase" style={{ fontSize: `min(1.3cqw, 2.4cqh, ${(unit * 1.15 - 0.8) / 5.6}cqw)` }}>
              {averages ? "Total average" : "Average"}
            </span>
          </div>
        </div>
        <div role="row" className="contents">
          {table.groups.flatMap((g, i) => [
            ...g.judges.map(({ judge, label }, k) => (
              <div
                key={`${g.segment}-${judge.id}`}
                role="columnheader"
                aria-label={label ?? "Judge"}
                className="flex min-w-0 flex-col items-center justify-end gap-[0.5cqh]"
                style={{ gridColumn: starts[i] + k, gridRow: 2 }}
              >
                {label === null ? (
                  <AnonymousJudge size={`min(${unit * 0.62}cqw, 7cqh)`} />
                ) : (
                  <Avatar name={judge.name} src={judge.photoUrl} size={`min(${unit * 0.62}cqw, 7cqh)`} className="led-ring" />
                )}
                {label !== null && (
                  <FitText className={`${head} w-full text-[length:min(1.1cqw,2cqh)]`} align="center" minScale={0.4}>
                    {label}
                  </FitText>
                )}
              </div>
            )),
            ...(averages
              ? [
                  <div
                    key={`${g.segment}-average`}
                    role="columnheader"
                    className="flex min-w-0 flex-col items-center justify-end gap-[0.5cqh] pt-[0.8cqh] text-center"
                    style={{ gridColumn: starts[i] + g.judges.length, gridRow: 2, background: tint, borderRadius: `${ROUNDED} ${ROUNDED} 0 0` }}
                  >
                    <AverageIcon size={`min(${unit * 0.42}cqw, 4.6cqh)`} />
                    <FitText className={`${head} text-[length:min(1.1cqw,2cqh)]`} align="center" minScale={0.4}>
                      Average
                    </FitText>
                  </div>,
                ]
              : []),
          ])}
        </div>
      </div>

      <div className="grid min-h-0 flex-1" style={{ gridTemplateRows: `repeat(${table.rows.length}, minmax(0, 1fr))` }}>
        {table.rows.map((r) => {
          const gray = r.out || r.withdrawn;
          return (
            <div
              key={r.entry.id}
              role="row"
              data-out={r.out || undefined}
              className="grid min-h-0 items-center gap-x-[0.8cqw] border-t border-[color-mix(in_srgb,var(--color-powder)_30%,var(--color-prussian))]"
              style={{ gridTemplateColumns: template, color: gray ? dim : undefined }}
            >
              <span role="cell" className="tabular text-center font-bold" style={{ fontSize: `min(2.6cqw, calc(${row} * 0.5))` }}>
                {r.rank ?? "\u2014"}
              </span>
              <div role="rowheader" className="flex min-w-0 items-center gap-[0.8cqw]">
                <span className="shrink-0" style={{ filter: gray ? "grayscale(1) brightness(0.6)" : undefined }}>
                  <Avatar name={r.entry.name} src={r.entry.photoUrl} size={`calc(${row} * 0.8)`} className="led-ring" />
                </span>
                <div className="min-w-0 flex-1">
                  <FitText className="leading-tight font-bold tracking-[0.02em] uppercase" style={{ fontSize: `min(1.9cqw, calc(${row} * 0.36))` }} minScale={0.45}>
                    {r.entry.name}
                  </FitText>
                  {r.entry.details && (
                    <FitText className={`leading-tight font-semibold ${gray ? "" : "text-powder"}`} style={{ fontSize: `min(1.2cqw, calc(${row} * 0.22))` }} minScale={0.6}>
                      {r.entry.details}
                    </FitText>
                  )}
                </div>
              </div>
              {r.segments.flatMap((s, i) => [
                ...s.judges.map((v, k) => (
                  <span key={`${table.groups[i].segment}-${table.groups[i].judges[k].judge.id}`} role="cell" className="tabular text-center font-medium" style={{ fontSize: value }}>
                    {shown(v)}
                  </span>
                )),
                ...(averages
                  ? [
                      <span
                        key={`${table.groups[i].segment}-average`}
                        role="cell"
                        className="tabular flex h-full items-center justify-center font-bold"
                        style={{ fontSize: value, background: tint }}
                      >
                        {shown(s.average)}
                      </span>,
                    ]
                  : []),
              ])}
              {table.deducting && (
                <span role="cell" className="tabular text-center font-semibold" style={{ fontSize: value }}>
                  {r.hasDeduction ? `\u2212${r.deducted.toFixed(places)}` : "\u2014"}
                </span>
              )}
              <span
                role="cell"
                className="tabular flex h-full items-center justify-center font-bold"
                style={{ fontSize: `min(2.6cqw, calc(${row} * 0.48), ${(unit * 1.15) / 3.6}cqw)`, background: gray ? dimBand : band }}
              >
                {r.withdrawn ? <span style={{ fontSize: "0.5em" }}>Withdrawn</span> : shown(r.total)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function LedOutput({ board: full, className = "" }: { board: Board; className?: string }) {
  const { board, round } = wallBoard(full);
  const scene = ledScene(board);
  const { activity } = board;
  // A special award the organizer put on the wall, in place of the entry on air; a pageant's standings, likewise.
  const award = wallAward(full);
  const standings = wallStandings(full);
  const look = { font: activity.ledFont, theme: activity.ledTheme };
  if (activity.ledFullscreen) {
    return (
      <div
        data-led-theme={activity.ledTheme}
        data-led-finish={activity.ledFinish}
        className={`led-stage relative overflow-hidden bg-prussian text-mint ${LED_FONT_VARIABLES} ${className}`}
        style={{ containerType: "size", ...ledStyle(look, true) }}
      >
        {standings ? (
          <StandingsBoard key={`standings-${activity.ledStandings}`} table={standings} activity={full.activity} className="absolute inset-x-[3cqw] inset-y-[4cqh]" />
        ) : award ? (
          <AwardFullScreen award={award} activity={activity} />
        ) : (
          <FullScreen board={board} scene={scene} heading={round ? `${activity.name} · ${round.name}` : activity.name} />
        )}
      </div>
    );
  }
  return (
    <FitStage className={className} background={KEY_GREEN}>
      {/* The look goes on this wrapper: it lays out as its children, but they still take its colours and font. */}
      <div data-led-theme={activity.ledTheme} data-led-finish={activity.ledFinish} className={`contents ${LED_FONT_VARIABLES}`} style={ledStyle(look, false)}>
        {standings ? (
          // A panel over the stage, inset from the frame's edges, as a broadcast puts its summary over the picture.
          <StandingsBoard key={`standings-${activity.ledStandings}`} table={standings} activity={full.activity} className="absolute" style={{ inset: "64px 72px" }} />
        ) : award ? (
          <AwardBar award={award} activity={activity} />
        ) : (
          <PhotoBar board={board} scene={scene} subtitle={round?.name ?? activity.name} />
        )}
      </div>
    </FitStage>
  );
}
