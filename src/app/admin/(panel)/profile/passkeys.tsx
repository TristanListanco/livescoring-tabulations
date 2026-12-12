"use client";

import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { useState, useSyncExternalStore, useTransition } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import type { ActionResult } from "@/lib/types";
import { addPasskey, passkeyOptionsToAdd, removePasskey } from "../../passkey-actions";
import { FormMessage } from "../form-message";
import { toast } from "../toaster";

export type PasskeyInfo = { id: string; name: string; createdAt: string; lastUsedAt: string | null };

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });
const noSubscription = () => () => {};
/** On this device only: the server can't tell whether the browser makes passkeys, nor its time zone. */
const useOnDevice = () =>
  useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );

/**
 * Your passkeys: each signs in to this account without its password (the password still works). Adding one asks for
 * the password first; removing one stops it signing in.
 */
export function Passkeys({ passkeys, signOutNote }: { passkeys: PasskeyInfo[]; signOutNote: string }) {
  const onDevice = useOnDevice();
  const supported = onDevice && browserSupportsWebAuthn();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  const add = async (password: string): Promise<ActionResult> => {
    const options = await passkeyOptionsToAdd(password).catch(() => ({ ok: false as const, error: "That didn't go through. Try again." }));
    if (!options.ok) return options;
    let response;
    try {
      response = await startRegistration({ optionsJSON: options.options });
    } catch (error) {
      // Cancelled, or the device has this account's passkey already.
      return { ok: false, error: error instanceof Error && error.name === "InvalidStateError" ? "This device has a passkey for your account already." : "No passkey was added." };
    }
    const added = await addPasskey(response).catch(() => ({ ok: false as const, error: "That didn't go through. Try again." }));
    if (added.ok) toast("Passkey added");
    return added;
  };
  const remove = (p: PasskeyInfo) =>
    startTransition(async () => {
      const r = await removePasskey(p.id).catch(() => ({ ok: false as const, error: "That didn't go through. Try again." }));
      setResult(r.ok ? null : r);
      if (r.ok) toast(`${p.name || "Passkey"} removed`);
    });

  return (
    <div className="max-w-2xl">
      <p className="hint max-w-[65ch]">
        Sign in with your fingerprint, face or screen lock instead of your password. A passkey works on the address it was added on. {signOutNote}
      </p>
      {passkeys.length > 0 && (
        <ul aria-label="Your passkeys" className="mt-4 divide-y divide-line border-y border-line">
          {passkeys.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{p.name || "Passkey"}</p>
                <p className="hint">
                  {onDevice ? (
                    <>
                      Added <time dateTime={p.createdAt}>{dateFormat.format(new Date(p.createdAt))}</time>
                      {p.lastUsedAt ? (
                        <>
                          , last used <time dateTime={p.lastUsedAt}>{dateFormat.format(new Date(p.lastUsedAt))}</time>
                        </>
                      ) : (
                        ", not used yet"
                      )}
                    </>
                  ) : (
                    "Added"
                  )}
                </p>
              </div>
              <button type="button" className="btn btn-quiet btn-sm" disabled={pending} onClick={() => remove(p)}>
                Remove<span className="sr-only"> {p.name || "passkey"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-4">
        {supported ? (
          <ConfirmDialog
            triggerLabel="Add a passkey"
            triggerClassName="btn btn-quiet"
            title="Add a passkey"
            confirmLabel="Continue"
            passwordLabel="Your password"
            onConfirm={add}
          >
            Your password first. Then this device asks you to make the passkey: with your fingerprint, face or screen lock, or on your phone.
          </ConfirmDialog>
        ) : (
          onDevice && <p className="hint">This browser can&apos;t make passkeys here. Passkeys need a secure (https) address.</p>
        )}
        <FormMessage state={result} />
      </div>
    </div>
  );
}
