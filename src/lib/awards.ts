import { eventParts } from "./event-parts";
import { isWithdrawn } from "./scoring";
import { tieKey } from "./ties";
import type { AwardCriterion, AwardStanding, Board, Criterion, SpecialAward } from "./types";

/**
 * Special awards: a name, and a few criteria from the event or its parts ("Best in Presentation": Content and Delivery).
 * Each entry's points on those criteria, each averaged across the judges who gave them, are added up, and the entries
 * ranked on that, highest first; ties share a rank. Kept in activities.special_awards (migration 050). They change no
 * scores, so they can change until the activity is archived.
 */

export const MAX_AWARDS = 10;
export const MAX_AWARD_NAME = 80;

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** The awards as stored, read defensively: anything unreadable is left out. */
export function parseAwards(raw: unknown): SpecialAward[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_AWARDS).flatMap((a): SpecialAward[] => {
    const r = (typeof a === "object" && a !== null ? a : {}) as Record<string, unknown>;
    const id = text(r.id);
    const name = text(r.name).trim();
    if (!id || !name || !Array.isArray(r.criteria)) return [];
    const criteria = r.criteria.flatMap((c): AwardCriterion[] => {
      const x = (typeof c === "object" && c !== null ? c : {}) as Record<string, unknown>;
      const criterionId = text(x.criterionId);
      const roundId = x.roundId === null || x.roundId === undefined ? null : text(x.roundId) || null;
      return criterionId ? [{ roundId, criterionId }] : [];
    });
    return [{ id, name, criteria }];
  });
}

/** A criterion an award can count, with what it's called ("Presentation · Content" in parts) and its most points. */
export type AwardOption = AwardCriterion & { label: string; part: string | null; max: number };

/** Every criterion an award can count: the event's, or each part's (a part scored simply has none). */
export function awardOptions(board: Pick<Board, "activity" | "rounds">): AwardOption[] {
  const parts = eventParts(board);
  const of = (criteria: Criterion[], roundId: string | null, part: string | null) =>
    criteria.map((c) => ({ roundId, criterionId: c.id, label: part ? `${part} · ${c.name}` : c.name, part, max: c.max }));
  if (parts.length) return parts.flatMap((p) => (p.scoringMode === "criteria" ? of(p.criteria, p.id, p.name) : []));
  return board.activity.kind === "event" && board.activity.scoringMode === "criteria" ? of(board.activity.criteria, null, null) : [];
}

const sameCriterion = (a: AwardCriterion, b: AwardCriterion) => a.roundId === b.roundId && a.criterionId === b.criterionId;

