import { describe, expect, it } from "vitest";
import {
  basisWeights,
  byCandidate,
  candidateMarks,
  chairPicks,
  cutChair,
  stillToScore,
  tapPick,
  placeChange,
  placesSwapped,
  nextUp,
  partFor,
  screenOrder,
  clock,
  cutPlan,
  cutResult,
  deductionsOpen,
  deductionTotals,
  judgesFor,
  judgesForRounds,
  judgingOrder,
  onPanel,
  partWeights,
  placeTitle,
  preliminaryComplete,
  preliminaryEndGap,
  programOrder,
  publicRounds,
  roundLabel,
  segmentScores,
  roundPool,
  roundAtOwnPace,
  roundDeliberating,
  roundDeliberationGap,
  roundProgress,
  roundReleased,
  awaitingSignoff,
  deliberatingRound,
  segmentClosed,
  showingBoard,
  standings,
  standingsBy,
  timerPhase,
  warningSeconds,
} from "./pageant";
import { atOwnPace } from "./judging";
import { activityFixture, roundFixture } from "./test-fixtures";
import { PRELIMINARY, type Board, type Deduction, type Round, type Score } from "./types";

const entry = (id: string, position: number) => ({ id, name: id, photoUrl: null, position });
const judge = (id: string) => ({ id, name: id, firstName: id, lastName: "X", photoUrl: null, position: 0, isChair: false, panel: "all" as const });

const interview = roundFixture({ id: "interview", segment: "preliminary", position: 0, weight: 60 });
const costume = roundFixture({ id: "costume", segment: "preliminary", position: 1, weight: 40 });
const swim = roundFixture({ id: "swim", segment: "proper", position: 2, weight: 50, cutSize: 3, cutBasis: [PRELIMINARY, "swim"] });
const qa = roundFixture({ id: "qa", segment: "proper", position: 3, weight: 50, min: 0, max: 100, decimals: 0, cutSize: 2, cutBasis: ["qa"] });

/** Both judges give the same score, so a candidate's average is that score. */
function both(roundId: string, scores: Record<string, number>): Score[] {
  return Object.entries(scores).flatMap(([entryId, value]) => ["j1", "j2"].map((judgeId) => ({ entryId, judgeId, value, roundId })));
}

function pageant(rounds: Round[], scores: Score[], currentRoundId: string | null = null): Board {
  return {
    activity: activityFixture({ kind: "pageant", preliminaryWeight: 30, currentRoundId, currentEntryId: "A" }),
    judges: [judge("j1"), judge("j2")],
    entries: ["A", "B", "C", "D", "E"].map(entry),
    scores,
    rounds,
  };
}

const prelimAndSwim = [
  ...both("interview", { A: 9, B: 8, C: 10, D: 7, E: 9 }),
  ...both("costume", { A: 8, B: 8, C: 8, D: 8, E: 8 }),
  ...both("swim", { A: 9, B: 7, C: 9, D: 6, E: 8 }),
];

describe("pageant weights", () => {
  it("keeps the preliminary's share when it's counted with pageant proper", () => {
    const weights = basisWeights([interview, costume, swim, qa], 30, [PRELIMINARY, "swim"]);
    expect(weights.map((w) => [w.round.id, w.weight])).toEqual([
      ["interview", 18],
      ["costume", 12],
      ["swim", 70],
    ]);
  });

  it("gives the whole 100 to whichever side is counted alone", () => {
    expect(basisWeights([interview, costume, swim, qa], 30, [PRELIMINARY]).map((w) => w.weight)).toEqual([60, 40]);
    expect(basisWeights([interview, costume, swim, qa], 30, ["swim", "qa"]).map((w) => w.weight)).toEqual([50, 50]);
  });
});

describe("pageant flow", () => {
  it("judges everyone until a cut, then only those who went through, keeping their numbers", () => {
    const board = pageant([interview, costume, swim, qa], []);
    expect(roundPool(board, "swim").entries.map((e) => e.id)).toEqual(["A", "B", "C", "D", "E"]);
    // The Top 3 isn't confirmed yet, so Q&A can't start.
    expect(roundPool(board, "qa").blockedBy?.id).toBe("swim");

    const confirmed = pageant([interview, costume, { ...swim, cutEntryIds: ["C", "A", "E"] }, qa], []);
    const pool = roundPool(confirmed, "qa");
    expect(pool.blockedBy).toBeNull();
    expect(pool.entries.map((e) => [e.id, e.number])).toEqual([
      ["A", 1],
      ["C", 3],
      ["E", 5],
    ]);
  });

  it("shows judges and screens the sub-activity being judged, with its own rules and scores", () => {
    const board = pageant([interview, costume, { ...swim, cutEntryIds: ["C", "A", "E"] }, qa], [...prelimAndSwim, ...both("qa", { A: 90 })], "qa");
    const { board: showing, round } = showingBoard(board);
    expect(round?.id).toBe("qa");
    expect(showing.activity).toMatchObject({ min: 0, max: 100, decimals: 0 });
    expect(showing.entries.map((e) => e.id)).toEqual(["A", "C", "E"]);
    expect(showing.scores.every((s) => s.roundId === "qa")).toBe(true);

    const between = showingBoard(pageant([interview], [], null));
    expect(between.round).toBeNull();
    expect(between.board.entries).toEqual([]);
  });

  it("tracks each sub-activity's progress", () => {
    const board = pageant([interview, costume, swim, qa], prelimAndSwim);
    expect(roundProgress(board, interview)).toMatchObject({ submitted: 10, possible: 10, complete: true });
    expect(roundProgress(board, qa)).toMatchObject({ submitted: 0, possible: 10, complete: false });
  });
});

