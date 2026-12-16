"use client";

import { useActionState } from "react";
import { createOverall } from "../../../overall-actions";
import type { FormResult } from "../../../actions";
import { SubmitButton } from "@/components/submit-button";

export function NewOverallForm() {
  const [state, create] = useActionState<FormResult, FormData>(createOverall, null);
  return (
    <form action={create} className="card mt-6 max-w-xl space-y-4 p-5 sm:p-7">
      <div>
        <label htmlFor="overall-name" className="label">
          Name
        </label>
        <input id="overall-name" name="name" required maxLength={120} placeholder="Star Search 2026" className="field" />
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <SubmitButton className="btn btn-primary" pendingLabel="Creating…">
          Create overall
        </SubmitButton>
        {state && !state.ok && (
          <p role="alert" className="font-semibold text-danger">
            {state.error}
          </p>
        )}
      </div>
    </form>
  );
}
