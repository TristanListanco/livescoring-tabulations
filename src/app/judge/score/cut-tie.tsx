"use client";

import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/avatar";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { listNames } from "@/lib/names";
import { placeTitle, placing, tapPick } from "@/lib/pageant";
import { breakCutTie } from "../actions";

/** A cut whose tie the chair breaks: who's tied, never their scores or totals. */
export type CutTieView = {
  roundId: string;
  /** How many go through. */
  size: number;
  final: boolean;
  ties: { key: string; place: number; places: number; onTheLine: boolean; candidates: { id: string; name: string; number: number; photoUrl: string | null }[] }[];
  /** The chair's picks as sent, while they still fit these ties; null before. */
  sent: string[][] | null;
  /** The chair sent picks for a tie a corrected score has changed since: they no longer count, and they choose again. */
  stale: boolean;
  /** The organizer has confirmed the cut in the chair's order: said until judges move on to another sub-activity. */
  confirmed: boolean;
  /** A score correction is still waiting: the tie can change, so nothing is sent until it's settled. */
  correctionOpen: boolean;
};

/**
 * A tied candidate as a choice: their photo (the chair knows them by face), number and name, what picking them means
 * under the name, and a fixed mark on the right, so nothing moves as they're picked. Picked, it takes a mint outline
 * and tint, leaving solid mint for Send alone.
 */
const ROW = "flex min-h-16 w-full items-center gap-3 rounded-2xl border px-3 py-2.5 text-left transition-colors";

type Tie = CutTieView["ties"][number];

/**
 * What a tie is, then what the chair does about it, in the pageant's own words: on a cut's line, who goes through; in
 * the final cut, the places (Winner, 1st Runner-up), on the line too, where only some of them place.
 */
function tieCopy(tie: Tie, cut: Pick<CutTieView, "final" | "size">): { fact: string; ask: string } {
  const names = listNames(tie.candidates);
  if (!cut.final) {
    return { fact: `${names} are tied on the Top ${cut.size} line.`, ask: tie.places === 1 ? "Choose the one who goes through." : `Choose the ${tie.places} who go through.` };
  }
  if (!tie.onTheLine) return { fact: `${names} are tied for ${placing(tie.place)}.`, ask: "Tap them in the order they place." };
  return tie.places === 1
    ? { fact: `${names} are tied for ${placing(tie.place)}, and only one of them places.`, ask: "Choose the one who places." }
    : { fact: `${names} are tied for ${placing(tie.place)}, and only ${tie.places} of them place.`, ask: `Choose the ${tie.places} who place, in the order they place.` };
}

