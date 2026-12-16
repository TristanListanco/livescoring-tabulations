import { describe, expect, it } from "vitest";
import { overallStandings, questFinal, type Team } from "./overall";
import { activityFixture, roundFixture } from "./test-fixtures";
import type { Activity, Board, Deduction, Entry, Score } from "./types";

const judge = (id: string) => ({ id, name: id, firstName: id, lastName: "X", photoUrl: null, position: 0, isChair: false, panel: "all" as const });
const entry = (id: string, teamId: string | null, extra: Partial<Entry> = {}): Entry => ({ id, name: id, photoUrl: null, position: 0, teamId, ...extra });
const score = (entryId: string, judgeId: string, value: number, roundId: string | null = null): Score => ({ entryId, judgeId, value, roundId });
const teams: Team[] = [
  { id: "A", name: "Team A" },
  { id: "B", name: "Team B" },
  { id: "C", name: "Team C" },
];
const ended: Partial<Activity> = { sessionState: "ended", liveScoring: true };

// Ink Star, 1 to 10, two judges: Team A's entry 8.5, Team B's 7.
const ink = (extra: Partial<Board> = {}): Board => ({
  activity: activityFixture({ id: "ink", ...ended }),
  judges: [judge("j1"), judge("j2")],
  entries: [entry("ana", "A"), entry("ben", "B")],
  scores: [score("ana", "j1", 8), score("ana", "j2", 9), score("ben", "j1", 7), score("ben", "j2", 7)],
  rounds: [],
  ...extra,
});
// Stage Star, 0 to 100, its own judge: Team B's entry 90, Team A's 60.
const stage = (extra: Partial<Board> = {}): Board => ({
  activity: activityFixture({ id: "stage", min: 0, max: 100, ...ended }),
  judges: [judge("k1")],
  entries: [entry("cora", "B"), entry("dan", "A")],
  scores: [score("cora", "k1", 90), score("dan", "k1", 60)],
  rounds: [],
  ...extra,
});
const totals = (rows: ReturnType<typeof overallStandings>["rows"]) => rows.map((r) => [r.team.id, r.rank, Math.round(r.total * 100) / 100]);

describe("an overall across quests", () => {
  it("gives each team its quest results as a share of the scale, times each quest's weight", () => {
    const { rows, final, finalCount } = overallStandings(
      [
        { board: ink(), weight: 60 },
        { board: stage(), weight: 40 },
      ],
      teams,
    );
    // A: 60 × 0.85 + 40 × 0.6 = 51 + 24; B: 60 × 0.7 + 40 × 0.9 = 42 + 36. C has no entry anywhere: no rank.
    expect(totals(rows)).toEqual([
      ["B", 1, 78],
      ["A", 2, 75],
      ["C", null, 0],
    ]);
    expect(rows[0].points.get("ink")).toBeCloseTo(42, 6);
    expect(rows[0].points.get("stage")).toBeCloseTo(36, 6);
    expect([final, finalCount]).toEqual([true, 2]);
  });

  it("gives nothing for a quest where the team's entry is withdrawn, still being scored, or missing", () => {
    const withdrawn = ink({ entries: [entry("ana", "A", { withdrawnAt: "2026-12-16T00:00:00Z" }), entry("ben", "B")] });
    expect(totals(overallStandings([{ board: withdrawn, weight: 60 }], teams).rows)[1]).toEqual(["A", null, 0]);
    const partway = ink({ scores: [score("ana", "j1", 8), score("ben", "j1", 7), score("ben", "j2", 7)] });
    expect(overallStandings([{ board: partway, weight: 60 }], teams).rows.find((r) => r.team.id === "A")!.points.size).toBe(0);
  });

  it("takes deductions off, and counts an event in parts by its total out of 100", () => {
    const deducted: Deduction[] = [{ id: "d", entryId: "ana", points: 1, reason: "Overtime", createdAt: "", perJudge: true }];
    // Ana loses a point from each judge: 7.5 of 10.
    expect(overallStandings([{ board: ink({ deductions: deducted }), weight: 60 }], teams).rows.find((r) => r.team.id === "A")!.total).toBe(45);

    const container = roundFixture({ id: "parts", segment: "preliminary", candidateOrder: true });
    const one = roundFixture({ id: "one", segment: "preliminary", parentId: "parts", weight: 80, max: 10 });
    const two = roundFixture({ id: "two", segment: "preliminary", parentId: "parts", weight: 20, position: 1, min: 0, max: 100 });
    const parted: Board = {
      activity: activityFixture({ id: "parted", min: 0, max: 100, ...ended }),
      judges: [judge("j1")],
      entries: [entry("ana", "A")],
      scores: [score("ana", "j1", 9, "one"), score("ana", "j1", 50, "two")],
      rounds: [container, one, two],
    };
    // 80 × 0.9 + 20 × 0.5 = 82 of 100, at 50%: 41.
    expect(overallStandings([{ board: parted, weight: 50 }], teams).rows[0]).toMatchObject({ total: 41, rank: 1 });
  });

  it("shares a rank between equal totals", () => {
    const even = stage({ scores: [score("cora", "k1", 70), score("dan", "k1", 70)] });
    expect(totals(overallStandings([{ board: even, weight: 100 }], teams).rows).slice(0, 2)).toEqual([
      ["A", 1, 70],
      ["B", 1, 70],
    ]);
  });

  it("is provisional until every quest is final", () => {
    const live = ink({ activity: activityFixture({ id: "ink", sessionState: "live", liveScoring: true }) });
    expect(overallStandings([{ board: live, weight: 60 }, { board: stage(), weight: 40 }], teams)).toMatchObject({ final: false, finalCount: 1 });
    // Deliberated: final once signed off, not just ended.
    expect(questFinal({ sessionState: "ended", liveScoring: false, signedOffAt: null })).toBe(false);
    expect(questFinal({ sessionState: "ended", liveScoring: false, signedOffAt: "2026-12-16T00:00:00Z" })).toBe(true);
  });
});
