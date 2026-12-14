"use client";

import { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, startAuthentication, WebAuthnAbortService } from "@simplewebauthn/browser";
import { useActionState, useCallback, useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { Spinner } from "@/components/spinner";
import { SubmitButton } from "@/components/submit-button";
import { useRenewed } from "@/components/use-renewed";
import { login, type FormResult } from "../actions";
import { passkeySignInOptions, signInWithPasskey } from "../passkey-actions";
import { SIGNED_IN_KEY } from "../(panel)/fit-after-sign-in";

const noSubscription = () => () => {};

/** As the panel opens: a phone's keyboard closes first, so it doesn't open zoomed in on a field (see FitAfterSignIn). */
function signingIn() {
  (document.activeElement as HTMLElement | null)?.blur();
  try {
    sessionStorage.setItem(SIGNED_IN_KEY, "1");
  } catch {}
}

/**
 * Signing in with a passkey (once the database has them, `passkeys`): from its button, or from the email field's
 * suggestions where the browser offers passkeys there. Null where the browser can't use one (an http address).
 */
function usePasskeySignIn(passkeys: boolean, autofill: boolean) {
  const supported = useSyncExternalStore(noSubscription, browserSupportsWebAuthn, () => false) && passkeys;
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // fromField: offered in the email field's suggestions, waiting until one is picked (or the button takes over).
  const signIn = useCallback(async (fromField: boolean): Promise<void> => {
    const optionsJSON = await passkeySignInOptions().catch(() => null);
    if (!optionsJSON) {
      if (!fromField) setError("Passkeys can’t be used right now. Sign in with your password.");
      return;
    }
    let response;
    try {
      response = await startAuthentication({ optionsJSON, useBrowserAutofill: fromField });
    } catch (e) {
      // The button took over from the field's suggestions, or the person closed the prompt.
      if (!fromField && !(e instanceof Error && e.name === "AbortError")) setError("No passkey was used. Try again, or sign in with your password.");
      return;
    }
    setError(null);
    signingIn();
    const result = await signInWithPasskey(response).catch(() => ({ ok: false as const, error: "That didn’t go through. Try again." }));
    if (result && !result.ok) setError(result.error);
  }, []);

  // Offered in the email field's suggestions as the page opens, and again after a try that didn't sign in.
  const offerInField = useCallback(() => {
    if (!autofill) return;
    void browserSupportsWebAuthnAutofill().then((yes) => {
      if (yes) void signIn(true);
    });
  }, [autofill, signIn]);
  useEffect(() => {
    if (!supported) return;
    offerInField();
    return () => WebAuthnAbortService.cancelCeremony();
  }, [supported, offerInField]);

  const fromButton = () =>
    startTransition(async () => {
      await signIn(false);
      offerInField();
    });
  return supported ? { error, pending, fromButton } : null;
}

export function LoginForm({ asSuper, passkeys }: { asSuper: boolean; passkeys: boolean }) {
  const [state, action] = useActionState<FormResult, FormData>(login, null);
  // A refused sign-in nudges as it's said, and again when tried again.
  const tries = useRenewed(state);
  const passkey = usePasskeySignIn(passkeys, !asSuper);
  const error = state && !state.ok ? state.error : null;
  const describedBy = error ? "login-error" : undefined;

  return (
    <form action={action} onSubmit={signingIn} className="mt-8 space-y-5">
      {asSuper ? (
        <input type="hidden" name="as" value="super" />
      ) : (
        <div>
          <label htmlFor="email" className="label">
            Email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            required
            autoFocus
            // Where the browser can, its suggestions offer this site's passkeys too.
            autoComplete={passkey ? "username webauthn" : "username"}
            enterKeyHint="next"
            className="field"
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
          />
        </div>
      )}
      <div>
        <label htmlFor="password" className="label">
          {asSuper ? "Super admin password" : "Password"}
        </label>
        <input
          id="password"
          name="password"
          type="password"
          required
          autoFocus={asSuper}
          autoComplete="current-password"
          enterKeyHint="go"
          className="field"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
        />
      </div>
      {error && (
        <p key={tries} id="login-error" role="alert" className="nudge text-sm font-semibold text-danger">
          {error}
        </p>
      )}
      <SubmitButton pendingLabel="Signing in…" className="btn btn-primary w-full">
        Sign in
      </SubmitButton>
      {passkey && (
        <button type="button" className="btn btn-quiet w-full" onClick={passkey.fromButton} disabled={passkey.pending}>
          {passkey.pending ? (
            <>
              <Spinner />
              Signing in…
            </>
          ) : (
            <>
              <svg viewBox="0 0 20 20" className="size-5" aria-hidden>
                <circle cx="7.5" cy="7" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.7" />
                <path d="M2.5 16.5c.6-3 2.6-4.6 5-4.6 1.2 0 2.3.4 3.1 1.1" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                <circle cx="14.5" cy="11.5" r="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
                <path d="M14.5 13.5v4M14.5 15.5h1.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
              Sign in with a passkey
            </>
          )}
        </button>
      )}
      {/* Not about the fields above: said under its own button. */}
      {passkey?.error && (
        <p role="alert" className="text-sm font-semibold text-danger">
          {passkey.error}
        </p>
      )}
    </form>
  );
}