/** What a corrected score changed about a tie: who's tied now that wasn't, and who isn't any more. */
function tieChange(from: CutTieView, to: CutTieView): string {
  const was = new Map(from.ties.flatMap((t) => t.candidates).map((c) => [c.id, c.name]));
  const now = new Map(to.ties.flatMap((t) => t.candidates).map((c) => [c.id, c.name]));
  const joined = [...now].filter(([id]) => !was.has(id)).map(([, name]) => ({ name }));
  const left = [...was].filter(([id]) => !now.has(id)).map(([, name]) => ({ name }));
  return [
    "A score correction changed the tie.",
    joined.length ? `${listNames(joined)} ${joined.length === 1 ? "is" : "are"} tied now too.` : "",
    left.length ? `${listNames(left)} ${left.length === 1 ? "isn't" : "aren't"} tied any more.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * A tie the chair had on their screen that the scores no longer have (a corrected score settled it): said once, so the
 * card doesn't just go, until they've read it.
 */
export function TieSettled({ cut, onDone }: { cut: CutTieView; onDone: () => void }) {
  const line = cut.final ? "in the final placements" : `at the Top ${cut.size}`;
  return (
    <section aria-labelledby="tie-settled" className="mt-5 w-full judge-card p-5 text-left">
      <h2 id="tie-settled" className="title-sm">
        No tie {line} any more
      </h2>
      <p role="status" className="mt-2 text-pretty text-powder">
        The scores no longer tie {line}, so there&apos;s nothing for you to break. The organizer confirms{" "}
        {cut.final ? "the final placements" : "the cut"}.
      </p>
      <button type="button" onClick={onDone} className="btn mt-4 h-auto min-h-12 rounded-[1.75rem] border border-powder/60 px-6 text-mint hover:bg-oxford">
        OK
      </button>
    </section>
  );
}

/** A tick in a mint disc: what was sent, and what was confirmed. */
function Done() {
  return (
    <span aria-hidden className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-mint text-prussian">
      <svg viewBox="0 0 16 16" className="size-4">
        <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

/** A tie as picked: who goes through and who doesn't, or each place by name and who doesn't place. */
/** Text with each runner-up's title kept on one line: a break at its hyphen ("2nd Runner-" / "up") splits the place. */
function Placed({ text }: { text: string }) {
  return text.split(/(\S+ Runner-up)/).map((part, i) => (i % 2 ? <span key={i} className="whitespace-nowrap">{part}</span> : part));
}

function outcome(tie: Tie, picked: string[], final: boolean, name: (id: string) => string): string {
  const out = tie.candidates.filter((c) => !picked.includes(c.id));
  const chosen = final
    ? picked.map((id, k) => `${placeTitle(tie.place + k)}: ${name(id)}.`).join(" ")
    : `${listNames(picked.map((id) => ({ name: name(id) })))} ${picked.length === 1 ? "goes" : "go"} through.`;
  return out.length ? `${chosen} ${listNames(out.map((c) => ({ name: name(c.id) })))} ${out.length === 1 ? "doesn't" : "don't"} ${final ? "place" : "go through"}.` : chosen;
}

/**
 * A tie at a cut, broken by the chair of the board of judges once every score it counts is in and signed off: they tap
 * who goes through (or, for a placement, the tied candidates in the order they place) and send it to the organizer,
 * who confirms the cut in that order. Sent again, it replaces the first, until the cut is confirmed.
 */
export function ChairBreaksTie({ cut, changedFrom = null }: { cut: CutTieView; changedFrom?: CutTieView | null }) {
  const [picks, setPicks] = useState<string[][]>(() => cut.sent ?? cut.ties.map(() => []));
  // Once sent, the picks are shown as they stand, out of reach of a stray tap; Change brings them back to pick again.
  const [changing, setChanging] = useState(false);
  // A tap on a further candidate once every place is filled: which tie, to say how to swap.
  const [full, setFull] = useState<number | null>(null);
  const ready = cut.ties.every((t, i) => picks[i].length === t.places);
  const same = cut.sent !== null && cut.sent.every((p, i) => p.join() === picks[i].join());
  const nameOf = new Map(cut.ties.flatMap((t) => t.candidates).map((c) => [c.id, `No. ${c.number} ${c.name}`]));
  const line = `Top ${cut.size}`;
  const name = (id: string) => nameOf.get(id) ?? "a candidate";
  // Each pick in a final cut, as the place it takes: "No. 3 Cora Reyes as Winner".
  const placed = cut.ties.flatMap((tie, i) => picks[i].map((id, k) => ({ name: `${name(id)} as ${placeTitle(tie.place + k)}` })));
  // The confirmation names the outcome: who goes through a cut; in the final cut, who places where (each named while
  // that stays a title, else in its body).
  const title = cut.final
    ? placed.length <= 2
      ? `Send ${listNames(placed)}?`
      : "Send these placements to the organizer?"
    : `Send ${listNames(picks.flat().map((id) => ({ name: name(id) })))} through to the ${line}?`;

  const toggle = (i: number, id: string) => {
    const next = tapPick(cut.ties[i], picks[i], id);
    setFull(next ? null : i);
    if (next) setPicks((all) => all.map((q, k) => (k === i ? next : q)));
  };
  const send = async () => {
    const result = await breakCutTie(cut.roundId, picks).catch(() => ({ ok: false as const, error: "That didn't go through. Check your connection and try again." }));
    if (result.ok) setChanging(false);
    return result;
  };
  const what = cut.final ? "the final placements" : `the ${line}`;

  // Picking, sent, or confirmed by the organizer.
  const view = cut.confirmed ? "confirmed" : cut.sent && !changing ? "sent" : "picking";
  // Between picking and sent the button pressed goes with the view it was in, so focus moves to the card's heading
  // rather than falling back to the page. Not on first showing, nor when the organizer confirms: that's only said.
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(view);
  useEffect(() => {
    if (shown.current !== view && view !== "confirmed") heading.current?.focus();
    shown.current = view;
  }, [view]);
  // What the organizer has, tie by tie.
  const sentOutcome = cut.ties.map((tie, i) => (
    <p key={tie.key} className="mt-1 first:mt-0">
      <Placed text={outcome(tie, cut.sent?.[i] ?? [], cut.final, name)} />
    </p>
  ));

  return (
    <section aria-labelledby="cut-tie" className="mt-5 w-full judge-card p-5 text-left">
      <h2 id="cut-tie" ref={heading} tabIndex={-1} className="title-sm focus:outline-none">
        {/* Each view says where it stands: to do, done and waiting, then settled. */}
        {view === "confirmed"
          ? cut.final
            ? "Final placements confirmed"
            : `${line} confirmed`
          : view === "sent"
            ? "Sent to the organizer"
            : `Break the tie ${cut.final ? "in the final placements" : `at the ${line}`}`}
      </h2>
      {view === "confirmed" ? (
        // The end of it: the organizer confirmed the cut in the chair's order.
        <div role="status" className="mt-4 flex items-start gap-3">
          <Done />
          <div className="min-w-0">
            <p className="font-semibold">
              The organizer confirmed {what} as you sent {cut.final ? "them" : "it"}.
            </p>
            {cut.sent && <div className="mt-1 text-powder">{sentOutcome}</div>}
            {/* What happens now, so the decision doesn't end on a dead end. */}
            <p className="mt-3 text-pretty text-powder">
              {cut.final
                ? "That was the last decision of the pageant: the organizer announces the winners."
                : "The organizer announces who goes through. Your screen moves on when the next part starts."}
            </p>
          </div>
        </div>
      ) : view === "sent" ? (
        // Sent: what the organizer has, read-only, with the way to change it.
        <>
          <div role="status" className="mt-4 flex items-start gap-3">
            <Done />
            <div className="min-w-0 font-semibold">{sentOutcome}</div>
          </div>
          {/* Waiting on the organizer: a quiet sign of life until they confirm. */}
          <p className="mt-3 flex items-start gap-2.5 text-pretty text-powder">
            <span aria-hidden className="mt-2.5 flex shrink-0 gap-1">
              <span className="led-dot size-1.5 rounded-full bg-current" />
              <span className="led-dot size-1.5 rounded-full bg-current [animation-delay:.2s]" />
              <span className="led-dot size-1.5 rounded-full bg-current [animation-delay:.4s]" />
            </span>
            <span>
              Waiting for the organizer to confirm {what}. You can change {cut.final ? "them" : "it"} until they do.
            </span>
          </p>
          <button
            type="button"
            onClick={() => {
              setPicks(cut.sent!);
              setChanging(true);
            }}
            className="btn mt-4 h-auto min-h-12 rounded-[1.75rem] border border-powder/60 px-5 text-mint hover:bg-oxford"
          >
            Change
          </button>
        </>
      ) : (
        <>
          {/* A corrected score changed the tie since the chair last saw it, or since they sent picks for it: said first. */}
          {(changedFrom || cut.stale) && (
            <p role="status" className="mt-3 text-sm text-pretty">
              <span className="font-semibold text-mint">{changedFrom ? tieChange(changedFrom, cut) : "A score correction changed the tie."}</span>{" "}
              <span className="text-powder">
                {cut.stale ? "What you sent no longer counts, so the organizer is waiting for you again. Choose again." : "Choose again."}
              </span>
            </p>
          )}
          {cut.ties.map((tie, i) => {
            const { fact, ask } = tieCopy(tie, cut);
            return (
              <fieldset key={tie.key} className="mt-4" aria-describedby={`cut-tie-ask-${i}`}>
                {/* The fact, then what to do about it. */}
                <legend className="font-semibold text-pretty">{fact}</legend>
                <p id={`cut-tie-ask-${i}`} className="mt-1 text-pretty text-powder">
                  {ask}
                </p>
                <div className="mt-3 grid gap-2">
                  {tie.candidates.map((c) => {
                    const at = picks[i].indexOf(c.id);
                    const filled = picks[i].length === tie.places;
                    // In the final cut the order is the placement, named as the pageant announces it, on the line too.
                    // Once every place is filled, the rest are said to be out.
                    const status = at >= 0 ? (cut.final ? placeTitle(tie.place + at) : "Goes through") : filled ? (cut.final ? "Doesn't place" : "Doesn't go through") : "";
                    const statusId = `cut-tie-${i}-${c.id}`;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        aria-pressed={at >= 0}
                        aria-describedby={status ? statusId : undefined}
                        onClick={() => toggle(i, c.id)}
                        className={`${ROW} ${at >= 0 ? "border-mint bg-mint/10" : "border-powder/60 hover:bg-oxford"}`}
                      >
                        <Avatar name={c.name} src={c.photoUrl} size={48} square />
                        <span className="min-w-0 flex-1">
                          <span className="block leading-snug">
                            {/* On a picked row's mint tint powder falls under 4.5:1; mint at 75% keeps it readable and still under the name. */}
                            <span className={at >= 0 ? "text-mint/75" : "text-powder"}>No. {c.number}</span> <span className="font-semibold">{c.name}</span>
                          </span>
                          {/* Read out as the choice's description, not its name; its line is kept, so rows don't jump. */}
                          <span id={statusId} aria-hidden className={`block min-h-5 text-sm leading-5 ${at >= 0 ? "font-semibold text-mint" : "text-powder"}`}>
                            {status}
                          </span>
                        </span>
                        <span
                          aria-hidden
                          className={`flex size-7 shrink-0 items-center justify-center rounded-full ${at >= 0 ? "bg-mint text-prussian" : "border-2 border-powder/60"}`}
                        >
                          {/* In the final cut the mark is the place itself (W, then the runner-up's number), so the order shows
                              at a glance; going through a cut, a tick. */}
                          {at >= 0 &&
                            (cut.final ? (
                              <span className="tabular text-sm font-bold">{tie.place + at === 1 ? "W" : tie.place + at - 1}</span>
                            ) : (
                              <svg viewBox="0 0 16 16" className="size-4">
                                <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                              </svg>
                            ))}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {/* With more than one to pick (one shows by its mark), said as it changes: in the final cut, the places as
                    they stand, in order; going through a cut, how many are chosen. */}
                {tie.places > 1 && (
                  <p role="status" className={`mt-2 text-sm text-pretty ${cut.final && picks[i].length ? "font-semibold text-mint" : "tabular text-powder"}`}>
                    {cut.final && picks[i].length
                      ? <Placed text={picks[i].map((id, k) => `${placeTitle(tie.place + k)}: ${name(id)}.`).join(" ")} />
                      : `${picks[i].length} of ${tie.places} ${cut.final ? "placed" : "chosen"}.`}
                    {full === i && " Tap a chosen one to take it off first."}
                  </p>
                )}
              </fieldset>
            );
          })}
          {/* Changing what was sent: the organizer still has the first until the change is sent. */}
          {cut.sent && (
            <p role="status" className="mt-4 text-sm text-pretty text-powder">
              <span className="font-semibold text-mint">Not sent yet.</span> Until it is, the organizer has what you sent:{" "}
              <Placed text={cut.ties.map((tie, i) => outcome(tie, cut.sent![i], cut.final, name)).join(" ")} />
            </p>
          )}
          {/* A correction could change who's tied: nothing is sent until it's settled. */}
          {cut.correctionOpen && (
            <p role="status" className="mt-4 text-sm font-semibold text-mint">
              A score correction is still waiting, and it may change who&apos;s tied. You can send once it&apos;s settled.
            </p>
          )}
          <ConfirmDialog
            triggerLabel={cut.sent ? "Send the change" : "Send to the organizer"}
            triggerClassName="btn mt-5 h-auto min-h-14 w-full rounded-[1.75rem] bg-mint py-2 text-lg text-prussian hover:bg-white disabled:bg-oxford disabled:text-powder disabled:opacity-100"
            triggerDisabled={!ready || same || cut.correctionOpen}
            title={title}
            confirmLabel="Send"
            onConfirm={send}
          >
            {/* Each tie as it will stand: who goes through and who doesn't, or each place by name, and who doesn't place. */}
            {cut.ties.map((tie, i) => (
              <p key={tie.key} className="mt-2 first:mt-0">
                <Placed text={outcome(tie, picks[i], cut.final, name)} />
              </p>
            ))}
            <p className="mt-2">
              The organizer confirms {cut.final ? "the final placements" : "the cut"}. You can change {cut.final ? "them" : "it"} until they do.
            </p>
          </ConfirmDialog>
          {cut.sent && (
            <button
              type="button"
              onClick={() => {
                setPicks(cut.sent!);
                setChanging(false);
                setFull(null);
              }}
              className="btn mt-3 h-auto min-h-12 w-full rounded-[1.75rem] text-mint hover:bg-oxford"
            >
              Keep what I sent
            </button>
          )}
        </>
      )}
    </section>
  );
}