describe("cuts", () => {
  it("ranks the cut by its basis, as weighted percentages", () => {
    const board = pageant([interview, costume, swim, qa], prelimAndSwim);
    const { rows, complete } = standings(board, roundPool(board, "swim").entries, swim.cutBasis);
    expect(complete).toBe(true);
    expect(rows.map((r) => [r.entry.id, r.total, r.rank])).toEqual([
      ["C", 90.6, 1],
      ["A", 88.8, 2],
      ["E", 81.8, 3],
      ["B", 73, 4],
      ["D", 64.2, 5],
    ]);
    expect(rows[0].parts.get("interview")).toBe(100);

    const plan = cutPlan(board, swim);
    expect(plan).toMatchObject({ size: 3, final: false, ready: true, ties: [] });
    expect(cutResult(plan, [])).toEqual({ ok: true, entryIds: ["C", "A", "E"] });
  });

  it("waits for every score before the cut can be confirmed", () => {
    const board = pageant([interview, costume, swim, qa], prelimAndSwim.slice(0, -1));
    const plan = cutPlan(board, swim);
    expect(plan.ready).toBe(false);
    expect(cutResult(plan, []).ok).toBe(false);
  });

  it("asks the chair to choose who goes through a tie on the line", () => {
    const only = roundFixture({ id: "only", segment: "proper", cutSize: 2, cutBasis: ["only"] });
    const later = roundFixture({ id: "later", segment: "proper", position: 1, cutSize: 1, cutBasis: ["later"] });
    const board = pageant([interview, only, later], both("only", { A: 9, B: 9, C: 9, D: 5, E: 4 }));
    const plan = cutPlan(board, only);
    expect(plan.ties).toHaveLength(1);
    expect(plan.ties[0]).toMatchObject({ places: 2, onTheLine: true });
    expect(plan.ties[0].rows.map((r) => r.entry.id)).toEqual(["A", "B", "C"]);

    expect(cutResult(plan, [["C", "A"]])).toEqual({ ok: true, entryIds: ["C", "A"] });
    expect(cutResult(plan, [["C"]])).toEqual({ ok: false, error: "Choose 2 of the 3 tied candidates to go through." });
    expect(cutResult(plan, [["C", "D"]]).ok).toBe(false);
  });

  it("in the final cut, asks the chair to order a tie for a placement", () => {
    const final = roundFixture({ id: "final", segment: "proper", cutSize: 3, cutBasis: ["final"] });
    const board = pageant([interview, final], both("final", { A: 9, B: 9, C: 8, D: 5, E: 4 }));
    const plan = cutPlan(board, final);
    expect(plan.final).toBe(true);
    expect(plan.ties).toHaveLength(1);
    expect(plan.ties[0]).toMatchObject({ places: 2, onTheLine: false });
    expect(cutResult(plan, [["B", "A"]])).toEqual({ ok: true, entryIds: ["B", "A", "C"] });
    expect(cutResult(plan, [["B"]])).toEqual({ ok: false, error: "Put the 2 tied candidates in order." });
  });

  it("in the final cut, a tie on the line places those chosen in the order chosen", () => {
    const final = roundFixture({ id: "final", segment: "proper", cutSize: 3, cutBasis: ["final"] });
    const plan = cutPlan(pageant([interview, final], both("final", { A: 10, B: 9, C: 9, D: 9, E: 4 })), final);
    expect(plan.ties[0]).toMatchObject({ places: 2, onTheLine: true });
    // C then B: C is 1st runner-up, B 2nd, D doesn't place.
    expect(cutResult(plan, [["C", "B"]])).toEqual({ ok: true, entryIds: ["A", "C", "B"] });
    expect(cutResult(plan, [["C"]])).toEqual({ ok: false, error: "Choose the 2 of the 3 tied candidates who place, in the order they place." });
  });

  it("confirms in the chair's picks while they fit the ties as they stand", () => {
    const only = roundFixture({ id: "only", segment: "proper", cutSize: 2, cutBasis: ["only"] });
    const later = roundFixture({ id: "later", segment: "proper", position: 1, cutSize: 1, cutBasis: ["later"] });
    const plan = cutPlan(pageant([interview, only, later], both("only", { A: 9, B: 9, C: 9, D: 5, E: 4 })), only);
    expect(chairPicks(plan, null)).toBeNull();
    expect(chairPicks(plan, [{ key: "A,B,C", picks: ["C", "A"] }])).toEqual([["C", "A"]]);
    // Picked for a tie that's changed since (a corrected score), or too few: the chair is asked again.
    expect(chairPicks(plan, [{ key: "A,B", picks: ["B", "A"] }])).toBeNull();
    expect(chairPicks(plan, [{ key: "A,B,C", picks: ["C"] }])).toBeNull();
    // No tie: nothing to pick.
    expect(chairPicks({ ties: [] }, null)).toEqual([]);
    // A database without migration 048 keeps no picks: the organizer breaks the tie instead.
    expect(chairPicks(plan, undefined)).toBeNull();
    // The chair who picks is pageant proper's.
    const chairs = [{ ...judge("p"), isChair: true, panel: "preliminary" as const }, { ...judge("q"), isChair: true, panel: "proper" as const }];
    expect(cutChair({ judges: chairs }, only)?.id).toBe("q");
  });
});

describe("tapping a tied candidate", () => {
  const tie = (places: number, ids: string[]) => ({ places, candidates: ids.map((id) => ({ id })) });
  it("moves a single place, and takes a chosen one off", () => {
    expect(tapPick(tie(1, ["A", "B"]), ["A"], "B")).toEqual(["B"]);
    expect(tapPick(tie(1, ["A", "B"]), ["A"], "A")).toEqual([]);
  });
  it("fills the next place, and the last one when it's forced", () => {
    // Two tied for the win: the first tap decides both places.
    expect(tapPick(tie(2, ["A", "B"]), [], "B")).toEqual(["B", "A"]);
    // Three for three places: the second tap decides the third.
    expect(tapPick(tie(3, ["A", "B", "C"]), ["C"], "A")).toEqual(["C", "A", "B"]);
    // Two places for three: nothing is forced.
    expect(tapPick(tie(2, ["A", "B", "C"]), ["C"], "A")).toEqual(["C", "A"]);
  });
  it("lets a place be taken off to reorder, without putting it straight back", () => {
    expect(tapPick(tie(2, ["A", "B"]), ["B", "A"], "A")).toEqual(["B"]);
  });
  it("goes nowhere once every place is filled", () => {
    expect(tapPick(tie(2, ["A", "B", "C"]), ["C", "A"], "B")).toBeNull();
  });
});

