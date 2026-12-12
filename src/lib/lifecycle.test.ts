import { describe, expect, it } from "vitest";
import {
  canApprove,
  canMove,
  canReset,
  canMoveSegment,
  editable,
  hasLedWall,
  phaseOf,
  runningSegment,
  scoresGoOutLive,
  segmentPhase,
  SESSION_MOVES,
  type Move,
  type Phase,
  type SegmentMove,
} from "./lifecycle";
import type { SessionState } from "./types";

const at = (sessionState: SessionState, extra: { sessionStartedAt?: string | null; signedOffAt?: string | null; archivedAt?: string | null } = {}) => ({
  sessionState,
  sessionStartedAt: null,
  signedOffAt: null,
  archivedAt: null,
  ...extra,
});
const T = "2026-11-11T09:00:00Z";

/** One activity in each phase. */
const PHASES: Record<Phase, ReturnType<typeof at>> = {
  setup: at("draft"),
  "setup-after-reset": at("draft", { sessionStartedAt: T }),
  live: at("live", { sessionStartedAt: T }),
  deliberation: at("deliberation", { sessionStartedAt: T }),
  ended: at("ended", { sessionStartedAt: T }),
  "signed-off": at("ended", { sessionStartedAt: T, signedOffAt: T }),
  archived: at("ended", { sessionStartedAt: T, archivedAt: T }),
};

describe("phaseOf", () => {
  it("names every phase from the columns that store it", () => {
    for (const [phase, activity] of Object.entries(PHASES)) expect(phaseOf(activity)).toBe(phase);
  });
  it("calls an archived activity archived, whatever else it says", () => {
    expect(phaseOf(at("ended", { signedOffAt: T, archivedAt: T }))).toBe("archived");
  });
});

describe("SESSION_MOVES", () => {
  /** Each move, and the phases it may start from: the rules the server actions applied one by one before. */
  const allowed: Record<Move, Phase[]> = {
    start: ["setup", "setup-after-reset"],
    deliberate: ["live"],
    end: ["live", "deliberation"],
    redeliberate: ["signed-off"],
    reset: ["setup", "setup-after-reset", "live", "deliberation", "ended", "signed-off"],
    archive: ["ended", "signed-off"],
  };
  it("allows each move from exactly its phases", () => {
    for (const move of Object.keys(SESSION_MOVES) as Move[]) {
      for (const [phase, activity] of Object.entries(PHASES)) expect([move, phase, canMove(activity, move)]).toEqual([move, phase, allowed[move].includes(phase as Phase)]);
    }
  });
  it("never goes back to live once judging has ended or from a deliberation, and changes nothing archived", () => {
    for (const phase of ["deliberation", "ended", "signed-off"] as const) {
      const toLive = (Object.keys(SESSION_MOVES) as Move[]).filter((m) => SESSION_MOVES[m].to === "live" && canMove(PHASES[phase], m));
      expect([phase, toLive]).toEqual([phase, []]);
    }
    for (const move of Object.keys(SESSION_MOVES) as Move[]) expect(canMove(PHASES.archived, move)).toBe(false);
  });
});

describe("editable", () => {
  it("keeps the panel and the scoring rules for before judging first starts, even after a reset", () => {
    expect(editable(PHASES.setup, "judges")).toBe(true);
    expect(editable(PHASES.setup, "rules")).toBe(true);
    for (const phase of ["setup-after-reset", "live", "deliberation", "ended", "signed-off", "archived"] as Phase[]) {
      expect(editable(PHASES[phase], "judges")).toBe(false);
      expect(editable(PHASES[phase], "rules")).toBe(false);
    }
  });
  it("lets the running order, program and guides change before the start and again after a reset", () => {
    for (const part of ["order", "program", "guides"] as const) {
      expect(editable(PHASES.setup, part)).toBe(true);
      expect(editable(PHASES["setup-after-reset"], part)).toBe(true);
      expect(editable(PHASES.live, part)).toBe(false);
    }
  });
  it("lets entries and the judges' options change until judging ends", () => {
    for (const part of ["entries", "judgeOptions"] as const) {
      expect(editable(PHASES.deliberation, part)).toBe(true);
      expect(editable(PHASES.ended, part)).toBe(false);
      expect(editable(PHASES.archived, part)).toBe(false);
    }
  });
  it("lets an event's deductions be given until judging ends, before any deliberation", () => {
    for (const phase of ["setup", "setup-after-reset", "live"] as Phase[]) expect(editable(PHASES[phase], "deductions")).toBe(true);
    for (const phase of ["deliberation", "ended", "signed-off", "archived"] as Phase[]) expect(editable(PHASES[phase], "deductions")).toBe(false);
  });

  it("lets a deliberated event's special awards change until its deliberation starts, and a live one's until it's archived", () => {
    expect(editable(PHASES.live, "awards")).toBe(true);
    for (const phase of ["deliberation", "ended", "signed-off", "archived"] as Phase[]) expect(editable(PHASES[phase], "awards")).toBe(false);
    expect(editable({ ...PHASES.ended, liveScoring: true }, "awards")).toBe(true);
    expect(editable({ ...PHASES.archived, liveScoring: true }, "awards")).toBe(false);
  });
});

