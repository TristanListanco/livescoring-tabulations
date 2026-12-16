import { combinedBoard } from "./event-parts";
import { eventDeductions, isWithdrawn, rankEntries, shownDivisor } from "./scoring";
import type { Activity, Board } from "./types";

/**
 * An overall (migration 056): several events, its quests, each with its own entries and judges and a weight, and the
 * teams their entries represent. A team's total is each quest's result for its entry, as a share of the quest's
 * scale, times the quest's weight: 85% in a 35% quest is 29.75. Pure, for the pages and the PDF alike.
 */
export type Team = { id: string; name: string };
export type Quest = { board: Board; weight: number };
export type OverallRow = { team: Team; rank: number | null; points: Map<string, number>; total: number };

/** A quest's results are final once its session has ended, signed off too when it was deliberated. */
export const questFinal = (activity: Pick<Activity, "sessionState" | "liveScoring" | "signedOffAt">) =>
  activity.sessionState === "ended" && (activity.liveScoring || activity.signedOffAt !== null);

/**
 * The teams ranked on their totals. A quest counts for a team once its entry's average is in from every judge, as the
 * quest's own results give it (in parts, its total; deductions taken off). A team with no entry in a quest, a withdrawn
 * one or one still being scored gets nothing for it. Equal totals share a rank; a team with no points has none.
 */
export function overallStandings(quests: Quest[], teams: Team[]): { rows: OverallRow[]; finalCount: number; final: boolean } {
  const points = new Map(teams.map((t) => [t.id, new Map<string, number>()]));
  for (const { board, weight } of quests) {
    const ranked = combinedBoard(board);
    const scale = ranked.activity.max / shownDivisor(ranked.activity);
    for (const row of rankEntries(ranked.entries, ranked.judges, ranked.scores, ranked.activity, eventDeductions(ranked))) {
      const mine = row.entry.teamId ? points.get(row.entry.teamId) : undefined;
      if (!mine || row.average === null || isWithdrawn(row.entry) || row.count < ranked.judges.length || scale <= 0) continue;
      mine.set(board.activity.id, (weight * row.average) / scale);
    }
  }
  // Rounded past any decimals shown, so the same results always come to the same total.
  const total = (of: Map<string, number>) => Math.round([...of.values()].reduce((n, p) => n + p, 0) * 1e6) / 1e6;
  const rows: OverallRow[] = teams
    .map((team) => ({ team, rank: null, points: points.get(team.id)!, total: total(points.get(team.id)!) }))
    .sort((a, b) => b.total - a.total);
  rows.forEach((row, i) => {
    if (row.points.size === 0) return;
    row.rank = i > 0 && rows[i - 1].total === row.total ? rows[i - 1].rank : i + 1;
  });
  const finalCount = quests.filter((q) => questFinal(q.board.activity)).length;
  return { rows, finalCount, final: quests.length > 0 && finalCount === quests.length };
}