describe("saying what a tap did to the places", () => {
  const name = (id: string) => `No. ${id}`;
  const runnersUp = { place: 2 };
  it("names the place taken, the Winner as such", () => {
    expect(placeChange(runnersUp, [], ["3"], name, "3")).toBe("No. 3 is 1st Runner-up.");
    expect(placeChange({ place: 1 }, [], ["3"], name, "3")).toBe("No. 3 is the Winner.");
  });
  it("says when the last place fills itself", () => {
    expect(placeChange(runnersUp, ["3"], ["3", "1", "2"], name, "1")).toBe("No. 1 is 2nd Runner-up. No. 2 takes the last place, 3rd Runner-up.");
  });
  it("says who moves up when a place is taken off", () => {
    expect(placeChange(runnersUp, ["3", "2"], ["2"], name, "3")).toBe("No. 3 is taken off. No. 2 moves up to 1st Runner-up.");
    expect(placeChange({ place: 1 }, ["3", "2", "1"], ["2", "1"], name, "3")).toBe("No. 3 is taken off. No. 2 and No. 1 move up a place.");
    // The last one taken off moves no one.
    expect(placeChange(runnersUp, ["3", "2"], ["3"], name, "2")).toBe("No. 2 is taken off.");
  });
  it("says a swap both ways", () => {
    expect(placesSwapped({ place: 1 }, ["2", "1"], name)).toBe("No. 2 is now the Winner, and No. 1 1st Runner-up.");
  });
});

describe("moving judges on", () => {
  it("waits for every judge on the panel to score the entry on screen", () => {
    const board = pageant([interview, swim], [{ entryId: "A", judgeId: "j1", value: 8, roundId: "swim" }], "swim");
    expect(stillToScore(board).map((j) => j.id)).toEqual(["j2"]);
    expect(stillToScore({ ...board, scores: both("swim", { A: 8 }) })).toEqual([]);
    // A score for the candidate in another sub-activity doesn't count.
    expect(stillToScore({ ...board, scores: both("interview", { A: 8 }) }).map((j) => j.id)).toEqual(["j1", "j2"]);
    // Nothing on screen: nobody to wait for.
    expect(stillToScore({ ...board, activity: { ...board.activity, currentEntryId: null } })).toEqual([]);
    // An event: every judge.
    const event = { ...board, activity: activityFixture({ currentEntryId: "A" }), rounds: [], scores: [{ entryId: "A", judgeId: "j2", value: 8 }] };
    expect(stillToScore(event).map((j) => j.id)).toEqual(["j1"]);
  });
});

describe("final placements", () => {
  it("name the winner, then the runners-up in order", () => {
    expect([1, 2, 3, 4, 12, 13].map(placeTitle)).toEqual(["Winner", "1st Runner-up", "2nd Runner-up", "3rd Runner-up", "11th Runner-up", "12th Runner-up"]);
  });
});

describe("scoring timer", () => {
  const closesAt = new Date(60_000).toISOString();

  it("is green, then yellow for the last seconds, then red", () => {
    expect(timerPhase(closesAt, 0, 60)).toEqual({ phase: "open", secondsLeft: 60 });
    expect(timerPhase(closesAt, 50_000, 60)).toEqual({ phase: "closing", secondsLeft: 10 });
    expect(timerPhase(closesAt, 59_500, 60)).toEqual({ phase: "closing", secondsLeft: 1 });
    expect(timerPhase(closesAt, 60_000, 60)).toEqual({ phase: "closed", secondsLeft: 0 });
  });

  it("warns for the last 10 seconds, or the last third of a short timer", () => {
    expect(warningSeconds(60)).toBe(10);
    expect(warningSeconds(15)).toBe(5);
    expect(warningSeconds(5)).toBe(3);
  });

  it("reads like a clock", () => {
    expect(clock(65)).toBe("1:05");
    expect(clock(9)).toBe("0:09");
  });
});

describe("sub-activities with parts", () => {
  // The interview is scored in two parts: its Q&A (60%) and the advocacy (40%).
  const qna = roundFixture({ id: "qna", name: "Q&A", segment: "preliminary", position: 0, weight: 60, parentId: "interview" });
  const advocacy = roundFixture({ id: "advocacy", name: "Advocacy", segment: "preliminary", position: 1, weight: 40, parentId: "interview" });
  const rounds = [interview, qna, advocacy, costume, swim, qa];

  it("judges the parts in the sub-activity's place, under its name", () => {
    expect(programOrder(rounds).map((r) => r.id)).toEqual(["interview", "costume", "swim", "qa"]);
    expect(judgingOrder(rounds).map((r) => r.id)).toEqual(["qna", "advocacy", "costume", "swim", "qa"]);
    expect(roundLabel(rounds, advocacy)).toBe("interview · Advocacy");
    expect(roundLabel(rounds, costume)).toBe("costume");
    const showing = showingBoard(pageant(rounds, [], "advocacy"));
    expect(showing.round?.name).toBe("interview · Advocacy");
  });

  it("scores the sub-activity as its parts weighted by their shares", () => {
    // Ayla: Q&A 10 of 10 (100%), advocacy 5 of 10 (50%), so the interview is 100 × 60% + 50 × 40% = 80%.
    const scores = [...both("qna", { A: 10 }), ...both("advocacy", { A: 5 })];
    const board = pageant(rounds, scores);
    const { rows } = standings(board, roundPool(board, "qna").entries, [PRELIMINARY]);
    const ayla = rows.find((r) => r.entry.id === "A")!;
    expect(ayla.parts.get("interview")).toBe(80);
    // The costume has no scores yet, so the preliminary total waits for it.
    expect(ayla.total).toBeNull();
    expect(partWeights(rounds, interview).map((w) => [w.round.id, w.weight])).toEqual([
      ["qna", 60],
      ["advocacy", 40],
    ]);
    expect(standingsBy(board, [board.entries[0]], partWeights(rounds, interview)).rows[0].total).toBe(80);
  });

  it("counts every part toward the sub-activity's progress", () => {
    const board = pageant(rounds, both("qna", { A: 9, B: 9, C: 9, D: 9, E: 9 }));
    expect(roundProgress(board, qna)).toMatchObject({ submitted: 10, possible: 10, complete: true });
    expect(roundProgress(board, interview)).toMatchObject({ submitted: 10, possible: 20, complete: false });
  });

  it("judges a part's candidates the same as its sub-activity's", () => {
    const later = roundFixture({ id: "later", segment: "proper", position: 9 });
    const latePart = roundFixture({ id: "late-part", segment: "proper", position: 0, parentId: "later" });
    const board = pageant([interview, { ...swim, cutEntryIds: ["C", "A", "E"] }, later, latePart], []);
    expect(roundPool(board, "late-part").entries.map((e) => e.id)).toEqual(["A", "C", "E"]);
  });
});

