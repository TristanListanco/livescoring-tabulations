import { describe, expect, it } from "vitest";
import { activityFixture } from "./test-fixtures";
import { applyKey, averageText, judgeSheet, liveStandings, overMax, parseBreakdown, parseScore, rankEntries, scoreProgress, typedTotal, type Key, type ScoreRules } from "./scoring";

const press = (keys: Key[], rules: ScoreRules) => keys.reduce((buf, k) => applyKey(buf, k, rules), "");

describe("applyKey", () => {
  const twoDp: ScoreRules = { min: 1, max: 10, decimals: 2 };
  const whole: ScoreRules = { min: 0, max: 100, decimals: 0 };

  it("builds a decimal score", () => {
    expect(press(["9", ".", "7", "5"], twoDp)).toBe("9.75");
  });

  it("caps fraction digits at the configured decimals", () => {
    expect(press(["9", ".", "7", "5", "1"], twoDp)).toBe("9.75");
    expect(press(["9", ".", "5", "5"], { ...twoDp, decimals: 1 })).toBe("9.5");
  });

  it("ignores the decimal point for whole-number activities", () => {
    expect(press(["8", ".", "5"], whole)).toBe("85");
  });

  it("starts with 0. when the point is pressed first", () => {
    expect(press([".", "5"], twoDp)).toBe("0.5");
  });

  it("limits integer digits to the length of max", () => {
    expect(press(["1", "0", "0", "5"], whole)).toBe("100");
    expect(press(["9", "9"], twoDp)).toBe("99");
  });

  it("replaces a lone leading zero", () => {
    expect(press(["0", "7"], twoDp)).toBe("7");
  });

  it("supports backspace and clear", () => {
    expect(press(["9", ".", "5", "back"], twoDp)).toBe("9.");
    expect(press(["9", "clear"], twoDp)).toBe("");
  });
});

describe("parseScore", () => {
  const rules: ScoreRules = { min: 1, max: 10, decimals: 2 };

  it("accepts values inside the range", () => {
    expect(parseScore("1", rules)).toEqual({ ok: true, value: 1 });
    expect(parseScore("9.75", rules)).toEqual({ ok: true, value: 9.75 });
    expect(parseScore("10", rules)).toEqual({ ok: true, value: 10 });
  });

  it("rejects values outside the range", () => {
    expect(parseScore("0.99", rules).ok).toBe(false);
    expect(parseScore("10.01", rules).ok).toBe(false);
  });

  it("rejects too many decimal places", () => {
    expect(parseScore("9.755", rules).ok).toBe(false);
    expect(parseScore("9.5", { ...rules, decimals: 0 })).toEqual({ ok: false, error: "Use a whole number." });
  });

  it("rejects empty or malformed input", () => {
    expect(parseScore("", rules).ok).toBe(false);
    expect(parseScore("-5", rules).ok).toBe(false);
    expect(parseScore("1e1", rules).ok).toBe(false);
  });
});