describe("a pageant's segments", () => {
  const pageant = (sessionState: SessionState, preliminaryEndedAt: string | null = null, properStartedAt: string | null = null) => ({
    ...at(sessionState, { sessionStartedAt: sessionState === "draft" ? null : T }),
    kind: "pageant" as const,
    preliminaryEndedAt,
    properStartedAt,
  });
  /** A pageant at each point of its show. */
  const SHOW = {
    setup: pageant("draft"),
    preliminary: pageant("live"),
    between: pageant("live", T),
    proper: pageant("live", T, T),
    ended: pageant("ended", T, T),
    paused: { ...pageant("live", T), pausedAt: T },
  };

  it("runs the preliminary, then pageant proper, each from its own start", () => {
    const phases = Object.fromEntries(Object.entries(SHOW).map(([k, a]) => [k, [segmentPhase(a, "preliminary"), segmentPhase(a, "proper"), runningSegment(a)]]));
    expect(phases).toEqual({
      setup: ["setup", "setup", null],
      preliminary: ["live", "setup", "preliminary"],
      between: ["ended", "setup", null],
      proper: ["ended", "live", "proper"],
      ended: ["ended", "ended", null],
      paused: ["ended", "setup", null],
    });
  });

  it("ends the preliminary while it runs, and reopens it, starts pageant proper or pauses only between the two", () => {
    // Paused, nothing moves but resuming it.
    const allowed: Record<SegmentMove, (keyof typeof SHOW)[]> = {
      endPreliminary: ["preliminary"],
      reopenPreliminary: ["between"],
      startProper: ["between"],
      pause: ["between"],
      resume: ["paused"],
    };
    for (const move of Object.keys(allowed) as SegmentMove[]) {
      for (const [point, activity] of Object.entries(SHOW)) expect([move, point, canMoveSegment(activity, move)]).toEqual([move, point, allowed[move].includes(point as keyof typeof SHOW)]);
    }
  });

  it("keeps pageant proper's judges and program open until it starts, and the preliminary's until the start", () => {
    for (const part of ["judges", "program"] as const) {
      expect(editable(SHOW.setup, part, "preliminary")).toBe(true);
      expect(editable(SHOW.preliminary, part, "preliminary")).toBe(false);
      expect(editable(SHOW.preliminary, part, "proper")).toBe(true);
      expect(editable(SHOW.between, part, "proper")).toBe(true);
      expect(editable(SHOW.proper, part, "proper")).toBe(false);
      expect(editable(SHOW.ended, part, "proper")).toBe(false);
      // Not a segment's: the whole panel, as before.
      expect(editable(SHOW.preliminary, part)).toBe(false);
    }
    // An event has no segments to open.
    expect(editable({ ...SHOW.preliminary, kind: "event" }, "judges", "proper")).toBe(false);
  });

  it("resets one segment's scores: the preliminary until pageant proper starts, pageant proper once it has", () => {
    const resets = Object.fromEntries(Object.entries(SHOW).map(([k, a]) => [k, (["all", "preliminary", "proper"] as const).filter((scope) => canReset(a, scope))]));
    expect(resets).toEqual({
      setup: ["all"],
      preliminary: ["all", "preliminary"],
      between: ["all", "preliminary"],
      proper: ["all", "proper"],
      ended: ["all", "proper"],
      paused: ["all"],
    });
    expect(canReset({ ...SHOW.ended, archivedAt: T }, "proper")).toBe(false);
    expect(canReset({ ...SHOW.preliminary, kind: "event" }, "preliminary")).toBe(false);
  });
});

describe("modes", () => {
  it("sends scores out live for a pageant or an event with live scoring, which have an LED wall until archived", () => {
    expect(scoresGoOutLive({ kind: "pageant", liveScoring: false })).toBe(true);
    expect(scoresGoOutLive({ kind: "event", liveScoring: true })).toBe(true);
    expect(scoresGoOutLive({ kind: "event", liveScoring: false })).toBe(false);
    expect(hasLedWall({ kind: "event", liveScoring: true, archivedAt: null })).toBe(true);
    expect(hasLedWall({ kind: "event", liveScoring: true, archivedAt: T })).toBe(false);
    expect(hasLedWall({ kind: "event", liveScoring: false, archivedAt: null })).toBe(false);
  });
  it("approves only a device still waiting", () => {
    expect(canApprove("pending")).toBe(true);
    expect(canApprove("approved")).toBe(false);
    expect(canApprove("revoked")).toBe(false);
  });
});