describe("judge panels", () => {
  // Cy judges only the preliminary; Ana and Ben judge both segments.
  const cy = { ...judge("j3"), panel: "preliminary" as const };
  const withCy = (rounds: Round[], scores: Score[], currentRoundId: string | null = null): Board => {
    const board = pageant(rounds, scores, currentRoundId);
    return { ...board, judges: [...board.judges, cy] };
  };

  it("gives each sub-activity its own segment's judges", () => {
    const board = withCy([interview, costume, swim, qa], []);
    expect(judgesFor(board, interview).map((j) => j.id)).toEqual(["j1", "j2", "j3"]);
    expect(judgesFor(board, swim).map((j) => j.id)).toEqual(["j1", "j2"]);
    expect(onPanel(cy, swim)).toBe(false);
    expect(showingBoard(withCy([interview, costume, swim, qa], [], "swim")).board.judges.map((j) => j.id)).toEqual(["j1", "j2"]);
    expect(judgesForRounds(board, [interview, swim]).map((j) => j.id)).toEqual(["j1", "j2", "j3"]);
  });

  it("waits only for the panel's judges", () => {
    const board = withCy([interview, costume, swim, qa], [...both("interview", { A: 9, B: 9, C: 9, D: 9, E: 9 }), ...both("swim", { A: 9, B: 9, C: 9, D: 9, E: 9 })]);
    // The interview still needs Cy's five scores; swimsuit doesn't.
    expect(roundProgress(board, interview)).toMatchObject({ submitted: 10, possible: 15, complete: false });
    expect(roundProgress(board, swim)).toMatchObject({ submitted: 10, possible: 10, complete: true });
  });

  it("ranks a cut once every panel has scored its own sub-activities", () => {
    const cyScores = Object.entries({ A: 9, B: 8, C: 10, D: 7, E: 9 }).map(([entryId, value]) => ({ entryId, judgeId: "j3", value, roundId: "interview" }));
    const costumeCy = Object.entries({ A: 8, B: 8, C: 8, D: 8, E: 8 }).map(([entryId, value]) => ({ entryId, judgeId: "j3", value, roundId: "costume" }));
    const without = withCy([interview, costume, swim, qa], prelimAndSwim);
    expect(cutPlan(without, swim).ready).toBe(false);
    const board = withCy([interview, costume, swim, qa], [...prelimAndSwim, ...cyScores, ...costumeCy]);
    expect(cutPlan(board, swim).ready).toBe(true);
    // Cy's scores match Ana's and Ben's, so the standings are the same as without a third judge.
    expect(cutPlan(board, swim).rows.map((r) => [r.entry.id, r.total])).toEqual([
      ["C", 90.6],
      ["A", 88.8],
      ["E", 81.8],
      ["B", 73],
      ["D", 64.2],
    ]);
  });
});

describe("preliminary first", () => {
  const prelimOnly = prelimAndSwim.filter((s) => s.roundId !== "swim");
  const T = "2026-11-11T09:00:00Z";
  const at = (extra: Partial<Board["activity"]>) => ({ ...pageant([interview, costume, swim, qa], prelimOnly).activity, sessionState: "live" as const, ...extra });

  it("knows when every preliminary score is in", () => {
    expect(preliminaryComplete(pageant([interview, costume, swim, qa], prelimOnly.slice(1)))).toBe(false);
    expect(preliminaryComplete(pageant([interview, costume, swim, qa], prelimOnly))).toBe(true);
  });

  it("ends once every preliminary score is in and its deliberated sub-activities are signed off", () => {
    expect(preliminaryEndGap(pageant([interview, costume, swim, qa], prelimOnly.slice(1)))).toMatch(/still has scores to come/);
    expect(preliminaryEndGap(pageant([interview, costume, swim, qa], prelimOnly))).toBeNull();
    const deliberated = { ...costume, liveScoring: false, deliberationStartedAt: T, signedOffAt: null };
    expect(preliminaryEndGap(pageant([interview, deliberated, swim, qa], prelimOnly))).toMatch(/^Sign off the deliberation of /);
    expect(preliminaryEndGap(pageant([interview, { ...deliberated, signedOffAt: T }, swim, qa], prelimOnly))).toBeNull();
  });

  it("judges only the segment running now: the preliminary, then pageant proper once it has started", () => {
    const preliminary = at({});
    expect(segmentClosed(preliminary, costume)).toBeNull();
    expect(segmentClosed(preliminary, swim)).toBe("Pageant proper starts once the preliminary has ended.");
    const between = at({ preliminaryEndedAt: T });
    expect(segmentClosed(between, costume)).toBe("The preliminary has ended.");
    expect(segmentClosed(between, swim)).toBe("Pageant proper hasn't started.");
    const proper = at({ preliminaryEndedAt: T, properStartedAt: T });
    expect(segmentClosed(proper, swim)).toBeNull();
    expect(segmentClosed(proper, costume)).toBe("The preliminary has ended.");
    expect(segmentClosed(at({ sessionState: "draft" }), costume)).toBe("The preliminary hasn't started.");
    expect(segmentClosed(at({ sessionState: "ended", preliminaryEndedAt: T, properStartedAt: T }), swim)).toBe("Pageant proper has ended.");
  });
});

