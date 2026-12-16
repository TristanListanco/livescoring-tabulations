import { describe, expect, it } from "vitest";
import { combinedBoard, eventParts, hasEventParts, ownJudges, partGap, partPoints, judgeTotals, partProgress, partsAddUp, partsContainer } from "./event-parts";
import { ledScene, wallBoard } from "./led";
import { candidateMarks, judgesFor, partFor, partWeights, standingsBy } from "./pageant";
import { rankEntries, withheldScores } from "./scoring";
import { activityFixture, roundFixture } from "./test-fixtures";
import type { Board, Score } from "./types";

const judge = (id: string) => ({ id, name: id, firstName: id, lastName: "X", photoUrl: null, position: 0, isChair: false, panel: "all" as const });
const entry = (id: string, position: number) => ({ id, name: id, photoUrl: null, position });
const score = (entryId: string, judgeId: string, roundId: string, value: number): Score => ({ entryId, judgeId, roundId, value });

// Presentation counts for 80 (scored out of 10), Other matter for 20 (scored out of 100, as criteria are).
const container = roundFixture({ id: "parts", segment: "preliminary", candidateOrder: true });
const presentation = roundFixture({ id: "presentation", segment: "preliminary", parentId: "parts", weight: 80, max: 10 });
const other = roundFixture({ id: "other", segment: "preliminary", parentId: "parts", weight: 20, position: 1, min: 0, max: 100 });
const board = (scores: Score[]): Board => ({
  activity: activityFixture({ min: 0, max: 100, liveScoring: true }),
  judges: [judge("j1"), judge("j2")],
  entries: [entry("A", 0), entry("B", 1)],
  scores,
  rounds: [container, presentation, other],
});

describe("an event judged in parts", () => {
  it("knows its parts and what holds them; an event judged as a whole has none", () => {
    expect(hasEventParts(board([]))).toBe(true);
    expect(eventParts(board([])).map((p) => p.id)).toEqual(["presentation", "other"]);
    expect(partsContainer(board([]))?.id).toBe("parts");
    expect(hasEventParts({ ...board([]), rounds: [] })).toBe(false);
  });

  it("scores each judge’s entry as their weighted total over every part, out of 100", () => {
    const combined = combinedBoard(board([score("A", "j1", "presentation", 9), score("A", "j1", "other", 50)]));
    // 80 × 9/10 + 20 × 50/100 = 72 + 10.
    expect(combined.scores).toEqual([{ entryId: "A", judgeId: "j1", value: 82, roundId: null }]);
    expect(combined.activity).toMatchObject({ scoringMode: "simple", min: 0, max: 100 });
  });

  it("counts a judge for an entry only once they’ve scored every part", () => {
    expect(combinedBoard(board([score("A", "j1", "presentation", 9)])).scores).toEqual([]);
  });

  it("is worked out once: the combined board has no parts left to combine", () => {
    const once = combinedBoard(board([score("A", "j1", "presentation", 9), score("A", "j1", "other", 50)]));
    expect(combinedBoard(once)).toEqual(once);
  });

  it("ranks as the parts’ weighted averages do", () => {
    const all = [
      ...["j1", "j2"].flatMap((j, k) => [score("A", j, "presentation", 8 + k), score("A", j, "other", 60)]),
      ...["j1", "j2"].flatMap((j, k) => [score("B", j, "presentation", 9), score("B", j, "other", 30 + 10 * k)]),
    ];
    const b = board(all);
    const combined = combinedBoard(b);
    const ranked = rankEntries(combined.entries, combined.judges, combined.scores, combined.activity).map((r) => [r.entry.id, r.average]);
    const { rows } = standingsBy(b, b.entries, partWeights(b.rounds, container));
    expect(ranked.map(([id]) => id)).toEqual(rows.map((r) => r.entry.id));
    // A: 80 × 8.5/10 + 20 × 0.6 = 80; B: 80 × 0.9 + 20 × 0.35 = 79.
    expect(ranked).toEqual([
      ["A", 80],
      ["B", 79],
    ]);
  });

  it("marks a judge as having scored, while scores are held, once every part is in", () => {
    const held = { ...board([]), scored: [{ entryId: "A", judgeId: "j1", roundId: "presentation" }, { entryId: "A", judgeId: "j1", roundId: "other" }, { entryId: "B", judgeId: "j1", roundId: "other" }] };
    expect(combinedBoard(held).scored).toEqual([{ entryId: "A", judgeId: "j1", roundId: null }]);
  });
});

