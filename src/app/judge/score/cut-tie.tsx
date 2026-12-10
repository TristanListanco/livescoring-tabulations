"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/avatar";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { listNames } from "@/lib/names";
import { placeChange, placesSwapped, placeTitle, placing, tapPick } from "@/lib/pageant";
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
 * A tied candidate as a choice, led by their photo (the chair knows them by face after hours of stage time): on a
 * phone a row for one hand, photo on the left and a fixed mark on the right; from 640px a tile, the photo across it
 * with the mark on its corner, like the line-up on stage. Number and name, then what picking them means, under the
 * photo or beside it. Picked, it takes a mint outline and tint, leaving solid mint for Send alone.
 */
const ROW =
  "relative flex w-full items-center gap-3 rounded-2xl border px-3 py-2.5 text-left transition-colors sm:flex-col sm:items-stretch sm:p-3";

/** The card's secondary actions (Change, OK, a swap): outlined, the same strength as an unpicked row's border. */
const SECONDARY = "btn h-auto min-h-12 rounded-[1.75rem] border border-powder/80 px-5 text-mint hover:bg-oxford";

/** News from a score correction, on the panel the judge screen gives correction news (as a judge's own request). */
const NOTICE = "rounded-xl bg-oxford px-4 py-3 text-pretty";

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
    // In the tie's place on the screen, so in its voice: it rises in, headed as the tie was.
    <section aria-labelledby="tie-settled" className="judge-arrive mt-5 w-full judge-card p-5 text-left sm:p-7">
      <h2 id="tie-settled" className="judge-title">
        No tie {line} any more
      </h2>
      <p role="status" className="mt-2 text-pretty text-powder">
        The scores no longer tie {line}, so there&apos;s nothing for you to break. The organizer confirms{" "}
        {cut.final ? "the final placements" : "the cut"}.
      </p>
      <button type="button" onClick={onDone} className={`${SECONDARY} mt-4 px-6`}>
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

/** Text with each runner-up's title kept on one line: a break at its hyphen ("2nd Runner-" / "up") splits the place. */
function Placed({ text }: { text: string }) {
  return text.split(/(\S+ Runner-up)/).map((part, i) => (i % 2 ? <span key={i} className="whitespace-nowrap">{part}</span> : part));
}

/**
 * The ties as decided, candidate by candidate as the picking showed them: photo, number and name, then how they finish
 * (through, or their place, in order), with those out after them, their photos dimmed (a photo only: dimmed initials
 * would be text under 4.5:1, and the line under the name says it). Read at a glance, not as a sentence to parse.
 */