describe("deductions", () => {
  const deduction = (entryId: string, points: number, reason = "Late for call time"): Deduction => ({ id: `${entryId}-${points}`, entryId, points, reason, createdAt: "" });
  const withDeductions = (deductions: Deduction[], scores = prelimAndSwim, sessionState: "draft" | "live" | "ended" = "live", preliminaryEndedAt: string | null = null): Board => {
    const board = pageant([interview, costume, swim, qa], scores);
    return { ...board, activity: { ...board.activity, sessionState, preliminaryEndedAt, violations: [] }, deductions };
  };

  it("come off the preliminary score as given", () => {
    const board = withDeductions([deduction("A", 1.5), deduction("A", 0.5, "Improper attire")]);
    expect(deductionTotals(board.deductions).get("A")).toBe(2);
    const { rows } = standings(board, board.entries, [PRELIMINARY]);
    const a = rows.find((r) => r.entry.id === "A")!;
    // 60% of 90 and 40% of 80 is 86; less 2 points.
    expect([a.total, a.deducted]).toEqual([84, 2]);
  });

  it("count for the preliminary's share in a cut that counts it, and nothing in one that doesn't", () => {
    // C leads the swimsuit cut by 1.8 (90.6 to 88.8). 10 points off C's preliminary, which counts for 30%, take 3 off.
    const board = withDeductions([deduction("C", 10)]);
    const { rows } = standings(board, roundPool(board, "swim").entries, swim.cutBasis);
    expect(rows.slice(0, 2).map((r) => [r.entry.id, r.total, r.deducted])).toEqual([
      ["A", 88.8, 0],
      ["C", 87.6, 3],
    ]);
    // The Q&A's cut counts only the Q&A: scores have started over.
    expect(standings(board, board.entries, ["qa"]).rows.every((r) => r.deducted === 0)).toBe(true);
  });

  it("never take a total below zero", () => {
    const board = withDeductions([deduction("D", 100)]);
    const d = standings(board, board.entries, [PRELIMINARY]).rows.find((r) => r.entry.id === "D")!;
    expect(d.total).toBe(0);
  });

  it("can change until pageant proper starts, the break after the preliminary included, and not after the session ends", () => {
    const prelimOnly = prelimAndSwim.filter((s) => s.roundId !== "swim");
    expect(deductionsOpen(withDeductions([], prelimOnly, "draft"))).toBe(true);
    expect(deductionsOpen(withDeductions([], prelimOnly))).toBe(true);
    const between = withDeductions([], prelimOnly, "live", "2026-11-11T09:00:00Z");
    expect(deductionsOpen(between)).toBe(true);
    expect(deductionsOpen({ ...between, activity: { ...between.activity, properStartedAt: "2026-11-11T09:30:00Z" } })).toBe(false);
    expect(deductionsOpen(withDeductions([], prelimOnly, "ended"))).toBe(false);
    // A pageant without deductions never takes them.
    expect(deductionsOpen(pageant([interview, costume, swim, qa], prelimOnly))).toBe(false);
  });
});

describe("a sub-activity that deliberates", () => {
  const T = "2026-11-11T09:00:00Z";
  const deliberated = (extra: Partial<Round> = {}) => ({ ...costume, liveScoring: false, ...extra });

  it("keeps its scores back until it's signed off, and is deliberated in between", () => {
    expect(roundReleased(costume)).toBe(true);
    expect(roundReleased(deliberated())).toBe(false);
    expect(roundDeliberating(deliberated())).toBe(false);
    expect(roundDeliberating(deliberated({ deliberationStartedAt: T }))).toBe(true);
    expect(roundReleased(deliberated({ deliberationStartedAt: T, signedOffAt: T }))).toBe(true);
    expect(roundDeliberating(deliberated({ deliberationStartedAt: T, signedOffAt: T }))).toBe(false);
  });

  it("starts its deliberation once every judge has scored every candidate, one at a time", () => {
    const missing = pageant([interview, deliberated(), swim, qa], prelimAndSwim.slice(0, 10).concat(prelimAndSwim.slice(11)));
    expect(roundDeliberationGap(missing, missing.rounds[1])).toMatch(/costume has 1 score to come/);
    const ready = pageant([interview, deliberated(), swim, qa], prelimAndSwim);
    expect(roundDeliberationGap(ready, ready.rounds[1])).toBeNull();
    expect(roundDeliberationGap(ready, interview)).toMatch(/scores live/);
    const busy = pageant([{ ...interview, liveScoring: false, deliberationStartedAt: T }, deliberated(), swim, qa], prelimAndSwim);
    expect(deliberatingRound(busy)?.id).toBe("interview");
    expect(roundDeliberationGap(busy, busy.rounds[1])).toMatch(/deliberating interview/);
  });

  it("holds back a cut that counts it until it's signed off", () => {
    const waiting = pageant([interview, deliberated({ deliberationStartedAt: T }), swim, qa], prelimAndSwim);
    expect(awaitingSignoff(waiting, [interview, waiting.rounds[1]]).map((r) => r.id)).toEqual(["costume"]);
    const plan = cutPlan(waiting, swim);
    expect([plan.ready, plan.awaiting.map((r) => r.id)]).toEqual([false, ["costume"]]);
    expect(cutResult(plan, [])).toMatchObject({ ok: false, error: expect.stringMatching(/Sign off the deliberation of costume/) });

    const signed = pageant([interview, deliberated({ deliberationStartedAt: T, signedOffAt: T }), swim, qa], prelimAndSwim);
    expect(cutPlan(signed, swim)).toMatchObject({ ready: true, awaiting: [] });
    // The Q&A's cut counts only the Q&A: the costume's sign-off doesn't hold it.
    expect(cutPlan(waiting, qa).awaiting).toEqual([]);
  });

  it("shows the audience a tick for each score in it, not the score", () => {
    const board = { ...pageant([interview, deliberated(), swim, qa], prelimAndSwim, "costume"), scored: [{ entryId: "A", judgeId: "j1", roundId: "costume" }, { entryId: "A", judgeId: "j1", roundId: "interview" }] };
    const { board: shown } = showingBoard(board);
    expect(shown.activity.liveScoring).toBe(false);
    expect(shown.scored).toEqual([{ entryId: "A", judgeId: "j1", roundId: "costume" }]);
    expect(showingBoard(pageant([interview, costume, swim, qa], prelimAndSwim, "costume")).board.activity.liveScoring).toBe(true);
  });
});

