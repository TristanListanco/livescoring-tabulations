import { describe, expect, it } from "vitest";
import { awardOptions, awardStanding, awardTies, checkAwards, parseAwards } from "./awards";
import { activityFixture, roundFixture } from "./test-fixtures";
import type { Board, Score } from "./types";

const judge = (id: string) => ({ id, name: id, firstName: id, lastName: "X", photoUrl: null, position: 0, isChair: false, panel: "all" as const });
const entry = (id: string, position: number, withdrawnAt: string | null = null) => ({ id, name: id, photoUrl: null, position, withdrawnAt });
const points = (entryId: string, judgeId: string, roundId: string, breakdown: Record<string, number>): Score => ({
  entryId,
  judgeId,
  roundId,
  value: Object.values(breakdown).reduce((a, b) => a + b, 0),
  breakdown,
});

// In parts: Presentation by criteria (Content 30, Delivery 50), Other matter by criteria (Visuals 20).
const presentation = roundFixture({
  id: "pres",
  name: "Presentation",
  segment: "preliminary",
  parentId: "parts",
  weight: 80,
  scoringMode: "criteria",
  criteria: [
    { id: "content", name: "Content", max: 30 },
    { id: "delivery", name: "Delivery", max: 50 },
  ],
  min: 0,
  max: 100,
});
const other = roundFixture({ id: "other", name: "Other matter", segment: "preliminary", parentId: "parts", weight: 20, position: 1, scoringMode: "criteria", criteria: [{ id: "visuals", name: "Visuals", max: 20 }], min: 0, max: 100 });
const board = (scores: Score[], extra: Partial<Board> = {}): Board => ({
  activity: activityFixture({ min: 0, max: 100, resultDecimals: 2 }),
  judges: [judge("j1"), judge("j2")],
  entries: [entry("A", 0), entry("B", 1), entry("C", 2)],
  scores,
  rounds: [roundFixture({ id: "parts", segment: "preliminary", candidateOrder: true }), presentation, other],
  ...extra,
});
const award = { id: "best", name: "Best in Content and Visuals", criteria: [{ roundId: "pres", criterionId: "content" }, { roundId: "other", criterionId: "visuals" }] };

describe("special awards", () => {
  it("offer every criterion of every part, named by its part", () => {
    expect(awardOptions(board([])).map((o) => [o.label, o.max])).toEqual([
      ["Presentation · Content", 30],
      ["Presentation · Delivery", 50],
      ["Other matter · Visuals", 20],
    ]);
  });

  it("add up each criterion's points averaged across the judges, and rank on that, ties sharing a rank", () => {
    const scores = [
      // A: Content (20 + 25) / 2 = 22.5, Visuals (10 + 15) / 2 = 12.5, so 35. Delivery doesn't count.
      points("A", "j1", "pres", { content: 20, delivery: 50 }),
      points("A", "j2", "pres", { content: 25, delivery: 10 }),
      points("A", "j1", "other", { visuals: 10 }),
      points("A", "j2", "other", { visuals: 15 }),
      // B: 30 + 5 = 35, level with A.
      points("B", "j1", "pres", { content: 30, delivery: 0 }),
      points("B", "j2", "pres", { content: 30, delivery: 0 }),
      points("B", "j1", "other", { visuals: 5 }),
      points("B", "j2", "other", { visuals: 5 }),
      // C: 10 + 20 = 30.
      points("C", "j1", "pres", { content: 10, delivery: 50 }),
      points("C", "j2", "pres", { content: 10, delivery: 50 }),
      points("C", "j1", "other", { visuals: 20 }),
      points("C", "j2", "other", { visuals: 20 }),
    ];
    const standing = awardStanding(board(scores), award);
    expect(standing.max).toBe(50);
    expect(standing.complete).toBe(true);
    expect(standing.rows.map((r) => [r.entryId, r.rank, r.total])).toEqual([
      ["A", 1, 35],
      ["B", 1, 35],
      ["C", 3, 30],
    ]);
  });

  it("rounds once, half up, to the results' places, and says when points are still to come", () => {
    // Content 20 and 21 average 20.5, with a third judge's 21 pending: 20.5 + 0 Visuals so far. Not complete.
    const standing = awardStanding(
      board([points("A", "j1", "pres", { content: 20, delivery: 0 }), points("A", "j2", "pres", { content: 21, delivery: 0 })], {
        activity: activityFixture({ min: 0, max: 100, resultDecimals: 0 }),
      }),
      award,
    );
    expect(standing.complete).toBe(false);
    expect(standing.rows[0]).toMatchObject({ entryId: "A", rank: 1, total: 21 });
    // Unscored entries go last, unranked.
    expect(standing.rows.slice(1).map((r) => [r.entryId, r.rank, r.total])).toEqual([
      ["B", null, null],
      ["C", null, null],
    ]);
  });

  it("list each shared place as a tie to break, never an entry with no points", () => {
    const level = [
      // A and B both 25 on Content and Visuals; C has no points yet, D none at all.
      points("A", "j1", "pres", { content: 20, delivery: 0 }),
      points("A", "j1", "other", { visuals: 5 }),
      points("B", "j1", "pres", { content: 15, delivery: 0 }),
      points("B", "j1", "other", { visuals: 10 }),
    ];
    const awarded = (scores: Score[]) => board(scores, { activity: activityFixture({ min: 0, max: 100, resultDecimals: 2, specialAwards: [award] }), judges: [judge("j1")] });
    expect(awardTies(awarded(level))).toEqual([{ awardId: "best", award: award.name, criteria: ["Presentation · Content", "Other matter · Visuals"], rank: 1, key: "best:A,B", entryIds: ["A", "B"] }]);
    // B's Visuals corrected to 11: no tie left.
    expect(awardTies(awarded([...level.slice(0, 3), points("B", "j1", "other", { visuals: 11 })]))).toEqual([]);
  });

  it("leave a withdrawn entry unranked", () => {
    const scores = [points("A", "j1", "pres", { content: 30, delivery: 0 }), points("B", "j1", "pres", { content: 10, delivery: 0 })];
    const standing = awardStanding(board(scores, { entries: [entry("A", 0, "2026-12-01T00:00:00Z"), entry("B", 1), entry("C", 2)] }), award);
    expect(standing.rows.map((r) => [r.entryId, r.rank])).toEqual([
      ["B", 1],
      ["C", null],
      ["A", null],
    ]);
  });

  it("are checked against the criteria the event has", () => {
    const b = board([]);
    const id = () => "new";
    expect(checkAwards([{ name: "Best", criteria: [{ roundId: "pres", criterionId: "content" }] }], b, id)).toEqual({
      ok: true,
      awards: [{ id: "new", name: "Best", criteria: [{ roundId: "pres", criterionId: "content" }] }],
    });
    expect(checkAwards([{ name: "Best", criteria: [{ roundId: "pres", criterionId: "nope" }] }], b, id)).toMatchObject({ ok: false });
    expect(checkAwards([{ name: "Best", criteria: [] }], b, id)).toEqual({ ok: false, error: "Tick the criteria Best counts." });
    expect(checkAwards([{ name: " ", criteria: [] }], b, id)).toEqual({ ok: false, error: "Name award 1." });
    expect(checkAwards([award, { ...award, id: "x" }], b, id)).toMatchObject({ ok: false });
    // Stored awards read back as they were; unreadable ones are left out.
    expect(parseAwards([award, { name: "No id" }, "nonsense"])).toEqual([award]);
  });
});
