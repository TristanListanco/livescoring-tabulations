import { describe, expect, it } from "vitest";
import { ledScene, sampleRound, standingsChoices, wallAverageRules, wallBoard, wallStandings, wallText } from "./led";
import { averageText, scoreText } from "./scoring";
import { activityFixture, roundFixture } from "./test-fixtures";
import { PRELIMINARY, type Board, type Round, type Score } from "./types";

function board(options: { hold: boolean; onAir: string | null; scores: [string, string, number][]; anonymous?: boolean }): Board {
  return {
    activity: activityFixture({ ledEntryId: options.onAir, ledHoldScores: options.hold, ledAnonymous: options.anonymous ?? false }),
    judges: [
      { id: "j1", name: "Ana", photoUrl: null, position: 0, firstName: null, lastName: null, isChair: false, panel: "all" as const },
      { id: "j2", name: "Ben", photoUrl: null, position: 1, firstName: null, lastName: null, isChair: false, panel: "all" as const },
    ],
    entries: [
      { id: "e1", name: "Agila", photoUrl: null, position: 0 },
      { id: "e2", name: "Bagwis", photoUrl: null, position: 1 },
    ],
    scores: options.scores.map(([entryId, judgeId, value]) => ({ entryId, judgeId, value })),
    rounds: [],
  };
}

describe("ledScene", () => {
  it("names judges by first name, or not at all when they're kept anonymous", () => {
    const named = ledScene(board({ hold: false, onAir: "e1", scores: [["e1", "j1", 9]] }));
    const anonymous = ledScene(board({ hold: false, onAir: "e1", scores: [["e1", "j1", 9]], anonymous: true }));
    if (named.kind !== "entry" || anonymous.kind !== "entry") throw new Error("expected an entry");
    expect(named.tiles.map((t) => t.label)).toEqual(["Ana", "Ben"]);
    expect(anonymous.tiles.map((t) => t.label)).toEqual([null, null]);
    // Scores and the average are unaffected.
    expect(anonymous.tiles.map((t) => [t.state, t.value])).toEqual([
      ["shown", 9],
      ["waiting", null],
    ]);
  });

  it("is empty when nothing is on air", () => {
    expect(ledScene(board({ hold: false, onAir: null, scores: [] }))).toEqual({ kind: "empty" });
  });

  it("shows scores as they arrive with a running average", () => {
    const scene = ledScene(board({ hold: false, onAir: "e2", scores: [["e2", "j1", 9.5]] }));
    if (scene.kind !== "entry") throw new Error("expected an entry");
    expect(scene.number).toBe(2);
    expect(scene.tiles.map((t) => [t.state, t.value])).toEqual([
      ["shown", 9.5],
      ["waiting", null],
    ]);
    expect(scene.average).toMatchObject({ state: "running", value: 9.5, count: 1, total: 2 });
  });

  it("holds scores back until every judge has scored", () => {
    const partial = ledScene(board({ hold: true, onAir: "e1", scores: [["e1", "j1", 9.5]] }));
    if (partial.kind !== "entry") throw new Error("expected an entry");
    expect(partial.tiles.map((t) => [t.state, t.value])).toEqual([
      ["submitted", null],
      ["waiting", null],
    ]);
    expect(partial.average).toMatchObject({ state: "hidden", value: null });

    const complete = ledScene(
      board({
        hold: true,
        onAir: "e1",
        scores: [
          ["e1", "j1", 9.5],
          ["e1", "j2", 9],
        ],
      }),
    );
    if (complete.kind !== "entry") throw new Error("expected an entry");
    expect(complete.tiles.every((t) => t.state === "shown")).toBe(true);
    expect(complete.average).toMatchObject({ state: "final", value: 9.25 });
  });

  it("has no average before the first score", () => {
    const scene = ledScene(board({ hold: false, onAir: "e1", scores: [] }));
    if (scene.kind !== "entry") throw new Error("expected an entry");
    expect(scene.average.state).toBe("none");
  });
});