describe("rankEntries", () => {
  const rules = activityFixture();
  const judges = [
    { id: "j1", name: "A", photoUrl: null, position: 0, firstName: null, lastName: null, isChair: false, panel: "all" as const },
    { id: "j2", name: "B", photoUrl: null, position: 1, firstName: null, lastName: null, isChair: false, panel: "all" as const },
  ];
  const entries = [
    { id: "e1", name: "One", photoUrl: null, position: 0 },
    { id: "e2", name: "Two", photoUrl: null, position: 1 },
    { id: "e3", name: "Three", photoUrl: null, position: 2 },
    { id: "e4", name: "Four", photoUrl: null, position: 3 },
  ];

  it("ranks by average with shared ranks for ties and unscored entries last", () => {
    const rows = rankEntries(
      entries,
      judges,
      [
        { entryId: "e1", judgeId: "j1", value: 8 },
        { entryId: "e1", judgeId: "j2", value: 9 },
        { entryId: "e2", judgeId: "j1", value: 9.5 },
        { entryId: "e3", judgeId: "j1", value: 8.5 },
      ],
      rules,
    );
    expect(rows.map((r) => [r.entry.id, r.rank, averageText(r.average, rules)])).toEqual([
      ["e2", 1, "9.50"],
      ["e1", 2, "8.50"],
      ["e3", 2, "8.50"],
      ["e4", null, "—"],
    ]);
    expect(rows[1].count).toBe(2);
  });

  it("ignores scores from judges that no longer exist", () => {
    const rows = rankEntries(entries.slice(0, 1), judges, [{ entryId: "e1", judgeId: "gone", value: 10 }], rules);
    expect(rows[0].average).toBeNull();
  });

  const three = [...judges, { id: "j3", name: "C", photoUrl: null, position: 2, firstName: null, lastName: null, isChair: false, panel: "all" as const }];
  const thirds = [
    { entryId: "e1", judgeId: "j1", value: 8 },
    { entryId: "e1", judgeId: "j2", value: 9 },
    { entryId: "e1", judgeId: "j3", value: 9 },
  ];

  it("rounds averages to the results' decimal places", () => {
    const shown = (resultDecimals: 0 | 1 | 2 | 3 | 4) => {
      const r = activityFixture({ resultDecimals });
      return averageText(rankEntries(entries.slice(0, 1), three, thirds, r)[0].average, r);
    };
    expect([0, 1, 2, 3, 4].map((d) => shown(d as 0 | 1 | 2 | 3 | 4))).toEqual(["9", "8.7", "8.67", "8.667", "8.6667"]);
  });

  it("takes an event's deductions off the judges' scores added up, or off each judge's score", () => {
    const r = activityFixture({ min: 0, max: 100 });
    const scores = [
      { entryId: "e1", judgeId: "j1", value: 90 },
      { entryId: "e1", judgeId: "j2", value: 85 },
      { entryId: "e1", judgeId: "j3", value: 80 },
      { entryId: "e2", judgeId: "j1", value: 84 },
      { entryId: "e2", judgeId: "j2", value: 84 },
      { entryId: "e2", judgeId: "j3", value: 84 },
    ];
    const off = (points: number, perJudge: boolean, entryId = "e1") => ({ id: `d${points}${perJudge}`, entryId, points, reason: "Overtime", createdAt: "", perJudge });
    const shown = (deductions: ReturnType<typeof off>[]) =>
      rankEntries(entries.slice(0, 3), three, scores, r, deductions).map((row) => [row.entry.id, row.rank, averageText(row.average, r), row.deducted]);
    // 255 less 5, over three judges; then 5 off each judge's score, the full 5 off the result.
    expect(shown([off(5, false)])).toEqual([
      ["e2", 1, "84.00", undefined],
      ["e1", 2, "83.33", 1.67],
      ["e3", null, "—", undefined],
    ]);
    expect(shown([off(5, true)])[1]).toEqual(["e1", 2, "80.00", 5]);
    // Both kinds add up, and a result never goes below 0.
    expect(shown([off(5, false), off(5, true)])[1]).toEqual(["e1", 2, "78.33", 6.67]);
    expect(shown([off(100, true)])[1].slice(0, 3)).toEqual(["e1", 2, "0.00"]);
    // A deduction can make a tie, or break one; an entry with no scores yet loses nothing.
    expect(shown([off(3, false)]).slice(0, 2).map((row) => row[1])).toEqual([1, 1]);
    expect(shown([off(1, false, "e3")])[2]).toEqual(["e3", null, "—", undefined]);
  });

  it("rounds halves up, whatever the floating point error", () => {
    // 8.125 and 1.005 aren't exact in binary; the average still rounds up.
    const r = activityFixture({ resultDecimals: 2 });
    const avg = (values: number[]) =>
      averageText(
        rankEntries(
          entries.slice(0, 1),
          three.slice(0, values.length),
          values.map((value, i) => ({ entryId: "e1", judgeId: `j${i + 1}`, value })),
          r,
        )[0].average,
        r,
      );
    expect(avg([8.25, 8])).toBe("8.13");
    expect(avg([1.01, 1])).toBe("1.01");
    expect(
      averageText(
        rankEntries(entries.slice(0, 1), three, thirds, activityFixture({ resultDecimals: 0 }))[0].average,
        activityFixture({ resultDecimals: 0 }),
      ),
    ).toBe("9");
  });

  it("ties entries whose averages look the same", () => {
    const scores = [
      { entryId: "e1", judgeId: "j1", value: 8.5 },
      { entryId: "e1", judgeId: "j2", value: 8.6 },
      { entryId: "e2", judgeId: "j1", value: 8.5 },
      { entryId: "e2", judgeId: "j2", value: 8.7 },
    ];
    const ranks = (resultDecimals: 0 | 1 | 2) =>
      rankEntries(entries.slice(0, 2), judges, scores, activityFixture({ resultDecimals })).map((r) => r.rank);
    expect(ranks(2)).toEqual([1, 2]);
    expect(ranks(0)).toEqual([1, 1]);
  });

  it("ranks criteria shown scaled to 10 on the scaled value", () => {
    const r = activityFixture({ scoringMode: "criteria", criteriaDisplay: "ten", resultDecimals: 1 });
    const rows = rankEntries(
      entries.slice(0, 2),
      judges.slice(0, 1),
      [
        { entryId: "e1", judgeId: "j1", value: 87.4 },
        { entryId: "e2", judgeId: "j1", value: 87.1 },
      ],
      r,
    );
    expect(rows.map((row) => [averageText(row.average, r), row.rank])).toEqual([
      ["8.7", 1],
      ["8.7", 1],
    ]);
  });
});