describe("an event judged in three parts, each scored its own way", () => {
  // A counts for 60, by criteria out of 100; B and C for 20 each, simple from 1 to 10.
  const a = roundFixture({
    id: "a",
    segment: "preliminary",
    parentId: "parts",
    weight: 60,
    scoringMode: "criteria",
    min: 0,
    max: 100,
    criteria: [
      { id: "content", name: "Content", max: 60 },
      { id: "delivery", name: "Delivery", max: 40 },
    ],
  });
  const b = roundFixture({ id: "b", segment: "preliminary", parentId: "parts", weight: 20, position: 1 });
  const c = roundFixture({ id: "c", segment: "preliminary", parentId: "parts", weight: 20, position: 2 });
  const three = (scores: Score[]): Board => ({ ...board(scores), judges: [judge("j1"), judge("j2"), judge("j3")], rounds: [container, a, b, c] });
  const scores = [
    ...[["j1", 80, 8, 7], ["j2", 90, 9, 10]].flatMap(([j, x, y, z]) => [score("A", j as string, "a", x as number), score("A", j as string, "b", y as number), score("A", j as string, "c", z as number)]),
    ...[["j1", 77, 7, 9], ["j2", 78, 8, 9]].flatMap(([j, x, y, z]) => [score("B", j as string, "a", x as number), score("B", j as string, "b", y as number), score("B", j as string, "c", z as number)]),
    // j3 has scored A on its first part only: counted in neither its parts nor its total yet.
    score("A", "j3", "a", 100),
  ];

  it("shows each part’s points of its share, adding up to the total over every part", () => {
    const { weights, rows } = partPoints(three(scores))!;
    expect(weights.map((w) => [w.round.id, w.weight])).toEqual([
      ["a", 60],
      ["b", 20],
      ["c", 20],
    ]);
    const points = (id: string) => [...rows.find((r) => r.entry.id === id)!.points.values()];
    // A: 60 × 85% = 51, 20 × 85% = 17, 20 × 85% = 17. B: 60 × 77.5% = 46.5, 20 × 75% = 15, 20 × 90% = 18.
    expect(points("A")).toEqual([51, 17, 17]);
    expect(points("B")).toEqual([46.5, 15, 18]);
    expect(rows.map((r) => [r.entry.id, r.total])).toEqual([
      ["A", 85],
      ["B", 79.5],
    ]);
    // The ranking's own totals, over each judge's total, agree.
    const combined = combinedBoard(three(scores));
    expect(rankEntries(combined.entries, combined.judges, combined.scores, combined.activity).map((r) => [r.entry.id, r.average])).toEqual([
      ["A", 85],
      ["B", 79.5],
    ]);
  });

  it("fills in an entry’s parts as they’re scored, with no total or rank until a judge has scored it on every part", () => {
    // B scored on its first part only, by j1 and j2: 60 × 77.5% = 46.5, the others still empty.
    const firstPart = scores.filter((s) => s.entryId === "A" || s.roundId === "a");
    const { rows } = partPoints(three(firstPart))!;
    const b = rows.find((r) => r.entry.id === "B")!;
    expect([...b.points.values()]).toEqual([46.5, null, null]);
    expect([b.total, b.rank]).toEqual([null, null]);
    // A has totals from j1 and j2, so its parts count them alone, not j3's first part.
    expect([...rows.find((r) => r.entry.id === "A")!.points.values()]).toEqual([51, 17, 17]);
  });

  it("gives each judge’s own points on each part and their total, in running order, for their score sheets", () => {
    const { weights, byJudge } = judgeTotals(three(scores))!;
    expect(weights.map((w) => w.round.id)).toEqual(["a", "b", "c"]);
    const of = (j: string) => byJudge.get(j)!.map((r) => [r.entry.id, [...r.points.values()], r.total]);
    // j1: A 60 × 80% = 48, 20 × 80% = 16, 20 × 70% = 14 (78); B 46.2, 14 and 18 (78.2).
    expect(of("j1")).toEqual([
      ["A", [48, 16, 14], 78],
      ["B", [46.2, 14, 18], 78.2],
    ]);
    // j3 scored A on its first part only: that part's points, and no total.
    expect(of("j3")).toEqual([
      ["A", [60, null, null], null],
      ["B", [null, null, null], null],
    ]);
    // Each judge's total is their column in the results.
    const combined = combinedBoard(three(scores));
    expect(combined.scores.find((s) => s.entryId === "B" && s.judgeId === "j1")!.value).toBe(78.2);
  });

  it("ranks and totals as the results do, in their order", () => {
    const { rows } = partPoints(three(scores))!;
    const combined = combinedBoard(three(scores));
    const ranked = rankEntries(combined.entries, combined.judges, combined.scores, combined.activity);
    expect(rows.map((r) => [r.entry.id, r.total, r.rank])).toEqual(ranked.map((r) => [r.entry.id, r.average, r.rank]));
  });

  it("knows when a row’s parts, each rounded on its own, don’t add up to its total as shown", () => {
    const { rows } = partPoints(three(scores))!;
    expect(partsAddUp(rows, 2)).toBe(true);
    const off = { ...rows[0], points: new Map([["a", 52], ["b", 17], ["c", 17]]) };
    expect(partsAddUp([off, rows[1]], 0)).toBe(false);
  });

  it("counts each part’s score as it comes in, held back or not", () => {
    // 3 judges × 2 entries × 3 parts; j1 and j2 have scored everything, j3 one part.
    expect(partProgress(three(scores))).toEqual({ submitted: 13, possible: 18 });
    expect(partProgress(withheldScores(three(scores)))).toEqual({ submitted: 13, possible: 18 });
    expect(partProgress({ ...board([]), rounds: [] })).toBeNull();
  });

  it("is nothing for an event judged as a whole", () => {
    expect(partPoints({ ...board([]), rounds: [] })).toBeNull();
  });
});