describe("a pageant sub-activity that deliberates", () => {
  // Its board as the wall gets it (see showingBoard): not live until it's signed off.
  const held = (b: Board, marks?: Board["scored"]): Board => ({ ...b, activity: { ...b.activity, liveScoring: false }, ...(marks ? { scored: marks } : {}) });

  it("shows only that each judge has scored, from the marks the public board carries", () => {
    const scene = ledScene(held(board({ hold: false, onAir: "e1", scores: [] }), [{ entryId: "e1", judgeId: "j1", roundId: "r" }]));
    if (scene.kind !== "entry") throw new Error("expected an entry");
    expect(scene.tiles.map((t) => [t.state, t.value])).toEqual([
      ["submitted", null],
      ["waiting", null],
    ]);
    expect(scene.average).toEqual({ state: "hidden", value: null, count: 1, total: 2 });
  });

  it("holds the scores back in the organizer's preview too, which has them", () => {
    const scene = ledScene(held(board({ hold: false, onAir: "e1", scores: [["e1", "j1", 9], ["e1", "j2", 8]] })));
    if (scene.kind !== "entry") throw new Error("expected an entry");
    expect(scene.tiles.map((t) => t.state)).toEqual(["submitted", "submitted"]);
    expect(scene.average.state).toBe("hidden");
    expect(scene.average.value).toBeNull();
  });
});

describe("a pageant sub-activity shown out of 10 on the wall", () => {
  // Evening Gown, by criteria out of 100 shown as percentages; Ana gave 87.5, Ben 90.
  const gown = (ledOutOfTen: boolean) =>
    roundFixture({ id: "gown", segment: "proper", name: "Evening Gown", scoringMode: "criteria", min: 0, max: 100, criteria: [{ id: "c1", name: "Poise", max: 100, min: 0 }], ledOutOfTen });
  const pageant = (ledOutOfTen: boolean): Board => {
    const b = board({ hold: false, onAir: "e1", scores: [] });
    return {
      ...b,
      activity: { ...b.activity, kind: "pageant", currentRoundId: "gown", currentEntryId: "e1" },
      rounds: [gown(ledOutOfTen)],
      scores: [
        { entryId: "e1", judgeId: "j1", value: 87.5, roundId: "gown" },
        { entryId: "e1", judgeId: "j2", value: 90, roundId: "gown" },
      ],
    };
  };

  it("shows each score and the average out of 10", () => {
    const { board: wall } = wallBoard(pageant(true));
    const scene = ledScene(wall);
    if (scene.kind !== "entry") throw new Error("expected an entry");
    expect(scene.tiles.map((t) => scoreText(t.value!, wall.activity))).toEqual(["8.75", "9.00"]);
    expect(scene.average.value).toBe(8.88);
  });

  it("keeps the percentages when it isn't asked for, and everywhere off the wall", () => {
    const { board: wall } = wallBoard(pageant(false));
    const scene = ledScene(wall);
    if (scene.kind !== "entry") throw new Error("expected an entry");
    expect(scene.tiles.map((t) => scoreText(t.value!, wall.activity))).toEqual(["87.50%", "90.00%"]);
    expect(scene.average.value).toBe(88.75);
  });

  it("prints a perfect score as 10, whatever the decimal places", () => {
    const ten = activityFixture({ scoringMode: "criteria", criteriaDisplay: "ten", resultDecimals: 3 });
    expect(wallText(scoreText(100, ten), ten)).toBe("10");
    expect(wallText(averageText(10, ten), ten)).toBe("10");
    expect(wallText(scoreText(98.75, ten), ten)).toBe("9.875");
    // As a percentage, or scored simply, it stays as it is.
    const percent = { ...ten, criteriaDisplay: "percent" as const };
    expect(wallText(scoreText(100, percent), percent)).toBe("100.000%");
    const simple = activityFixture({ max: 10, decimals: 2 });
    expect(wallText(scoreText(10, simple), simple)).toBe("10.00");
  });
});

