import { describe, expect, it } from "vitest";
import { combinedBoard, eventParts, hasEventParts, partsContainer } from "./event-parts";
import { ledScene, wallBoard } from "./led";
import { partWeights, standingsBy } from "./pageant";
import { rankEntries } from "./scoring";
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

  it("scores each judge's entry as their weighted total over every part, out of 100", () => {
    const combined = combinedBoard(board([score("A", "j1", "presentation", 9), score("A", "j1", "other", 50)]));
    // 80 × 9/10 + 20 × 50/100 = 72 + 10.
    expect(combined.scores).toEqual([{ entryId: "A", judgeId: "j1", value: 82, roundId: null }]);
    expect(combined.activity).toMatchObject({ scoringMode: "simple", min: 0, max: 100 });
  });

  it("counts a judge for an entry only once they've scored every part", () => {
    expect(combinedBoard(board([score("A", "j1", "presentation", 9)])).scores).toEqual([]);
  });

  it("is worked out once: the combined board has no parts left to combine", () => {
    const once = combinedBoard(board([score("A", "j1", "presentation", 9), score("A", "j1", "other", 50)]));
    expect(combinedBoard(once)).toEqual(once);
  });

  it("ranks as the parts' weighted averages do", () => {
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

describe("an event judged in parts on the LED wall", () => {
  it("entry by entry, shows each judge's total once they've scored every part, and the average once all have", () => {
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

  it("part by part, shows the part on judges' screens", () => {
    const byPart = { ...board([score("A", "j1", "presentation", 9)]), rounds: [{ ...container, candidateOrder: false }, presentation, other] };
    const onAir = { ...byPart, activity: { ...byPart.activity, currentRoundId: "presentation", currentEntryId: "A", ledEntryId: "A" } };
    const { board: wall, round } = wallBoard(onAir);
    expect(round?.name).toBe(presentation.name);
    const scene = ledScene(wall);
    expect(scene.kind === "entry" && scene.tiles[0].value).toBe(9);
  });
});
