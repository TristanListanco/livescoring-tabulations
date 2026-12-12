"use client";

import { useRef, useState, useTransition } from "react";
import { awardOptions, MAX_AWARD_NAME, MAX_AWARDS } from "@/lib/awards";
import { editable } from "@/lib/lifecycle";
import { reach } from "@/lib/reach";
import type { ActionResult, Activity, AwardCriterion, Round } from "@/lib/types";
import { setSpecialAwards } from "../../actions";
import { FormMessage } from "../form-message";
import { toastSaved } from "../toaster";

type Draft = { key: number; id: string; name: string; criteria: AwardCriterion[] };

const same = (a: AwardCriterion, b: AwardCriterion) => a.roundId === b.roundId && a.criterionId === b.criterionId;

/**
 * An event's special awards, in Settings: each a name and the criteria it adds up (see awards.ts). They change no
 * scores, so they can change until the deliberation starts (where their ties are broken), or with live scoring until
 * the event is archived. After that they show as they stand.
 */
export function SpecialAwards({ activity, rounds }: { activity: Activity; rounds: Round[] }) {
  const options = awardOptions({ activity, rounds });
  const nextKey = useRef(activity.specialAwards.length);
  const saved = activity.specialAwards.map((a, key) => ({ key, ...a }));
  const [awards, setAwards] = useState<Draft[]>(saved);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, startTransition] = useTransition();
  const sent = (list: Draft[]) => list.map(({ id, name, criteria }) => ({ id, name: name.trim(), criteria }));
  const dirty = JSON.stringify(sent(awards)) !== JSON.stringify(sent(saved));
  const patch = (key: number, p: Partial<Draft>) => setAwards((list) => list.map((a) => (a.key === key ? { ...a, ...p } : a)));
  const save = () =>
    startTransition(async () => {
      setResult(toastSaved(await reach(() => setSpecialAwards(activity.id, sent(awards))), "Special awards saved"));
    });

  if (!options.length) {
    return <p className="hint max-w-[65ch]">A special award adds up the points of a few criteria. This event isn&apos;t scored by criteria, so it has none to pick.</p>;
  }
  const locked = !editable(activity, "awards");
  return (
    <fieldset disabled={locked} className="max-w-2xl min-w-0">
      {locked && (
        <p className="hint mb-4">
          {activity.archivedAt ? "The event is archived, so its awards can't change." : "The deliberation has started, so the awards stay as they are: their ties are broken there."}
        </p>
      )}
      {awards.length === 0 && <p className="hint">None yet. An award ranks the entries on the criteria you pick, their points added up.</p>}
      <ol className="space-y-6">
        {awards.map((award, i) => {
          const id = `award-${award.key}`;
          return (
            <li key={award.key}>
              <fieldset className="rounded-xl border border-line p-4">
                <legend className="px-1 font-semibold">Award {i + 1}</legend>
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-56 flex-1">
                    <label htmlFor={`${id}-name`} className="label">
                      Name<span className="sr-only"> of award {i + 1}</span>
                    </label>
                    <input
                      id={`${id}-name`}
                      value={award.name}
                      maxLength={MAX_AWARD_NAME}
                      onChange={(e) => patch(award.key, { name: e.target.value })}
                      placeholder="e.g. Best in Presentation"
                      className="field"
                    />
                  </div>
                  <button type="button" className="btn btn-quiet btn-sm" onClick={() => setAwards((list) => list.filter((a) => a.key !== award.key))}>
                    Remove<span className="sr-only"> award {i + 1}</span>
                  </button>
                </div>
                <fieldset className="mt-4">
                  <legend className="label">Criteria it adds up</legend>
                  <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
                    {options.map((o) => (
                      <label key={`${o.roundId}:${o.criterionId}`} className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          className="size-5 shrink-0 accent-regal"
                          checked={award.criteria.some((c) => same(c, o))}
                          onChange={(e) =>
                            patch(award.key, {
                              criteria: e.target.checked
                                ? [...award.criteria, { roundId: o.roundId, criterionId: o.criterionId }]
                                : award.criteria.filter((c) => !same(c, o)),
                            })
                          }
                        />
                        <span>
                          {o.label} <span className="tabular text-sm text-prussian/70">({o.max} pts)</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </fieldset>
            </li>
          );
        })}
      </ol>
      <div className={`mt-4 flex flex-wrap items-center gap-3 ${locked ? "hidden" : ""}`}>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          disabled={awards.length >= MAX_AWARDS}
          onClick={() => setAwards((list) => [...list, { key: nextKey.current++, id: "", name: "", criteria: [] }])}
        >
          Add an award
        </button>
        {dirty && (
          <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={pending}>
            {pending ? "Saving…" : "Save awards"}
          </button>
        )}
        <FormMessage state={result?.ok ? null : result} small />
      </div>
    </fieldset>
  );
}