describe("the LED tab's sample", () => {
  const talent = roundFixture({ id: "talent", segment: "preliminary", position: 0 });
  const gown = roundFixture({ id: "gown", segment: "proper", position: 1, liveScoring: false });
  const qa = roundFixture({ id: "qa", segment: "proper", position: 2 });
  it("plays on pageant proper's first part scored live, passing over one after a deliberation", () => {
    expect(sampleRound([talent, gown, qa])?.id).toBe("qa");
  });
  it("falls back on the preliminary's, and on nothing when every part waits for a deliberation", () => {
    expect(sampleRound([talent, gown])?.id).toBe("talent");
    expect(sampleRound([{ ...talent, liveScoring: false }, gown])).toBeNull();
  });
  it("plays on a part of a sub-activity in parts, the live one", () => {
    const production = roundFixture({ id: "production", segment: "proper", position: 1, liveScoring: false });
    const number = roundFixture({ id: "number", segment: "proper", parentId: "production", position: 0, liveScoring: false });
    const intro = roundFixture({ id: "intro", segment: "proper", parentId: "production", position: 1 });
    expect(sampleRound([talent, production, number, intro])?.id).toBe("intro");
  });
});

describe("the wall's average", () => {
  it("goes to its own decimal places when the organizer chose them, and as the results otherwise", () => {
    const activity = activityFixture({ resultDecimals: 1 });
    expect(averageText(9.256, wallAverageRules(activity))).toBe("9.3");
    expect(averageText(9.256, wallAverageRules({ ...activity, ledAverageDecimals: 2 }))).toBe("9.26");
    expect(averageText(9.256, wallAverageRules({ ...activity, ledAverageDecimals: 0 }))).toBe("9");
  });
});

