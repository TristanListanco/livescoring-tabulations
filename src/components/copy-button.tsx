"use client";

import { useState } from "react";

/** `ariaLabel`: a fuller name for screen readers when the visible label alone doesn't say what's copied; it starts with the label. */
export function CopyButton({
  value,
  label = "Copy",
  ariaLabel,
  className = "btn btn-quiet btn-sm min-w-20",
}: {
  value: string;
  label?: string;
  ariaLabel?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard is blocked on plain-http LAN addresses; the value stays visible to copy by hand.
    }
  };

  return (
    <button type="button" onClick={copy} className={className} aria-live="polite" aria-label={copied ? undefined : ariaLabel}>
      {copied ? (
        // Its words give way to a tick that draws itself, and "Copied".
        <span className="swap-in inline-flex items-center gap-1.5">
          <svg viewBox="0 0 16 16" className="toast-tick size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path pathLength={1} d="M3.5 8.5l3 3 6-7" />
          </svg>
          Copied
        </span>
      ) : (
        label
      )}
    </button>
  );
}