describe("a sub-activity at its judges' own pace", () => {
  const paced = { ...interview, liveScoring: false, independentScoring: true, deliberationStartedAt: null };

  it("only deliberating ones, until their deliberation starts", () => {
    expect(roundAtOwnPace(paced)).toBe(true);
    expect(roundAtOwnPace({ ...paced, liveScoring: true })).toBe(false);
    expect(roundAtOwnPace({ ...paced, independentScoring: false })).toBe(false);
    expect(roundAtOwnPace({ ...paced, deliberationStartedAt: "2026-11-12T09:00:00Z" })).toBe(false);
  });

  it("narrows the board judges and the desk follow to it, while a pageant's own row never is", () => {
    const board = pageant([paced, costume, swim, qa], [], "interview");
    const shown = showingBoard(board).board.activity;
    expect(atOwnPace(shown)).toBe(true);
    expect(atOwnPace(board.activity)).toBe(false);
    const started = showingBoard(pageant([{ ...paced, deliberationStartedAt: "2026-11-12T09:00:00Z" }, costume, swim, qa], [], "interview")).board.activity;
    expect(atOwnPace(started)).toBe(false);
  });
});

describe("exact standings", () => {
  // An independent reference: each total as a fraction (sum of scores in hundredths × weight in hundredths over their
  // denominators), rounded half up with BigInt.
  const big = (n: number) => BigInt(Math.round(n * 100));
  const halfUp = (n: bigint, d: bigint, places: number) => Number((BigInt(2) * n * BigInt(10) ** BigInt(places) + d) / (BigInt(2) * d)) / 10 ** places;

  it("rounds a total that's exactly halfway up, as events do", () => {
    // 6.17 and 6.18 of 10: an average of 6.175, so 61.75%, which shows as 61.8 to one place (61.7 in floating point).
    const talent = roundFixture({ id: "talent", segment: "preliminary", position: 0, weight: 40, min: 0 });
    const board: Board = {
      activity: activityFixture({ kind: "pageant", preliminaryWeight: 40, resultDecimals: 1 }),
      judges: [judge("j1"), judge("j2")],
      entries: [entry("A", 0)],
      scores: [
        { entryId: "A", judgeId: "j1", value: 6.17, roundId: "talent" },
        { entryId: "A", judgeId: "j2", value: 6.18, roundId: "talent" },
      ],
      rounds: [talent],
    };
    const [row] = standings(board, board.entries, [PRELIMINARY]).rows;
    expect(row.total).toBe(61.8);
    expect(row.parts.get("talent")).toBe(61.8);
  });

  it("matches exact arithmetic for any scores and shares, so equal totals always tie", () => {
    let seed = 11;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pick = <T,>(list: T[]) => list[Math.floor(random() * list.length)];
    for (let run = 0; run < 1500; run++) {
      const places = pick([1, 2, 3] as const);
      const rounds = [0, 1, 2].map((i) =>
        roundFixture({ id: `r${i}`, segment: "preliminary", position: i, weight: pick([13.33, 13.34, 20, 15]), max: pick([10, 100, 5]), min: 0 }),
      );
      const judges = ["j1", "j2", "j3", "j4"].slice(0, pick([2, 3, 4])).map(judge);
      const entries = ["A", "B", "C", "D"].map(entry);
      const scores: Score[] = rounds.flatMap((r) =>
        entries.flatMap((e) => judges.map((j) => ({ entryId: e.id, judgeId: j.id, roundId: r.id, value: Math.round(random() * r.max * 100) / 100 }))),
      );
      const board: Board = { activity: activityFixture({ kind: "pageant", preliminaryWeight: 40, resultDecimals: places }), judges, entries, scores, rounds };
      const sumWeights = rounds.reduce((n, r) => n + big(r.weight), BigInt(0));
      for (const row of standings(board, entries, [PRELIMINARY]).rows) {
        // Σ weight × (sum of the scores ÷ (judges × max)) × 100 ÷ Σ weights, over one common denominator.
        let n = BigInt(0);
        let d = BigInt(1);
        for (const r of rounds) {
          const sum = scores.filter((s) => s.entryId === row.entry.id && s.roundId === r.id).reduce((t, s) => t + big(s.value), BigInt(0));
          const termN = big(r.weight) * sum * BigInt(100);
          const termD = sumWeights * BigInt(judges.length) * big(r.max);
          n = n * termD + termN * d;
          d = d * termD;
        }
        expect(row.total).toBe(halfUp(n, d, places));
      }
    }
  });

  it("keeps a deduction too small to show at the results' places on the sheet", () => {
    // 1 point off a 40% preliminary takes 0.4 off a cut's total: shown as 0 at whole numbers, but it's still there.
    const talent = roundFixture({ id: "talent", segment: "preliminary", position: 0, weight: 40 });
    const swim = roundFixture({ id: "swim", segment: "proper", position: 1, weight: 60, cutSize: 1, cutBasis: [PRELIMINARY, "swim"] });
    const board: Board = {
      activity: activityFixture({ kind: "pageant", preliminaryWeight: 40, resultDecimals: 0 }),
      judges: [judge("j1")],
      entries: [entry("A", 0)],
      scores: [
        { entryId: "A", judgeId: "j1", value: 10, roundId: "talent" },
        { entryId: "A", judgeId: "j1", value: 10, roundId: "swim" },
      ],
      rounds: [talent, swim],
      deductions: [{ id: "d1", entryId: "A", points: 1, reason: "Late", createdAt: "" }],
    };
    const [row] = standings(board, board.entries, [PRELIMINARY, "swim"]).rows;
    expect(row).toMatchObject({ deducted: 0, hasDeduction: true, total: 100 });
    // 99.6, half up to a whole number.
  });

  it("never treats a cut that counts nothing as ready", () => {
    const swim = roundFixture({ id: "swim", segment: "proper", position: 1, cutSize: 2, cutBasis: [] });
    const board: Board = { activity: activityFixture({ kind: "pageant", preliminaryWeight: 40 }), judges: [judge("j1")], entries: ["A", "B", "C"].map(entry), scores: [], rounds: [swim] };
    expect(standings(board, board.entries, []).complete).toBe(false);
    expect(cutPlan(board, swim).ready).toBe(false);
  });
});