describe("overMax", () => {
  it("flags typed scores above the max straight away", () => {
    expect(overMax("11", { max: 10 })).toBe(true);
    expect(overMax("10.5", { max: 10 })).toBe(true);
    expect(overMax("10", { max: 10 })).toBe(false);
    expect(overMax("10.", { max: 10 })).toBe(false);
    expect(overMax("", { max: 10 })).toBe(false);
    expect(overMax("31", { max: 30 })).toBe(true);
  });
});

describe("scoreProgress", () => {
  const activity = activityFixture();
  const judges = [
    { id: "j1", name: "A", photoUrl: null, position: 0, firstName: null, lastName: null, isChair: false, panel: "all" as const },
    { id: "j2", name: "B", photoUrl: null, position: 1, firstName: null, lastName: null, isChair: false, panel: "all" as const },
  ];
  const entries = [{ id: "e1", name: "One", photoUrl: null, position: 0 }];

  it("is complete only when every judge scored every entry", () => {
    const one = [{ entryId: "e1", judgeId: "j1", value: 9 }];
    expect(scoreProgress({ activity, judges, entries, scores: one, rounds: [] })).toEqual({ submitted: 1, possible: 2, complete: false });
    const both = [...one, { entryId: "e1", judgeId: "j2", value: 8 }];
    expect(scoreProgress({ activity, judges, entries, scores: both, rounds: [] }).complete).toBe(true);
  });

  it("is never complete for an empty activity", () => {
    expect(scoreProgress({ activity, judges: [], entries: [], scores: [], rounds: [] }).complete).toBe(false);
  });
});

describe("judgeSheet", () => {
  const judges = [
    { id: "j1", name: "A", photoUrl: null, position: 0, firstName: null, lastName: null, isChair: false, panel: "all" as const },
    { id: "j2", name: "B", photoUrl: null, position: 1, firstName: null, lastName: null, isChair: false, panel: "all" as const },
  ];
  const entries = [
    { id: "e2", name: "Two", photoUrl: null, position: 1 },
    { id: "e1", name: "One", photoUrl: null, position: 0 },
    { id: "e3", name: "Three", photoUrl: null, position: 2 },
  ];

  it("lists one judge's scores in running order, whoever scored higher", () => {
    const scores = [
      { entryId: "e2", judgeId: "j1", value: 9.5 },
      { entryId: "e1", judgeId: "j1", value: 7 },
      { entryId: "e1", judgeId: "j2", value: 10 },
    ];
    const rows = judgeSheet({ activity: activityFixture(), judges, entries, scores, rounds: [] }, "j1");
    expect(rows.map((r) => [r.number, r.entry.name, r.value])).toEqual([
      [1, "One", 7],
      [2, "Two", 9.5],
      [3, "Three", null],
    ]);
    expect(rows.every((r) => r.points.length === 0)).toBe(true);
  });

  it("gives each criterion's points with criteria scoring", () => {
    const activity = activityFixture({
      scoringMode: "criteria",
      criteria: [
        { id: "poise", name: "Poise", max: 40 },
        { id: "wit", name: "Wit", max: 60 },
      ],
    });
    const scores = [
      { entryId: "e1", judgeId: "j2", value: 88.5, breakdown: { wit: 52.5, poise: 36 } },
      { entryId: "e2", judgeId: "j2", value: 70, breakdown: null },
    ];
    const rows = judgeSheet({ activity, judges, entries, scores, rounds: [] }, "j2");
    expect(rows.map((r) => [r.entry.name, r.points, r.value])).toEqual([
      ["One", [36, 52.5], 88.5],
      ["Two", [null, null], 70],
      ["Three", [null, null], null],
    ]);
  });

  it("keeps a pageant candidate's number through the cuts", () => {
    const pool = [{ id: "e3", name: "Three", photoUrl: null, position: 2, number: 3 }];
    const rows = judgeSheet({ activity: activityFixture(), judges, entries: pool, scores: [], rounds: [] }, "j1");
    expect(rows[0].number).toBe(3);
  });
});

