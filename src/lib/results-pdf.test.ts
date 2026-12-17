import type { ReactElement, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { activityFixture } from "./test-fixtures";
import type { Board } from "./types";

vi.mock("server-only", () => ({}));
const { ResultsDocument } = await import("./results-pdf");

/** Every string a document's elements print, its own components (Header, the sign-off) drawn out. */
function texts(node: ReactNode): string[] {
  if (node === null || node === undefined || typeof node === "boolean") return [];
  if (typeof node === "string" || typeof node === "number") return [String(node)];
  if (Array.isArray(node)) return node.flatMap(texts);
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (typeof element.type === "function") return texts((element.type as (props: unknown) => ReactNode)(element.props));
  return texts(element.props?.children);
}

const judge = (id: string, name: string, position: number) => ({ id, name, photoUrl: null, position, firstName: null, lastName: null, isChair: false, panel: "all" as const });

describe("the results PDF", () => {
  it("shows an event’s deductions in a column and lists each with what it was for", () => {
    const board: Board = {
      activity: activityFixture({
        kind: "event",
        resultDecimals: 2,
        deductionTypes: [
          { id: "late", name: "Late", perJudge: false },
          { id: "over", name: "Overtime", perJudge: true },
        ],
      }),
      judges: [judge("j1", "Ana", 0), judge("j2", "Ben", 1)],
      entries: [
        { id: "e1", name: "Agila", photoUrl: null, position: 0 },
        { id: "e2", name: "Bagwis", photoUrl: null, position: 1 },
      ],
      scores: [
        { entryId: "e1", judgeId: "j1", value: 9 },
        { entryId: "e1", judgeId: "j2", value: 8 },
        { entryId: "e2", judgeId: "j1", value: 8 },
        { entryId: "e2", judgeId: "j2", value: 8 },
      ],
      rounds: [],
      deductions: [
        { id: "d1", entryId: "e1", points: 1, reason: "Late", createdAt: "", perJudge: false },
        { id: "d2", entryId: "e2", points: 0.25, reason: "Overtime", createdAt: "", perJudge: true },
      ],
    };
    const printed = texts(ResultsDocument({ board, info: { generatedAt: "now", organizer: null }, corrections: null, details: null }));
    expect(printed).toContain("Deductions");
    // Agila: (17 − 1) ÷ 2 = 8.00, half a point off. Bagwis: 0.25 off each judge's 8.
    expect(printed).toEqual(expect.arrayContaining(["−0.50", "8.00", "−0.25", "7.75"]));
    expect(printed).toEqual(expect.arrayContaining(["No. 1 Agila", "Late, off the total raw score", "1 point", "No. 2 Bagwis", "Overtime, off each judge’s score", "0.25 points"]));
  });

  it("has no deductions column for an event without them", () => {
    const board: Board = {
      activity: activityFixture({ kind: "event" }),
      judges: [judge("j1", "Ana", 0)],
      entries: [{ id: "e1", name: "Agila", photoUrl: null, position: 0 }],
      scores: [{ entryId: "e1", judgeId: "j1", value: 9 }],
      rounds: [],
    };
    expect(texts(ResultsDocument({ board, info: { generatedAt: "now", organizer: null }, corrections: null, details: null }))).not.toContain("Deductions");
  });

  it("puts the judges, then the signatories, under one Certified correct", () => {
    const board: Board = {
      activity: activityFixture({ kind: "event" }),
      judges: [judge("j1", "Ana Cruz", 0)],
      entries: [{ id: "e1", name: "Agila", photoUrl: null, position: 0 }],
      scores: [{ entryId: "e1", judgeId: "j1", value: 9 }],
      rounds: [],
    };
    const signatories = [{ name: "Maria Reyes", designation: "Tabulator" }];
    const printed = texts(ResultsDocument({ board, info: { generatedAt: "now", organizer: null, signatories }, corrections: null, details: null }));
    expect(printed.filter((t) => t === "Certified correct")).toHaveLength(1);
    expect(printed).not.toContain("Tabulated by");
    // The sign-off comes last: the judge's name heads a column of the table before it.
    const at = (name: string) => printed.lastIndexOf(name);
    expect(at("Certified correct")).toBeLessThan(at("Ana Cruz"));
    expect(at("Ana Cruz")).toBeLessThan(at("Maria Reyes"));
  });
});