function Outcome({ ties, picks, final }: { ties: Tie[]; picks: string[][]; final: boolean }) {
  const rows = ties.flatMap((tie, i) => [
    ...picks[i].flatMap((id, k) => {
      const c = tie.candidates.find((x) => x.id === id);
      return c ? [{ c, through: true, how: final ? placeTitle(tie.place + k) : "Goes through" }] : [];
    }),
    ...tie.candidates.filter((c) => !picks[i].includes(c.id)).map((c) => ({ c, through: false, how: final ? "Doesn't place" : "Doesn't go through" })),
  ]);
  return (
    <ul className="grid gap-3">
      {rows.map(({ c, through, how }) => (
        <li key={c.id} className="flex items-center gap-3">
          <Avatar name={c.name} src={c.photoUrl} size={44} square radius="0.625rem" className={`ring-1 ring-powder/20 ${through || !c.photoUrl ? "" : "opacity-50"}`} />
          <span className="min-w-0 leading-snug">
            <span className="block">
              <span className="text-powder">No. {c.number}</span> <span className="font-semibold">{c.name}</span>
            </span>
            <span className={`block text-sm ${through ? "font-semibold text-mint" : "text-powder"}`}>{how}</span>
          </span>
        </li>
      ))}
    </ul>
  );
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
  // In the final cut, what the last tap or swap did to a tie's places: said under it, since a place can change on a
  // candidate the chair didn't tap (one moving up, the last place filling itself).
  const [said, setSaid] = useState<{ tie: number; text: string } | null>(null);
  const ready = cut.ties.every((t, i) => picks[i].length === t.places);
  // Picks the server has taken but the page doesn't have yet (it refreshes over realtime): shown as sent meanwhile, so
  // the card never shows the earlier pick as sent, or the picking view as if nothing went. Once the page's copy changes,
  // it wins, as a saved score does.
  const [justSent, setJustSent] = useState<{ picks: string[][]; over: string } | null>(null);
  const pageSent = JSON.stringify(cut.sent);
  if (justSent && justSent.over !== pageSent) setJustSent(null);
  const sent = justSent && justSent.over === pageSent ? justSent.picks : cut.sent;
  const same = sent !== null && sent.every((p, i) => p.join() === picks[i].join());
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
    if (!next) return;
    setSaid(cut.final && cut.ties[i].places > 1 ? { tie: i, text: placeChange(cut.ties[i], picks[i], next, name, id) } : null);
    setPicks((all) => all.map((q, k) => (k === i ? next : q)));
  };
  // Two places filled in the final cut, traded in one tap rather than taken off and placed again.
  const swap = (i: number) => {
    const after = [...picks[i]].reverse();
    setFull(null);
    setSaid({ tie: i, text: placesSwapped(cut.ties[i], after, name) });
    setPicks((all) => all.map((q, k) => (k === i ? after : q)));
  };
  const send = async () => {
    const result = await breakCutTie(cut.roundId, picks).catch(() => ({ ok: false as const, error: "That didn't go through. Check your connection and try again." }));
    if (result.ok) {
      setJustSent({ picks, over: pageSent });
      setChanging(false);
    }
    return result;
  };
  const what = cut.final ? "the final placements" : `the ${line}`;
  // Who the picks leave out, across the ties: what the dialog's title doesn't already say.
  const out = cut.ties.flatMap((t, i) => t.candidates.filter((c) => !picks[i].includes(c.id)).map((c) => ({ name: name(c.id) })));
  // While changing, what the organizer has meanwhile: the ones through, or placed, only.
  const has = sent
    ? cut.final
      ? listNames(cut.ties.flatMap((tie, i) => sent[i].map((id, k) => ({ name: `${name(id)} as ${placeTitle(tie.place + k)}` }))))
      : `${listNames(sent.flat().map((id) => ({ name: name(id) })))} going through`
    : "";

  // Picking, sent, or confirmed by the organizer.
  const view = cut.confirmed ? "confirmed" : sent && !changing ? "sent" : "picking";
  // Between picking and sent the button pressed goes with the view it was in, so focus moves to the card's heading
  // rather than falling back to the page. Not on first showing, nor when the organizer confirms: that's only said.
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(view);
  useEffect(() => {
    if (shown.current !== view && view !== "confirmed") heading.current?.focus();
    shown.current = view;
  }, [view]);

  return (
    // The tie is the screen's moment: it rises in as a new candidate's name does when the organizer shows them (once, as
    // it appears; its views change in place), headed in the screen's display voice, since the screen's own heading
    // steps aside for it, with room around the photos from 640px.
    <section aria-labelledby="cut-tie" className="judge-arrive mt-5 w-full judge-card p-5 text-left sm:p-7">
      <h2 id="cut-tie" ref={heading} tabIndex={-1} className="judge-title focus:outline-none">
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
        // The end of it: the decision, as it stands now, then that it's as the chair sent it and what happens next.
        <div role="status" className="mt-5">
          {sent && <Outcome ties={cut.ties} picks={sent} final={cut.final} />}
          <div className="mt-5 flex items-start gap-3 text-pretty text-powder">
            <Done />
            <p>
              {sent ? `Exactly as you sent ${cut.final ? "them" : "it"}. ` : ""}
              {cut.final
                ? "That was the last decision of the pageant: the organizer announces the winners."
                : "The organizer announces who goes through. Your screen moves on when the next part starts."}
            </p>
          </div>
        </div>
      ) : view === "sent" ? (
        // Sent: what the organizer has, read-only, with the way to change it.
        <>
          <div role="status" className="mt-5">
            <Outcome ties={cut.ties} picks={sent!} final={cut.final} />
          </div>
          {/* Waiting on the organizer: a quiet sign of life until they confirm. */}
          <p className="mt-5 flex items-start gap-2.5 text-pretty text-powder">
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
              setPicks(sent!);
              setSaid(null);
              setChanging(true);
            }}
            className={`${SECONDARY} mt-4`}
          >
            Change
          </button>
        </>
      ) : (
        <>
          {/* A corrected score changed the tie since the chair last saw it, or since they sent picks for it: said first. */}
          {(changedFrom || cut.stale) && (
            <p role="status" className={`${NOTICE} mt-4`}>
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
                {/* From 640px, tiles side by side, up to four to a row, centred, and no wider than 14rem: the photos are
                    480px squares, so that keeps them sharp. The count sets the columns, not the width: a grid fitting
                    14rem columns would put three in two rows. */}
                <div
                  className="mt-3 grid gap-2 sm:mt-4 sm:grid-cols-[repeat(var(--tiles),minmax(0,14rem))] sm:justify-center sm:gap-3"
                  style={{ "--tiles": Math.min(tie.candidates.length, 4) } as CSSProperties}
                >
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
                        className={`${ROW} ${at >= 0 ? "border-mint bg-mint/10" : "border-powder/80 hover:bg-oxford"}`}
                      >
                        <span className="@container block w-18 shrink-0 sm:w-full">
                          {/* The stage photo's hairline, so a dark photo keeps its edge on the card. */}
                          <Avatar name={c.name} src={c.photoUrl} size="100cqi" square radius="0.75rem" className="ring-1 ring-powder/20" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block leading-snug">
                            {/* On a picked row's mint tint powder falls under 4.5:1; mint at 75% keeps it readable and still under the name. */}
                            <span className={at >= 0 ? "text-mint/75" : "text-powder"}>No. {c.number}</span> <span className="font-semibold">{c.name}</span>
                          </span>
                          {/* Read out as the choice's description, not its name. A tile keeps its line, so the row of tiles
                              doesn't grow as one is picked; a phone's row is as tall as its photo either way. */}
                          <span id={statusId} aria-hidden className={`block text-sm leading-5 sm:min-h-5 ${at >= 0 ? "font-semibold text-mint" : "text-powder"}`}>
                            {status}
                          </span>
                        </span>
                        <span
                          aria-hidden
                          // On a tile it sits on the photo's corner, with a backing that holds on a light photo.
                          className={`flex size-7 shrink-0 items-center justify-center rounded-full sm:absolute sm:top-5 sm:right-5 sm:size-8 sm:ring-2 sm:ring-prussian/60 ${
                            at >= 0 ? "bg-mint text-prussian" : "border-2 border-powder/80 sm:border-mint/80 sm:bg-prussian/70"
                          }`}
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
                {/* With more than one to pick (each tile says its own place), said as it changes: in the final cut what the
                    last tap did, then, until every place is filled, how many are. */}
                {tie.places > 1 && (
                  <p role="status" className="mt-2 text-sm text-pretty">
                    {said?.tie === i && (
                      <span className="font-semibold text-mint">
                        <Placed text={said.text} />{" "}
                      </span>
                    )}
                    {(said?.tie !== i || picks[i].length < tie.places) && (
                      <span className="tabular text-powder">
                        {picks[i].length} of {tie.places} {cut.final ? "placed" : "chosen"}.
                      </span>
                    )}
                    {full === i && <span className="text-powder"> Tap a chosen one to take it off first.</span>}
                  </p>
                )}
                {cut.final && tie.places === 2 && picks[i].length === 2 && (
                  <button
                    type="button"
                    onClick={() => swap(i)}
                    className={`${SECONDARY} mt-3`}
                  >
                    {/* One span: the button spaces its children apart, and Placed is several. */}
                    <span>
                      <Placed text={`Swap ${placeTitle(tie.place)} and ${placeTitle(tie.place + 1)}`} />
                    </span>
                  </button>
                )}
              </fieldset>
            );
          })}
          {/* Changing what was sent: once the picks differ from it, the organizer still has the first until the change is
              sent. Before that there's nothing unsent to speak of. */}
          {sent && !same && (
            <p role="status" className="mt-4 text-sm text-pretty text-powder">
              <span className="font-semibold text-mint">Not sent yet.</span> Until it is, the organizer has <Placed text={has} />.
            </p>
          )}
          {/* A correction could change who's tied: nothing is sent until it's settled. */}
          {cut.correctionOpen && (
            <p role="status" className={`${NOTICE} mt-4 font-semibold text-mint`}>
              A score correction is still waiting, and it may change who&apos;s tied. You can send once it&apos;s settled.
            </p>
          )}
          <ConfirmDialog
            triggerLabel={sent ? "Send the change" : "Send to the organizer"}
            triggerClassName="btn mt-5 h-auto min-h-14 w-full rounded-[1.75rem] bg-mint py-2 text-lg text-prussian hover:bg-white disabled:bg-oxford disabled:text-powder disabled:opacity-100 disabled:ring-1 disabled:ring-inset disabled:ring-powder/40"
            triggerDisabled={!ready || same || cut.correctionOpen}
            title={title}
            confirmLabel="Send"
            onConfirm={send}
          >
            {/* The title names who goes through, or who places where; the body adds what it doesn't: past two placements
                the placements themselves, in order, and who's left out. */}
            {cut.final && placed.length > 2 && (
              <ol className="grid gap-1">
                {cut.ties.flatMap((tie, i) =>
                  picks[i].map((id, k) => (
                    <li key={id}>
                      <Placed text={`${placeTitle(tie.place + k)}: ${name(id)}`} />
                    </li>
                  )),
                )}
              </ol>
            )}
            {out.length > 0 && (
              <p className="mt-2 first:mt-0">
                {listNames(out)} {out.length === 1 ? "doesn't" : "don't"} {cut.final ? "place" : "go through"}.
              </p>
            )}
            <p className="mt-2 first:mt-0">
              The organizer confirms {cut.final ? "the final placements" : "the cut"}. You can change {cut.final ? "them" : "it"} until they do.
            </p>
          </ConfirmDialog>
          {sent && (
            <button
              type="button"
              onClick={() => {
                setPicks(sent!);
                setChanging(false);
                setFull(null);
                setSaid(null);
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
