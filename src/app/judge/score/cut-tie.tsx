"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { listNames } from "@/lib/names";
import { ordinal } from "@/lib/ties";
import { breakCutTie } from "../actions";

/** A cut whose tie the chair breaks: who's tied, never their scores or totals. */
export type CutTieView = {
  roundId: string;
  /** How many go through. */
  size: number;
  final: boolean;
  ties: { key: string; place: number; places: number; onTheLine: boolean; candidates: { id: string; name: string; number: number }[] }[];
  /** The chair's picks as sent, while they still fit these ties; null before. */
  sent: string[][] | null;
};

const BUTTON = "btn h-auto min-h-12 gap-2 rounded-[1.75rem] px-4 py-2 text-left leading-snug whitespace-normal";

/**
 * A tie at a cut, broken by the chair of the board of judges once every score it counts is in and signed off: they tap
 * who goes through (or, for a placement, the tied candidates in the order they place) and send it to the organizer,
 * who confirms the cut in that order. Sent again, it replaces the first, until the cut is confirmed.
 */
export function ChairBreaksTie({ cut }: { cut: CutTieView }) {
  const [picks, setPicks] = useState<string[][]>(() => cut.sent ?? cut.ties.map(() => []));
  const ready = cut.ties.every((t, i) => picks[i].length === t.places);
  const sent = cut.sent !== null && cut.sent.every((p, i) => p.join() === picks[i].join());
  const nameOf = new Map(cut.ties.flatMap((t) => t.candidates).map((c) => [c.id, `No. ${c.number} ${c.name}`]));
  const line = `Top ${cut.size}`;

  const toggle = (i: number, id: string) =>
    setPicks((all) =>
      all.map((p, k) => (k !== i ? p : p.includes(id) ? p.filter((x) => x !== id) : p.length < cut.ties[i].places ? [...p, id] : p)),
    );

  return (
    <section aria-labelledby="cut-tie" className="mt-5 w-full judge-card p-5 text-left">
      <h2 id="cut-tie" className="title-sm">
        Break the tie {cut.final ? "in the final placements" : `at the ${line}`}
      </h2>
      <p className="mt-1 text-powder">Every score it counts is in. As the chair of the board of judges you decide, and the organizer confirms the cut.</p>
      {cut.ties.map((tie, i) => (
        <fieldset key={tie.key} className="mt-4">
          <legend className="font-semibold">
            {listNames(tie.candidates)} are tied{" "}
            {!tie.onTheLine
              ? `for ${ordinal(tie.place)}. Tap them in the order they place.`
              : cut.final
                ? `for ${ordinal(tie.place)}, and only ${tie.places === 1 ? "one places" : `${tie.places} place`}. Choose ${tie.places === 1 ? "the one who places" : "them in the order they place"}.`
                : `on the ${line} line. Choose the ${tie.places === 1 ? "one who goes" : `${tie.places} who go`} through.`}
          </legend>
          <div className="mt-3 flex flex-wrap gap-2">
            {tie.candidates.map((c) => {
              const at = picks[i].indexOf(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={at >= 0}
                  onClick={() => toggle(i, c.id)}
                  className={`${BUTTON} ${at >= 0 ? "bg-mint text-prussian hover:bg-white" : "border border-oxford text-mint hover:bg-oxford"}`}
                >
                  {/* In the final cut the order is the placement, on the line too. */}
                  {at >= 0 && <span className="tabular text-xs font-bold">{tie.onTheLine && !cut.final ? "Through" : ordinal(tie.place + at)}</span>}
                  No. {c.number} {c.name}
                </button>
              );
            })}
          </div>
          <p className="tabular mt-2 text-sm text-powder">
            {picks[i].length} of {tie.places} chosen
          </p>
        </fieldset>
      ))}
      <ConfirmDialog
        triggerLabel={sent ? "Sent to the organizer" : cut.sent ? "Send the change" : "Send to the organizer"}
        triggerClassName="btn mt-5 h-auto min-h-14 w-full rounded-[1.75rem] bg-mint py-2 text-lg text-prussian hover:bg-white disabled:bg-oxford disabled:text-powder disabled:opacity-100"
        triggerDisabled={!ready || sent}
        title="Break the tie this way?"
        confirmLabel="Send"
        onConfirm={() => breakCutTie(cut.roundId, picks).catch(() => ({ ok: false as const, error: "That didn't go through. Check your connection and try again." }))}
      >
        {cut.ties.map((tie, i) => {
          const left = tie.candidates.filter((c) => !picks[i].includes(c.id));
          return (
            <p key={tie.key}>
              {tie.onTheLine && !cut.final
                ? `Through: ${listNames(picks[i].map((id) => ({ name: nameOf.get(id) ?? id })))}.`
                : `In order: ${picks[i].map((id) => nameOf.get(id)).join(", then ")}.`}
              {tie.onTheLine && cut.final && left.length > 0 && ` ${listNames(left.map((c) => ({ name: nameOf.get(c.id) ?? c.name })))} ${left.length === 1 ? "doesn't" : "don't"} place.`}
            </p>
          );
        })}
        <p className="mt-2">The organizer confirms the cut in this order. You can change it until they do.</p>
      </ConfirmDialog>
      <p role="status" className="mt-3 text-sm text-powder empty:hidden">
        {sent ? "Sent. The organizer confirms the cut." : ""}
      </p>
    </section>
  );
}