describe("an event judged in parts on the LED wall", () => {
  it("entry by entry, shows each judge’s total once they’ve scored every part, and the average once all have", () => {
    const shown = { ...board([score("A", "j1", "presentation", 9), score("A", "j1", "other", 50), score("A", "j2", "presentation", 7)]) };
    const onAir = { ...shown, activity: { ...shown.activity, currentRoundId: "parts", currentEntryId: "A", ledEntryId: "A" } };
    const scene = ledScene(wallBoard(onAir).board);
    expect(scene.kind).toBe("entry");
    if (scene.kind !== "entry") return;
    // j1: 72 + 10. j2 has scored Presentation only, so isn't in yet.
    expect(scene.tiles.map((t) => [t.judge.id, t.state, t.value])).toEqual([
      ["j1", "shown", 82],
      ["j2", "waiting", null],
    ]);
    expect(scene.average).toMatchObject({ state: "running", value: 82 });
  });

  it("part by part, shows the part on judges’ screens", () => {
    const byPart = { ...board([score("A", "j1", "presentation", 9)]), rounds: [{ ...container, candidateOrder: false }, presentation, other] };
    const onAir = { ...byPart, activity: { ...byPart.activity, currentRoundId: "presentation", currentEntryId: "A", ledEntryId: "A" } };
    const { board: wall, round } = wallBoard(onAir);
    expect(round?.name).toBe(presentation.name);
    const scene = ledScene(wall);
    expect(scene.kind === "entry" && scene.tiles[0].value).toBe(9);
  });
});

describe("an event whose parts have their own judges", () => {
  // j1 and j2 judge Presentation, j3 Other matter.
  const panels = (scores: Score[]): Board => ({
    ...board(scores),
    judges: [
      { ...judge("j1"), parts: ["presentation"] },
      { ...judge("j2"), parts: ["presentation"] },
      { ...judge("j3"), parts: ["other"] },
    ],
  });
  const allIn = [score("A", "j1", "presentation", 8), score("A", "j2", "presentation", 9), score("A", "j3", "other", 60)];

  it("knows it, and each part’s judges", () => {
    expect(ownJudges(panels([]))).toBe(true);
    expect(ownJudges(board([]))).toBe(false);
    expect(judgesFor(panels([]), presentation).map((j) => j.id)).toEqual(["j1", "j2"]);
    expect(judgesFor(panels([]), other).map((j) => j.id)).toEqual(["j3"]);
    // The container is everyone's.
    expect(judgesFor(panels([]), container)).toHaveLength(3);
    expect(partGap(panels([]))).toBeNull();
    expect(partGap({ ...panels([]), judges: panels([]).judges.slice(0, 2) })).toBe("Nobody judges other. Choose its judges on the Judges tab.");
  });

  it("totals each part’s average over its own judges, once every part’s judges are in, and every judge carries it", () => {
    // 80 × 8.5/10 + 20 × 60/100 = 68 + 12.
    const combined = combinedBoard(panels(allIn));
    expect(combined.scores).toEqual(["j1", "j2", "j3"].map((judgeId) => ({ entryId: "A", judgeId, value: 80, roundId: null })));
    expect(rankEntries(combined.entries, combined.judges, combined.scores, combined.activity)[0]).toMatchObject({ average: 80 });
    // Nothing until Other matter's judge is in too.
    expect(combinedBoard(panels(allIn.slice(0, 2))).scores).toEqual([]);
    // Held back, a mark for every judge at the same moment.
    const held = combinedBoard({ ...panels([]), scored: allIn.map(({ entryId, judgeId, roundId }) => ({ entryId, judgeId, roundId: roundId ?? null })) });
    expect(held.scored).toHaveLength(3);
  });

  it("matches the usual total when every judge scores every part", () => {
    const everyPart = [...allIn, score("A", "j1", "other", 60), score("A", "j2", "other", 60), score("A", "j3", "presentation", 8.5)];
    const usual = combinedBoard({ ...board(everyPart), judges: ["j1", "j2", "j3"].map(judge) });
    const average = (b: Board) => rankEntries(b.entries, b.judges, b.scores, b.activity)[0].average;
    expect(average(usual)).toBeCloseTo(average(combinedBoard(panels(allIn)))!, 6);
  });

  it("counts each judge’s scores on their own parts", () => {
    expect(partProgress(panels(allIn))).toEqual({ submitted: 3, possible: 6 });
    expect(judgeTotals(panels(allIn))).toBeNull();
    // j1 is done with A after one part, j3 too; candidate by candidate, j1's next part is theirs.
    const marks = candidateMarks(panels(allIn.slice(0, 1).concat(allIn.slice(2))), container);
    expect(marks.map((m) => m.judgeId).sort()).toEqual(["j1", "j3"]);
    const onScreen = { ...panels([]), activity: { ...panels([]).activity, currentEntryId: "A" } };
    expect(partFor(onScreen, container, "j3").id).toBe("other");
  });
});