describe("a sub-activity judged candidate by candidate", () => {
  const talent = roundFixture({ id: "talent", name: "Talent", segment: "preliminary", position: 0, weight: 30, candidateOrder: true, liveScoring: false });
  const perf = roundFixture({ id: "perf", name: "Performance", segment: "preliminary", position: 0, weight: 15, parentId: "talent", liveScoring: false });
  const dress = roundFixture({ id: "dress", name: "Costume", segment: "preliminary", position: 1, weight: 15, parentId: "talent", liveScoring: false });
  const gown = roundFixture({ id: "gown", name: "Gown", segment: "proper", position: 1, weight: 70 });
  const rounds = [talent, perf, dress, gown];
  const one = (roundId: string, judgeId: string, entryId = "A"): Score => ({ entryId, judgeId, value: 8, roundId });
  const board = (scores: Score[], over: Partial<Board["activity"]> = {}, list = rounds): Board => ({
    ...pageant(list, scores, "talent"),
    activity: activityFixture({ kind: "pageant", preliminaryWeight: 30, currentRoundId: "talent", currentEntryId: "A", sessionState: "live", ...over }),
  });

  it("goes on judges' screens as a whole", () => {
    expect(byCandidate(rounds, talent)).toBe(true);
    expect(byCandidate(rounds, perf)).toBe(false);
    expect(screenOrder(rounds).map((r) => r.id)).toEqual(["talent", "gown"]);
    expect(screenOrder(rounds.map((r) => (r.id === "talent" ? { ...r, candidateOrder: false } : r))).map((r) => r.id)).toEqual(["perf", "dress", "gown"]);
  });

  it("shows each judge the next part they haven't scored the candidate in, and everyone else the part in hand", () => {
    expect(partFor(board([]), talent, "j1").id).toBe("perf");
    const j1Performed = board([one("perf", "j1")]);
    expect(partFor(j1Performed, talent, "j1").id).toBe("dress");
    expect(partFor(j1Performed, talent, "j2").id).toBe("perf");
    // The wall waits for every judge before moving on, and holds a finished part up while they score the next.
    expect(partFor(j1Performed, talent, null).id).toBe("perf");
    const allPerformed = board([one("perf", "j1"), one("perf", "j2")]);
    expect(partFor(allPerformed, talent, null).id).toBe("perf");
    expect(partFor(board([one("perf", "j1"), one("perf", "j2"), one("dress", "j1")]), talent, null).id).toBe("perf");
    expect(partFor(board([one("perf", "j1"), one("perf", "j2"), one("dress", "j1"), one("dress", "j2")]), talent, null).id).toBe("dress");
    // Every part scored: the last stays. No candidate shown: the first.
    expect(partFor(board([one("perf", "j1"), one("dress", "j1")]), talent, "j1").id).toBe("dress");
    expect(partFor(board([one("perf", "j1")], { currentEntryId: null }), talent, "j1").id).toBe("perf");
  });

  it("is shown as its part in hand, or the part a judge went back to", () => {
    const shown = showingBoard(board([one("perf", "j1")]), "j1");
    expect([shown.round?.id, shown.round?.name, shown.onScreen?.id]).toEqual(["dress", "Talent · Costume", "talent"]);
    expect(shown.board.activity.criteria).toEqual(dress.criteria);
    expect(showingBoard(board([one("perf", "j1")]), "j1", "perf").round?.id).toBe("perf");
    // A pin that isn't one of its parts is ignored.
    expect(showingBoard(board([one("perf", "j1")]), "j1", "gown").round?.id).toBe("dress");
  });

  it("holds each finished part up for the audience, through three parts", () => {
    const video = roundFixture({ id: "video", name: "Video", segment: "preliminary", position: 2, weight: 10, parentId: "talent", liveScoring: false });
    const three = [talent, perf, dress, video, gown];
    const both = (roundId: string) => [one(roundId, "j1"), one(roundId, "j2")];
    expect(partFor(board([...both("perf"), ...both("dress"), one("video", "j1")], {}, three), talent, null).id).toBe("dress");
    expect(partFor(board([...both("perf"), ...both("dress"), ...both("video")], {}, three), talent, null).id).toBe("video");
  });

  it("follows the scores released on the public pages while another sub-activity's are held back", () => {
    // The public board: Talent's scores (live) in scores, another sub-activity's held back as marks in scored.
    const released = { ...board([one("perf", "j1"), one("perf", "j2"), one("dress", "j1"), one("dress", "j2")]), scored: [{ entryId: "A", judgeId: "j1", roundId: "gown" }] };
    expect(partFor(released, talent, null).id).toBe("dress");
    expect(candidateMarks(released, talent)).toHaveLength(2);
  });

  it("counts a candidate scored by a judge once they've scored every part", () => {
    expect(candidateMarks(board([one("perf", "j1"), one("dress", "j1"), one("perf", "j2")]), talent)).toEqual([{ entryId: "A", judgeId: "j1" }]);
    // The chair moves on once every judge has.
    expect(stillToScore(board([one("perf", "j1"), one("dress", "j1"), one("perf", "j2")])).map((j) => j.id)).toEqual(["j2"]);
  });

  it("is one step on the desk, then each part's deliberation in turn", () => {
    const all = ["A", "B", "C", "D", "E"].flatMap((e) => ["perf", "dress"].flatMap((r) => ["j1", "j2"].map((j) => one(r, j, e))));
    expect(nextUp(board([]), null)).toMatchObject({ kind: "round", round: { id: "talent" } });
    // Not all scored: on to whatever's next in the segment (nothing else in the preliminary).
    expect(nextUp(board([one("perf", "j1")]), talent)).toBeNull();
    expect(nextUp(board(all), talent)).toMatchObject({ kind: "deliberate", round: { id: "perf", name: "Talent · Performance" } });
    const performing = rounds.map((r) => (r.id === "perf" ? { ...r, deliberationStartedAt: "2026-11-19T10:00:00Z" } : r));
    // While Performance is deliberated, Costume's waits.
    expect(nextUp(board(all, { currentRoundId: "perf" }, performing), performing[1])).toBeNull();
    const signed = rounds.map((r) => (r.id === "perf" ? { ...r, deliberationStartedAt: "2026-11-19T10:00:00Z", signedOffAt: "2026-11-19T10:10:00Z" } : r));
    expect(nextUp(board(all, { currentRoundId: null }, signed), null)).toMatchObject({ kind: "deliberate", round: { id: "dress" } });
  });

  it("with each part's results its own, deliberates only the parts that wait for one", () => {
    const all = ["A", "B", "C", "D", "E"].flatMap((e) => ["perf", "dress"].flatMap((r) => ["j1", "j2"].map((j) => one(r, j, e))));
    // Performance deliberated, Costume live.
    const mixed = rounds.map((r) => (r.id === "dress" ? { ...r, liveScoring: true } : r));
    expect(nextUp(board(all, {}, mixed), talent)).toMatchObject({ kind: "deliberate", round: { id: "perf" } });
    const signed = mixed.map((r) => (r.id === "perf" ? { ...r, deliberationStartedAt: "2026-11-19T10:00:00Z", signedOffAt: "2026-11-19T10:10:00Z" } : r));
    // Costume's results are out already: nothing left to deliberate in the preliminary.
    expect(nextUp(board(all, { currentRoundId: null }, signed), null)).toBeNull();
    // Part by part: a live part goes straight on to the next, a deliberated one is deliberated first.
    const byPart = (list: Round[]) => list.map((r) => (r.id === "talent" ? { ...r, candidateOrder: false } : r));
    const performed = ["A", "B", "C", "D", "E"].flatMap((e) => ["j1", "j2"].map((j) => one("perf", j, e)));
    const livePerf = byPart(rounds.map((r) => (r.id === "perf" ? { ...r, liveScoring: true } : r)));
    expect(nextUp(board(performed, { currentRoundId: "perf" }, livePerf), livePerf[1])).toMatchObject({ kind: "round", round: { id: "dress" } });
    expect(nextUp(board(performed, { currentRoundId: "perf" }, byPart(mixed)), byPart(mixed)[1])).toMatchObject({ kind: "deliberate", round: { id: "perf" } });
    // Judged part by part, the live Costume after the deliberated Performance: once it's all in, Performance's
    // deliberation is still offered, not lost behind the part on screen.
    const costumeOn = byPart(mixed);
    expect(nextUp(board(all, { currentRoundId: "dress" }, costumeOn), costumeOn[2])).toMatchObject({ kind: "deliberate", round: { id: "perf" } });
  });
});

