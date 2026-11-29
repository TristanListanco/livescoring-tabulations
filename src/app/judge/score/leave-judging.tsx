"use client";

import { useEffect, useRef, useState } from "react";
import { JUDGE_DIALOG_BUTTON } from "./scoring-panel";

/** Marks the history entry the judge arrived on, under the one pushed over it (see LeaveJudging). */
const BASE = "tabulousJudgeBase";
/** How long Leave waits for Back to take the judge somewhere, before taking it that there's nowhere to go. */
const LEAVE_WAIT_MS = 600;

/**
 * Asks before a judge leaves their screen once judging has started (`active`). Reloading, closing the tab or going to
 * another address gets the browser's own "Leave site?" prompt (iPhone and iPad Safari never show it). Back gets this
 * dialog on every browser: an entry is pushed over the one the judge arrived on, so Back lands on that one, still this
 * page, and asks. It's pushed at the judge's first tap or key, since browsers skip entries a page adds without one.
 * Rendered once beside the panel, not in it, so moving between a pageant's parts (?part= links, entries above the
 * pushed one) doesn't push again, and going back through them never asks.
 */
export function LeaveJudging({ active, judgeName }: { active: boolean; judgeName: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [asking, setAsking] = useState(false);
  const armed = useRef(false);
  const leaving = useRef(false);
  const waited = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (!active) return;
    leaving.current = false;
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (leaving.current) return;
      e.preventDefault();
      // Older browsers show the prompt only when returnValue is set.
      e.returnValue = "";
    };
    // Next.js keeps its own state in each entry: kept here, and copied into the pushed one (its pushState does that).
    const arm = () => {
      if (armed.current) return;
      armed.current = true;
      const state = window.history.state;
      if (!state?.[BASE]) window.history.replaceState({ ...state, [BASE]: true }, "");
      window.history.pushState(null, "", window.location.href);
    };
    const popped = () => {
      // Leaving: on back through this page's entries, until another page (or another site) is reached.
      if (leaving.current) {
        if (window.location.pathname === "/judge/score") window.history.back();
        return;
      }
      if (window.history.state?.[BASE]) setAsking(true);
    };
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("pointerdown", arm);
    window.addEventListener("keydown", arm);
    window.addEventListener("popstate", popped);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("pointerdown", arm);
      window.removeEventListener("keydown", arm);
      window.removeEventListener("popstate", popped);
    };
  }, [active]);

  useEffect(() => () => clearTimeout(waited.current), []);
  useEffect(() => {
    const dialog = ref.current;
    if (asking && active && dialog && !dialog.open) dialog.showModal();
    if ((!asking || !active) && dialog?.open) dialog.close();
  }, [asking, active]);

  const stay = () => {
    setAsking(false);
    window.history.pushState(null, "", window.location.href);
  };
  const leave = () => {
    setAsking(false);
    leaving.current = true;
    window.history.back();
    // Nothing to go back to (the screen opened in a tab of its own, say): the judge stays, and the next tap arms it again.
    waited.current = setTimeout(() => {
      leaving.current = false;
      armed.current = false;
    }, LEAVE_WAIT_MS);
  };

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        stay();
      }}
      aria-labelledby="leave-judging-title"
      aria-describedby="leave-judging-body"
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-3xl bg-mint p-0 text-prussian shadow-2xl"
    >
      <div className="px-6 pt-7 pb-6 text-center">
        <h2 id="leave-judging-title" className="title-sm">
          Leave judging?
        </h2>
        <p id="leave-judging-body" className="mt-3 text-prussian/75">
          You&apos;re still judging as {judgeName}. Keep this screen open to score each entry.
        </p>
      </div>
      <div className="flex flex-wrap gap-3 px-6 pb-6">
        <button type="button" className={`btn btn-quiet ${JUDGE_DIALOG_BUTTON}`} onClick={leave}>
          Leave
        </button>
        <button type="button" className={`btn btn-primary ${JUDGE_DIALOG_BUTTON}`} onClick={stay} autoFocus>
          Keep judging
        </button>
      </div>
    </dialog>
  );
}