/** Awards as sent from Settings, checked against the criteria the event has: the awards to keep, or what's wrong. */
export function checkAwards(
  sent: unknown,
  board: Pick<Board, "activity" | "rounds">,
  newId: () => string,
): { ok: true; awards: SpecialAward[] } | { ok: false; error: string } {
  if (!Array.isArray(sent)) return { ok: false, error: "The awards couldn't be read. Try again." };
  if (sent.length > MAX_AWARDS) return { ok: false, error: `An event can have up to ${MAX_AWARDS} special awards.` };
  const options = awardOptions(board);
  const awards: SpecialAward[] = [];
  for (const [i, a] of sent.entries()) {
    const r = (typeof a === "object" && a !== null ? a : {}) as Record<string, unknown>;
    const name = text(r.name).trim();
    if (!name) return { ok: false, error: `Name award ${i + 1}.` };
    if (name.length > MAX_AWARD_NAME) return { ok: false, error: `Keep ${name.slice(0, 20)}…'s name to ${MAX_AWARD_NAME} characters.` };
    if (awards.some((x) => x.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: `Two awards are called ${name}. Give each its own name.` };
    const picked = parseAwards([{ id: "x", name, criteria: r.criteria }])[0]?.criteria ?? [];
    const criteria = options.filter((o) => picked.some((p) => sameCriterion(p, o))).map(({ roundId, criterionId }) => ({ roundId, criterionId }));
    if (criteria.length !== picked.length) return { ok: false, error: `${name} counts a criterion this event doesn't have. Reload and try again.` };
    if (!criteria.length) return { ok: false, error: `Tick the criteria ${name} counts.` };
    const id = text(r.id);
    awards.push({ id: /^[A-Za-z0-9-]{1,64}$/.test(id) ? id : newId(), name, criteria });
  }
  return { ok: true, awards };
}

/** Greatest common divisor, for adding averages over different numbers of judges exactly. */
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/**
 * An award's standing: each entry's points on its criteria, each averaged across the judges who gave them and added up,
 * rounded half up once to the results' decimal places, highest first. Ties share a rank (1, 1, 3). An entry no judge
 * has given points yet goes last, unranked; a withdrawn one isn't ranked. Needs the points behind each score
 * (withBreakdowns).
 */
export function awardStanding(board: Board, award: SpecialAward): AwardStanding {
  const options = awardOptions(board);
  const counted = options.filter((o) => award.criteria.some((c) => sameCriterion(c, o)));
  const judgeIds = new Set(board.judges.map((j) => j.id));
  const places = board.activity.resultDecimals;
  const ordered = [...board.entries].sort((a, b) => a.position - b.position).map((entry, i) => ({ entry, number: entry.number ?? i + 1 }));
  let complete = counted.length > 0;
  const rows = ordered.map(({ entry, number }) => {
    // Each criterion's points in thousandths, and how many judges gave them.
    const sums = counted.map((c) => {
      let sum = 0;
      let n = 0;
      for (const s of board.scores) {
        if (s.entryId !== entry.id || !judgeIds.has(s.judgeId) || (s.roundId ?? null) !== c.roundId) continue;
        const points = s.breakdown?.[c.criterionId];
        if (points === undefined) continue;
        sum += Math.round(points * 1000);
        n++;
      }
      return { sum, n };
    });
    if (!isWithdrawn(entry) && sums.some((x) => x.n < judgeIds.size)) complete = false;
    const scored = sums.filter((x) => x.n > 0);
    if (isWithdrawn(entry) || !scored.length) return { entryId: entry.id, name: entry.name, number, rank: null, total: null, withdrawn: isWithdrawn(entry) };
    // Σ sum/n over one common denominator, so the total rounds half up exactly.
    const lcm = scored.reduce((l, x) => (l * x.n) / gcd(l, x.n), 1);
    const numerator = scored.reduce((t, x) => t + x.sum * (lcm / x.n), 0);
    const total = Math.round((numerator * 10 ** places) / (lcm * 1000)) / 10 ** places;
    return { entryId: entry.id, name: entry.name, number, rank: null as number | null, total: total as number | null, withdrawn: false };
  });
  rows.sort((a, b) => {
    if (a.withdrawn !== b.withdrawn) return a.withdrawn ? 1 : -1;
    if (a.total === null || b.total === null) return a.total === b.total ? a.number - b.number : a.total === null ? 1 : -1;
    return b.total - a.total || a.number - b.number;
  });
  rows.forEach((row, i) => {
    if (row.total === null) return;
    const prev = rows[i - 1];
    row.rank = prev && prev.total === row.total ? prev.rank : i + 1;
  });
  return {
    id: award.id,
    name: award.name,
    criteria: counted.map((c) => c.label),
    max: counted.reduce((m, c) => m + c.max, 0),
    complete,
    rows: rows.map((r) => ({ entryId: r.entryId, name: r.name, number: r.number, rank: r.rank, total: r.total })),
  };
}

/** Every award's standing that still counts a criterion the event has. */
export function awardStandings(board: Board): AwardStanding[] {
  return board.activity.specialAwards.map((a) => awardStanding(board, a)).filter((s) => s.criteria.length > 0);
}

/** An award's top three (rank 1 to 3, ties included), highlighted wherever its standing shows. */
export const onPodium = (rank: number | null) => rank !== null && rank <= 3;

/** A tie in a special award: the award, the place its entries share, and the entries (by number). */
export type AwardTie = { awardId: string; award: string; criteria: string[]; rank: number; key: string; entryIds: string[] };

/**
 * The ties in every special award, each award's highest place first. In the deliberation every one is broken before the
 * judges sign, as the ranking's are: by a judge correcting their points on the award's criteria for a tied entry.
 * Needs the points behind each score (withBreakdowns).
 */
export function awardTies(board: Board): AwardTie[] {
  return awardStandings(board).flatMap((standing) => {
    const byRank = new Map<number, string[]>();
    for (const row of standing.rows) if (row.rank !== null) byRank.set(row.rank, [...(byRank.get(row.rank) ?? []), row.entryId]);
    return [...byRank]
      .filter(([, ids]) => ids.length > 1)
      .sort(([a], [b]) => a - b)
      .map(([rank, entryIds]) => ({ awardId: standing.id, award: standing.name, criteria: standing.criteria, rank, key: `${standing.id}:${tieKey(entryIds)}`, entryIds }));
  });
}

/** A total as the results show it: to their decimal places. */
export const awardTotalText = (total: number | null, places: number) => (total === null ? "—" : total.toFixed(places));
