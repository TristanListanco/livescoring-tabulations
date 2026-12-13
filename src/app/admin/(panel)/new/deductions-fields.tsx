"use client";

import { useRef } from "react";
import { MAX_REASON, MAX_VIOLATIONS } from "@/lib/pageant-setup";

/** An event's deduction as the create form holds it: its name, and whether it comes off each judge's score. */
export type DeductionDraft = { key: string; name: string; perJudge: boolean };

/** A draft's deductions: null when it has none (or was saved before they existed). */
export function openDeductions(value: unknown): DeductionDraft[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .filter((d): d is { name?: unknown; perJudge?: unknown } => typeof d === "object" && d !== null)
    .map((d, i) => ({ key: `deduction-${i}`, name: typeof d.name === "string" ? d.name : "", perJudge: d.perJudge === true }));
}

/** As the server takes them (see checkDeductionTypes): empty when the event has none. */
export const sentDeductions = (deductions: DeductionDraft[] | null) => (deductions ? JSON.stringify(deductions.map(({ name, perJudge }) => ({ name, perJudge }))) : "");

/**
 * An event's deductions: off, or on with each one named and how it counts. The organizer gives them at the desk,
 * typing the points: off the judges' scores added up (the total raw score), or off each judge's score.
 */
export function DeductionsFields({ value, onChange }: { value: DeductionDraft[] | null; onChange: (value: DeductionDraft[] | null) => void }) {
  const nextKey = useRef(value?.length ?? 0);
  const list = useRef<HTMLOListElement>(null);
  const blank = (): DeductionDraft => ({ key: `deduction-new-${nextKey.current++}`, name: "", perJudge: false });
  const patch = (key: string, p: Partial<DeductionDraft>) => value && onChange(value.map((d) => (d.key === key ? { ...d, ...p } : d)));
  return (
    <div className="mt-6 border-t border-line pt-6">
      <label className="flex max-w-xl items-start gap-3">
        <input type="checkbox" checked={value !== null} onChange={(e) => onChange(e.target.checked ? [blank()] : null)} className="mt-0.5 size-5 shrink-0 accent-regal" />
        <span>
          <span className="font-semibold">Deductions</span>
          <span className="hint block">Points you take off an entry&apos;s score at the desk, for going over time, say. You type the points each time.</span>
        </span>
      </label>
      {value && (
        <div className="mt-4 ml-8">
          <ol ref={list} className="space-y-4">
            {value.map((d, i) => {
              const id = `deduction-${d.key}-`;
              return (
                <li key={d.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-2 sm:grid-cols-[minmax(0,20rem)_minmax(0,1fr)_auto]">
                  <div>
                    <label htmlFor={`${id}name`} className="sr-only">
                      Deduction {i + 1}
                    </label>
                    <input
                      id={`${id}name`}
                      value={d.name}
                      maxLength={MAX_REASON}
                      onChange={(e) => patch(d.key, { name: e.target.value })}
                      placeholder={["e.g. Overtime", "e.g. Late"][i] ?? `Deduction ${i + 1}`}
                      className="field"
                    />
                  </div>
                  <fieldset className="row-start-2 sm:row-start-auto">
                    <legend className="sr-only">How {d.name.trim() || `deduction ${i + 1}`} counts</legend>
                    <div className="flex flex-col gap-1.5 text-[15px]">
                      <label className="flex items-center gap-2.5">
                        <input type="radio" name={`${id}kind`} checked={!d.perJudge} onChange={() => patch(d.key, { perJudge: false })} className="size-5" />
                        Off the total raw score
                      </label>
                      <label className="flex items-center gap-2.5">
                        <input type="radio" name={`${id}kind`} checked={d.perJudge} onChange={() => patch(d.key, { perJudge: true })} className="size-5" />
                        Off each judge&apos;s score
                      </label>
                    </div>
                  </fieldset>
                  <button
                    type="button"
                    className="btn btn-sm col-start-2 row-start-1 justify-self-start px-2 text-prussian/75 hover:bg-danger/10 hover:text-danger sm:col-start-auto sm:row-start-auto pointer-coarse:min-w-11"
                    onClick={() => onChange(value.filter((x) => x.key !== d.key))}
                    aria-label={`Remove deduction ${i + 1}${d.name.trim() ? `, ${d.name.trim()}` : ""}`}
                  >
                    <svg viewBox="0 0 16 16" className="size-4" aria-hidden>
                      <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                    </svg>
                  </button>
                </li>
              );
            })}
          </ol>
          <p className="hint mt-3 max-w-[65ch]">
            With three judges, 3 points off the total raw score take 1 off the result; 3 points off each judge&apos;s score take all 3 off
            it.
          </p>
          <button
            type="button"
            className="btn btn-quiet btn-sm mt-3"
            onClick={() => {
              onChange([...value, blank()]);
              // Straight to the new deduction's name.
              requestAnimationFrame(() => list.current?.querySelector<HTMLInputElement>("li:last-child input")?.focus());
            }}
            disabled={value.length >= MAX_VIOLATIONS}
          >
            Add a deduction
          </button>
        </div>
      )}
    </div>
  );
}
