"use client";

import { useActionState, useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { PhotoPicker } from "@/components/photo-picker";
import { SubmitButton } from "@/components/submit-button";
import { listNames } from "@/lib/names";
import type { AdminAccount } from "@/lib/types";
import { deleteOrganizer, setOrganizerPhoto, updateOrganizer } from "../../../account-actions";
import type { FormResult } from "../../../actions";
import { FormMessage } from "../../form-message";
import { toastSaved } from "../../toaster";
import { PasswordField } from "../../password-field";
import { Section } from "../../section";

export function EditOrganizer({
  organizer,
  activities,
}: {
  organizer: AdminAccount;
  /** Names and whether judging is under way: an organizer's activities are private to them. */
  activities: { name: string; running: boolean }[];
}) {
  const [state, action] = useActionState<FormResult, FormData>(async (previous, data) => toastSaved(await updateOrganizer(organizer.id, previous, data)), null);
  const running = activities.filter((a) => a.running);
  const [photoPending, startPhoto] = useTransition();
  const [photoState, setPhotoState] = useState<FormResult>(null);
  const [preview, setPreview] = useState<string | null>(null);

  const changePhoto = (photo: Blob | null, url: string | null) => {
    // At once, under the saving ring: set inside the transition, it would wait for the save to show.
    setPreview(url);
    startPhoto(async () => {
      const data = new FormData();
      if (photo) data.set("photo", photo, "photo.jpg");
      const result = toastSaved(await setOrganizerPhoto(organizer.id, data), photo ? `${organizer.name}’s photo updated` : `${organizer.name}’s photo removed`);
      setPhotoState(result.ok ? null : result);
    });
  };

  return (
    <div className="mt-6 max-w-4xl">
      <form action={action}>
        <Section title="Organizer">
          <div className="flex flex-wrap items-start gap-6">
            <div className="flex flex-col items-center gap-2">
              <PhotoPicker
                name={organizer.name}
                currentUrl={photoPending ? preview : organizer.photoUrl}
                size={80}
                saving={photoPending}
                onPick={(blob, url) => changePhoto(blob, url)}
                onRemove={() => changePhoto(null, null)}
              />
              <FormMessage state={photoState} />
            </div>
            <div className="min-w-64 flex-1 space-y-4">
              <div>
                <label htmlFor="name" className="label">
                  Organizer name
                </label>
                <input id="name" name="name" required maxLength={120} defaultValue={organizer.name} className="field max-w-md" />
              </div>
              <div>
                <label htmlFor="email" className="label">
                  Email
                </label>
                <input id="email" name="email" type="email" required defaultValue={organizer.email} autoComplete="off" className="field max-w-md" />
              </div>
            </div>
          </div>
        </Section>

        <Section title="Password">
          {/* Seldom needed, so folded: closed, its fields still go with the form, empty, which changes nothing. */}
          <details className="group">
            <summary className="tap-target inline-flex cursor-pointer items-center gap-1.5 text-sm font-semibold text-regal select-none hover:underline">
              <svg viewBox="0 0 16 16" className="size-3.5 transition-transform group-open:rotate-90" aria-hidden>
                <path d="M6 3.5l4.5 4.5L6 12.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Set a new password
            </summary>
            <div className="mt-4">
              <PasswordField label="New password" optional />
              <label htmlFor="confirm" className="label mt-4">
                Your password
              </label>
              <input id="confirm" name="confirm" type="password" autoComplete="current-password" aria-describedby="confirm-hint" className="field max-w-md" />
              <p id="confirm-hint" className="hint mt-1">
                Asked only when you set a new password for them.
              </p>
            </div>
          </details>
        </Section>

        {/* Under the cards rather than in one, so it reads as saving the whole account (name, email and password). */}
        <div className="mt-6 flex flex-wrap items-center gap-4">
          <SubmitButton>Save account details</SubmitButton>
          <FormMessage state={state?.ok ? null : state} />
        </div>
      </form>

      <Section title="Activities">
        {activities.length === 0 ? (
          <p className="hint">None yet.</p>
        ) : (
          <ul className="list-disc space-y-1.5 pl-5">
            {activities.map((a, i) => (
              <li key={i}>
                <span className="font-semibold">{a.name}</span>
                {a.running && <span className="hint"> · judging now</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Delete account">
        <ConfirmDialog
          triggerLabel="Delete organizer"
          triggerClassName="btn btn-danger-quiet"
          title={`Delete ${organizer.name}?`}
          tone="danger"
          confirmLabel="Delete organizer"
          passwordLabel="Your password"
          onConfirm={(password) => deleteOrganizer(organizer.id, password)}
        >
          {organizer.name} will be signed out and can’t sign in again.{" "}
          {activities.length > 0
            ? `Their ${activities.length} ${activities.length === 1 ? "activity is" : "activities are"} deleted too, with every judge, entry, score and photo. This can’t be undone.`
            : "They have no activities."}
          {running.length > 0 && (
            <strong className="mt-2 block">
              {listNames(running)} {running.length === 1 ? "is" : "are"} being judged right now: the judges’ scores so far are deleted with{" "}
              {running.length === 1 ? "it" : "them"}.
            </strong>
          )}
        </ConfirmDialog>
      </Section>
    </div>
  );
}
