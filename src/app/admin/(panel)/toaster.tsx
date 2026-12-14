"use client";

import { unstable_rethrow } from "next/navigation";
import { useEffect, useRef, useState } from "react";

type Toast = { id: number; text: string; leaving: boolean };

/** The panel's toaster, once it's on the page (see Toaster): one per panel, kept across its pages. */
let show: ((text: string) => void) | null = null;
let ids = 0;

/** Confirms something done (archived, deleted, saved), at the top of the panel, wherever the organizer goes next. */
export function toast(text: string) {
  show?.(text);
}

/**
 * A change saved from one of the panel's forms (a name, a photo, a setting): when it worked, a toast says so, in
 * `text` or else the server's own words, and the form keeps only its problems beside it. The result passes through.
 */
export function toastSaved<T extends { ok: boolean; message?: string } | null | undefined>(result: T, text?: string): T {
  if (result?.ok) toast((text ?? result.message ?? "Saved").replace(/\.$/, ""));
  return result;
}

/**
 * For an action that, when it works, goes on to another page (deleting an activity, creating one): its redirect is how
 * it says so, and that's when `text` shows. An error or a lost request goes on as before, with no toast.
 */
export async function toastOnRedirect<T>(action: Promise<T>, text: string): Promise<T> {
  try {
    return await action;
  } catch (error) {
    try {
      unstable_rethrow(error);
    } catch {
      toast(text);
    }
    throw error;
  }
}

const LEAVING_MS = 200;

type Held = { pointer: boolean; hidden: boolean };

/** Toasts wait while one is pointed at or the page is hidden: their animations, their time on screen too, stand still. */
function applyHold(list: HTMLElement | null, held: Held) {
  const still = held.pointer || held.hidden;
  for (const a of list?.getAnimations({ subtree: true }) ?? []) {
    if (still && a.playState === "running") a.pause();
    else if (!still && a.playState === "paused") a.play();
  }
}

/**
 * Toasts drop in at the top of the page, over its title rather than the buttons at the foot of a form, stay a few
 * seconds (longer while pointed at, or while the page is hidden) and lift away (see .toast in globals.css), the newest last, three at most. Centred on the page beside the
 * sidebar. Read out politely, not as a status the page's own messages compete with.
 */
export function Toaster() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const held = useRef<Held>({ pointer: false, hidden: false });
  useEffect(() => {
    show = (text) => setToasts((list) => [...list.slice(-2), { id: ++ids, text, leaving: false }]);
    const onVisibility = () => {
      held.current.hidden = document.hidden;
      applyHold(list.current, held.current);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      show = null;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  // One that arrives while they're held waits with them. Only a pointer that can hover holds them: on a touchscreen a
  // toast stays out of the way of a tap on what's under it.
  useEffect(() => applyHold(list.current, held.current), [toasts]);
  const point = (on: boolean) => {
    held.current.pointer = on;
    applyHold(list.current, held.current);
  };
  // Its time is up (see .toast): it lifts away, then goes.
  const leave = (id: number) => {
    setToasts((list) => list.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), LEAVING_MS);
  };

  return (
    <div ref={list} aria-live="polite" className="toaster pointer-events-none fixed inset-x-0 top-4 z-50 flex flex-col items-center gap-2 px-4 lg:top-6">
      {toasts.map((t) => (
        <p
          key={t.id}
          onPointerEnter={() => point(true)}
          onPointerLeave={() => point(false)}
          onAnimationEnd={(e) => e.animationName === "toast-life" && leave(t.id)}
          className={`toast flex [@media(hover:hover)]:pointer-events-auto max-w-full items-center gap-2.5 rounded-full bg-prussian py-2.5 pr-5 pl-2.5 text-[15px] font-semibold text-mint shadow-[0_12px_32px_rgb(11_37_69/0.28)] ${t.leaving ? "toast-leaving" : ""}`}
        >
          <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-mint/15">
            <svg viewBox="0 0 16 16" className="toast-tick size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path pathLength={1} d="M3.5 8.5l3 3 6-7" />
            </svg>
          </span>
          <span className="min-w-0 truncate">{t.text}</span>
        </p>
      ))}
    </div>
  );
}