describe("wallStandings", () => {
  // The preliminary (interview 60, costume 40) counts for 30% of the swimsuit cut, the swimsuit for 70%.
  const interview = roundFixture({ id: "interview", name: "Interview", segment: "preliminary", position: 0, weight: 60 });
  const costume = roundFixture({ id: "costume", name: "Costume", segment: "preliminary", position: 1, weight: 40 });
  const swim = roundFixture({ id: "swim", name: "Swimsuit", segment: "proper", position: 2, weight: 50, cutSize: 3, cutBasis: [PRELIMINARY, "swim"] });
  const qa = roundFixture({ id: "qa", name: "Q&A", segment: "proper", position: 3, weight: 50, cutSize: 2, cutBasis: ["qa"] });
  const both = (roundId: string, scores: Record<string, number>): Score[] =>
    Object.entries(scores).flatMap(([entryId, value]) => ["j1", "j2"].map((judgeId) => ({ entryId, judgeId, value, roundId })));
  const scores = [
    ...both("interview", { A: 9, B: 8, C: 10, D: 7, E: 9 }),
    ...both("costume", { A: 8, B: 8, C: 8, D: 8, E: 8 }),
    ...both("swim", { A: 9, B: 7, C: 9, D: 6, E: 8 }),
  ];
  const pageant = (ledStandings: string | null, rounds: Round[] = [interview, costume, swim, qa], given: Score[] = scores): Board => ({
    activity: activityFixture({ kind: "pageant", preliminaryWeight: 30, ledStandings }),
    judges: ["j1", "j2"].map((id, position) => ({ id, name: id, photoUrl: null, position, firstName: null, lastName: null, isChair: false, panel: "all" as const })),
    entries: ["A", "B", "C", "D", "E"].map((id, position) => ({ id, name: id, photoUrl: null, position })),
    scores: given,
    rounds,
  });

  it("offers the preliminary's standings, then each sub-activity's and its cut's, the last as the final standings", () => {
    expect(standingsChoices([interview, costume, swim, qa])).toEqual([
      { value: PRELIMINARY, label: "Preliminary standings", title: "Preliminary standings" },
      { value: "alone:interview", label: "Interview standings", title: "Interview standings" },
      { value: "alone:costume", label: "Costume standings", title: "Costume standings" },
      { value: "alone:swim", label: "Swimsuit standings", title: "Swimsuit standings" },
      { value: "swim", label: "Standings: Top 3 after Swimsuit", title: "Top 3 after Swimsuit" },
      { value: "alone:qa", label: "Q&A standings", title: "Q&A standings" },
      { value: "qa", label: "Final standings: Top 2 after Q&A", title: "Final standings" },
    ]);
  });

  it("ranks a sub-activity's own standings by it alone, among the candidates it judges", () => {
    const table = wallStandings(pageant("alone:swim"))!;
    expect(table.title).toBe("Swimsuit standings");
    expect(table.groups.map((g) => [g.name, g.weight, g.judges.length])).toEqual([["Pageant proper", 100, 2]]);
    expect(table.rows.map((r) => [r.entry.id, r.rank, r.segments[0].average, r.total, r.out])).toEqual([
      ["A", 1, 90, 90, false],
      ["C", 1, 90, 90, false],
      ["E", 3, 80, 80, false],
      ["B", 4, 70, 70, false],
      ["D", 5, 60, 60, false],
    ]);
    // After the swimsuit's cut, Q&A judges only those who went through.
    const after = [interview, costume, { ...swim, cutEntryIds: ["A", "C", "E"] }, qa];
    expect(wallStandings(pageant("alone:qa", after))!.rows.map((r) => r.entry.id)).toEqual(["A", "C", "E"]);
    expect(wallStandings(pageant("alone:gone"))).toBeNull();
  });

  it("ranks a preliminary sub-activity's own standings, and each of a sub-activity's parts', by it alone", () => {
    const own = wallStandings(pageant("alone:interview"))!;
    expect(own.groups.map((g) => [g.name, g.weight, g.judges.length])).toEqual([["Preliminary", 100, 2]]);
    expect(own.rows.map((r) => [r.entry.id, r.rank, r.total])).toEqual([
      ["C", 1, 100],
      ["A", 2, 90],
      ["E", 2, 90],
      ["B", 4, 80],
      ["D", 5, 70],
    ]);
    // An interview in two parts of equal weight: A 90 and 60, B 80 and 100.
    const talk = roundFixture({ id: "talk", name: "Interview", segment: "preliminary", position: 0 });
    const qs = roundFixture({ id: "qs", name: "Questions", segment: "preliminary", parentId: "talk", position: 0, weight: 50 });
    const adv = roundFixture({ id: "adv", name: "Advocacy", segment: "preliminary", parentId: "talk", position: 1, weight: 50 });
    const parts = [talk, qs, adv, swim];
    expect(standingsChoices(parts).slice(1, 4).map((c) => [c.value, c.label])).toEqual([
      ["alone:talk", "Interview standings"],
      ["alone:qs", "Interview · Questions standings"],
      ["alone:adv", "Interview · Advocacy standings"],
    ]);
    const given = [...both("qs", { A: 9, B: 8 }), ...both("adv", { A: 6, B: 10 })];
    const top = (view: string) => wallStandings(pageant(view, parts, given))!.rows.slice(0, 2).map((r) => [r.entry.id, r.total]);
    expect(top("alone:adv")).toEqual([
      ["B", 100],
      ["A", 60],
    ]);
    expect(top("alone:talk")).toEqual([
      ["B", 90],
      ["A", 75],
    ]);
  });

  it("shows nothing for the candidate on air, for a cut the pageant doesn't have, or for an event", () => {
    expect(wallStandings(pageant(null))).toBeNull();
    expect(wallStandings(pageant("gone"))).toBeNull();
    expect(wallStandings({ ...pageant("swim"), activity: activityFixture({ ledStandings: "swim" }) })).toBeNull();
  });

  it("gives a cut each segment's judges and their average, the preliminary's sub-activities weighted as one", () => {
    const table = wallStandings(pageant("swim"))!;
    expect(table.title).toBe("Top 3 after Swimsuit");
    expect(table.groups.map((g) => [g.segment, g.name, g.weight, g.judges.map((j) => j.label)])).toEqual([
      ["preliminary", "Preliminary", 30, ["j1", "j2"]],
      ["proper", "Pageant proper", 70, ["j1", "j2"]],
    ]);
    // C: 60% of the interview's 100 and 40% of the costume's 80, then 90 in the swimsuit: 30% of 92 and 70% of 90.
    const seg = (prelim: number, proper: number) => [
      { judges: [prelim, prelim], average: prelim },
      { judges: [proper, proper], average: proper },
    ];
    expect(table.rows.map((r) => [r.entry.id, r.rank, r.segments, r.total, r.out])).toEqual([
      ["C", 1, seg(92, 90), 90.6, false],
      ["A", 2, seg(86, 90), 88.8, false],
      ["E", 3, seg(86, 80), 81.8, false],
      ["B", 4, seg(80, 70), 73, false],
      ["D", 5, seg(74, 60), 64.2, false],
    ]);
  });

  it("shows each judge's own score, and their average", () => {
    const split = scores.map((s) => (s.roundId === "swim" && s.entryId === "A" && s.judgeId === "j2" ? { ...s, value: 8 } : s));
    const a = wallStandings(pageant("swim", undefined, split))!.rows.find((r) => r.entry.id === "A")!;
    expect(a.segments[1]).toEqual({ judges: [90, 80], average: 85 });
    expect(a.total).toBe(85.3);
  });

  it("keeps judges' names off the wall when they're anonymous", () => {
    const board = pageant("swim");
    const table = wallStandings({ ...board, activity: { ...board.activity, ledAnonymous: true } })!;
    expect(table.groups.flatMap((g) => g.judges.map((j) => j.label))).toEqual([null, null, null, null]);
  });

  it("gives the preliminary's own standings its judges alone", () => {
    const table = wallStandings(pageant(PRELIMINARY))!;
    expect(table.groups.map((g) => [g.name, g.weight, g.judges.length])).toEqual([["Preliminary", 100, 2]]);
    expect(table.rows[0]).toMatchObject({ entry: { id: "C" }, segments: [{ judges: [92, 92], average: 92 }], total: 92 });
  });

  it("grays out who didn't go through once the cut is confirmed, below anyone through on the same total", () => {
    const only = roundFixture({ id: "only", name: "Gown", segment: "proper", cutSize: 2, cutBasis: ["only"] });
    const tied = both("only", { A: 9, B: 9, C: 9, D: 5, E: 4 });
    const live = wallStandings(pageant("only", [interview, only, qa], tied))!;
    expect(live.rows.map((r) => [r.entry.id, r.rank, r.out])).toEqual([
      ["A", 1, false],
      ["B", 1, false],
      ["C", 1, false],
      ["D", 4, false],
      ["E", 5, false],
    ]);
    // The chair sent C and A through; the public board has them in no particular order.
    const confirmed = wallStandings(pageant("only", [interview, { ...only, cutEntryIds: ["A", "C"] }, qa], tied))!;
    expect(confirmed.rows.map((r) => [r.entry.id, r.rank, r.out])).toEqual([
      ["A", 1, false],
      ["C", 1, false],
      ["B", 1, true],
      ["D", 4, true],
      ["E", 5, true],
    ]);
  });

  it("leaves a column empty until its scores are in, and a withdrawn candidate without a total", () => {
    const board = pageant("swim", undefined, scores.filter((s) => !(s.roundId === "swim" && s.entryId === "B")));
    const withdrawn = { ...board, entries: board.entries.map((e) => (e.id === "D" ? { ...e, withdrawnAt: "2026-12-13T00:00:00Z" } : e)) };
    const rows = wallStandings(withdrawn)!.rows;
    expect(rows.find((r) => r.entry.id === "B")).toMatchObject({
      segments: [
        { judges: [80, 80], average: 80 },
        { judges: [null, null], average: null },
      ],
      total: null,
      rank: null,
    });
    expect(rows.at(-1)).toMatchObject({ entry: { id: "D" }, withdrawn: true, total: null });
  });
});