describe("three decimal places", () => {
  const threeDp: ScoreRules = { min: 1, max: 10, decimals: 3 };

  it("types and accepts a third decimal place, and no fourth", () => {
    expect(press(["9", ".", "1", "2", "5", "7"], threeDp)).toBe("9.125");
    expect(parseScore("9.125", threeDp)).toEqual({ ok: true, value: 9.125 });
    expect(parseScore("9.1255", threeDp)).toEqual({ ok: false, error: "Use at most 3 decimal places." });
    expect(parseScore("10.001", threeDp)).toEqual({ ok: false, error: "Enter a score from 1 to 10." });
    expect(overMax("10.001", threeDp)).toBe(true);
  });

  it("averages exactly, rounding half up to the results' places", () => {
    const activity = activityFixture({ decimals: 3, resultDecimals: 2 });
    const judges = ["a", "b", "c"].map((id, i) => ({ id, name: id, photoUrl: null, position: i, firstName: null, lastName: null, isChair: false, panel: "all" as const }));
    const entries = [{ id: "e1", name: "Agila", photoUrl: null, position: 0 }];
    // 8.125 + 8.130 + 8.120 = 24.375, an average of exactly 8.125: shown as 8.13.
    const scores = [8.125, 8.13, 8.12].map((value, i) => ({ entryId: "e1", judgeId: judges[i].id, value }));
    const [row] = rankEntries(entries, judges, scores, activity);
    expect(row.average).toBe(8.13);
    expect(rankEntries(entries, judges, scores, { ...activity, resultDecimals: 3 })[0].average).toBe(8.125);
  });

  it("totals criteria points with three places", () => {
    const criteria = [
      { id: "a", name: "Poise", max: 40 },
      { id: "b", name: "Wit", max: 60 },
    ];
    expect(parseBreakdown({ a: "33.125", b: "50.375" }, criteria, 3)).toEqual({ ok: true, total: 83.5, breakdown: { a: 33.125, b: 50.375 } });
    expect(typedTotal({ a: "33.125", b: "" }, criteria, 3)).toBe(33.125);
  });
});

describe("liveStandings", () => {
  const rules = activityFixture();
  const judges = ["j1", "j2", "j3"].map((id, position) => ({ id, name: id, photoUrl: null, position, firstName: null, lastName: null, isChair: false, panel: "all" as const }));
  const entries = ["Ayla", "Bea", "Cora", "Dina", "Ella"].map((name, position) => ({ id: name, name, photoUrl: null, position }));
  const score = (entryId: string, values: number[]) => values.map((value, k) => ({ entryId, judgeId: `j${k + 1}`, value }));
  // Bea leads on one judge of three; Ayla, Cora and Dina are complete (Cora and Dina level); Ella has none.
  const scores = [...score("Ayla", [8, 9, 8.5]), ...score("Bea", [9.5]), ...score("Cora", [8, 8, 8]), ...score("Dina", [9, 7, 8])];
  const rows = liveStandings(rankEntries(entries, judges, scores, rules), judges.length);

  it("ranks only complete averages, ties sharing a place, then the rest without one", () => {
    expect(rows.map((r) => [r.entry.name, r.rank])).toEqual([
      ["Ayla", 1],
      ["Cora", 2],
      ["Dina", 2],
      ["Bea", null],
      ["Ella", null],
    ]);
  });

  it("with no judges, nothing has a place", () => {
    expect(liveStandings(rankEntries(entries, [], [], rules), 0).every((r) => r.rank === null)).toBe(true);
  });
});
