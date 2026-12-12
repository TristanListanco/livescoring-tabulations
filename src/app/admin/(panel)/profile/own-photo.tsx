"use client";

import { useState, useTransition } from "react";
import { PhotoPicker } from "@/components/photo-picker";
import { setOwnPhoto } from "../../account-actions";
import type { FormResult } from "../../actions";
import { FormMessage } from "../form-message";
import { toastSaved } from "../toaster";

/** Your own photo on Profile: changed or removed as it's picked, as the organizers page does for an organizer's. */
export function OwnPhoto({ name, photoUrl }: { name: string; photoUrl: string | null }) {
  const [pending, start] = useTransition();
  const [state, setState] = useState<FormResult>(null);
  const [preview, setPreview] = useState<string | null>(null);

  const change = (photo: Blob | null, url: string | null) => {
    // At once, under the saving ring: set inside the transition, it would wait for the save to show.
    setPreview(url);
    start(async () => {
      const data = new FormData();
      if (photo) data.set("photo", photo, "photo.jpg");
      const result = toastSaved(await setOwnPhoto(data), photo ? "Your photo updated" : "Your photo removed");
      setState(result.ok ? null : result);
    });
  };

  return (
    <div className="flex flex-col items-center gap-2">
      <PhotoPicker
        name={name}
        label="Your photo"
        currentUrl={pending ? preview : photoUrl}
        size={72}
        saving={pending}
        onPick={(blob, url) => change(blob, url)}
        onRemove={() => change(null, null)}
      />
      <FormMessage state={state} />
    </div>
  );
}
