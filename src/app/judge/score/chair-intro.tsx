"use client";

import { useEffect, useRef } from "react";
import { useDeviceSetting } from "@/lib/use-device-setting";

/** Where the chair moves the judges from entry to entry: whether it's this judge, the chair's name, and what it's remembered by. */
export type ChairMoves = { me: boolean; name: string | null; key: string };

/**
 * Once judging is under way where the chair moves everyone from entry to entry, each judge is told so, once per session
 * on this device: the others that they wait for the chair, and the chair that it's theirs to do.
 */
export function ChairIntro({ chair }: { chair: ChairMoves }) {
  const [seen, setSeen] = useDeviceSetting(`livescoring:chair-intro:${chair.key}`, false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!seen && !ref.current?.open) ref.current?.showModal();
  }, [seen]);
  if (seen) return null;
  const name = chair.name ?? "The chair";
  return (
    <dialog
      ref={ref}
      aria-labelledby="chair-intro-title"
      aria-describedby="chair-intro-text"
      onClose={() => setSeen(true)}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-3xl bg-mint p-0 text-prussian shadow-2xl"
    >
      <div className="px-6 pt-6 pb-5">
        <h2 id="chair-intro-title" className="title-sm">
          {chair.me ? "You move to each entry" : `${name} moves to each entry`}
        </h2>
        <p id="chair-intro-text" className="mt-3 leading-relaxed text-prussian/80">
          {chair.me
            ? "As the chair, you move everyone to the next entry from your screen once every judge has scored it. No other judge can, only the organizer. Your screen shows who has scored."
            : `Once you've scored an entry, wait: ${chair.name ?? "the chair"}, the chair, moves everyone to the next one once every judge has scored it. The organizer can too.`}
        </p>
        <form method="dialog">
          <button type="submit" className="btn btn-primary mt-6 h-12 w-full" autoFocus>
            Got it
          </button>
        </form>
      </div>
    </dialog>
  );
}