describe("a candidate's scores by judge", () => {
  const basis = [PRELIMINARY, "swim"];
  const by = (board: Board, entryId: string, weights = basisWeights(board.rounds, 30, basis)) =>
    segmentScores(board, entryId, weights).map((s) => [s.segment, Object.fromEntries(s.judges), s.average]);

  it("weighs each judge's sub-activities as the cut does, and averages the judges for what the total counts", () => {
    const scores = [
      { entryId: "A", judgeId: "j1", roundId: "interview", value: 9 },
      { entryId: "A", judgeId: "j1", roundId: "costume", value: 8 },
      { entryId: "A", judgeId: "j2", roundId: "interview", value: 8 },
      { entryId: "A", judgeId: "j2", roundId: "costume", value: 6 },
      { entryId: "A", judgeId: "j1", roundId: "swim", value: 9 },
      { entryId: "A", judgeId: "j2", roundId: "swim", value: 8 },
    ];
    const board = pageant([interview, costume, swim], scores);
    // j1: 60% of 90 and 40% of 80; j2: 60% of 80 and 40% of 60.
    expect(by(board, "A")).toEqual([
      ["preliminary", { j1: 86, j2: 72 }, 79],
      ["proper", { j1: 90, j2: 80 }, 85],
    ]);
    // The total is the averages at their shares: 30% of 79 and 70% of 85.
    expect(standings(board, [board.entries[0]], basis).rows[0].total).toBe(83.2);
  });

  it("averages exactly, rather than the judges' scores as shown", () => {
    // 83.335 and 83.325 show as 83.34 and 83.33, which would average 83.34; exactly, it's 83.33.
    const talk = roundFixture({ id: "talk", segment: "proper", position: 0, max: 100, decimals: 3, cutSize: 1, cutBasis: ["talk"] });
    const board = pageant([talk], [
      { entryId: "A", judgeId: "j1", roundId: "talk", value: 83.335 },
      { entryId: "A", judgeId: "j2", roundId: "talk", value: 83.325 },
    ]);
    expect(by(board, "A", basisWeights([talk], 30, ["talk"]))).toEqual([["proper", { j1: 83.34, j2: 83.33 }, 83.33]]);
  });

  it("leaves a judge yet to score empty, the average counting those in so far", () => {
    const board = pageant([interview, costume, swim], [...both("interview", { A: 9 }), ...both("costume", { A: 9 }), { entryId: "A", judgeId: "j1", roundId: "swim", value: 9 }]);
    expect(by(board, "A")).toEqual([
      ["preliminary", { j1: 90, j2: 90 }, 90],
      ["proper", { j1: 90, j2: null }, 90],
    ]);
  });

  it("gives each segment its own panel's judges, a judge on both in both", () => {
    const board = { ...pageant([interview, swim], []), judges: [{ ...judge("p"), panel: "preliminary" as const }, { ...judge("q"), panel: "proper" as const }, judge("b")] };
    expect(by(board, "A").map(([segment, judges]) => [segment, Object.keys(judges as object)])).toEqual([
      ["preliminary", ["p", "b"]],
      ["proper", ["q", "b"]],
    ]);
  });
});

describe("a pageant's cuts on the audience's screens", () => {
  const final = { ...qa, cutEntryIds: ["B", "A"] };
  it("keep the final cut's placements off until a sub-activity follows it, or its standings are on the LED wall", () => {
    expect(publicRounds([interview, swim, final]).find((r) => r.id === "qa")!.cutEntryIds).toBeNull();
    // On the wall: who placed, not in what order.
    expect(publicRounds([interview, swim, final], "qa").find((r) => r.id === "qa")!.cutEntryIds).toEqual(["A", "B"]);
    expect(publicRounds([interview, swim, final], "swim").find((r) => r.id === "qa")!.cutEntryIds).toBeNull();
  });
});
