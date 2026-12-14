"use client";

import { useEffect } from "react";
import { reportProblem } from "@/lib/report-problem";

/**
 * A page with no safety net of its own (the sign-in page, the start page) that failed to load, usually the
 * connection or the database: it says so and tries again, in place of a bare error screen.
 */
export default function RootError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error(error);
    reportProblem("screen_error", error.digest);
  }, [error]);

  return (
    <main className="flex min-h-svh items-center justify-center bg-prussian px-4 text-center text-mint">
      <div role="alert" className="max-w-md">
        <h1 className="judge-title">This page didn’t load</h1>
        <p className="mt-3 text-powder">It’s usually the connection. Try again in a moment.</p>
        <button type="button" onClick={() => retry()} className="btn mt-8 bg-mint text-prussian hover:bg-white">
          Try again
        </button>
        {error.digest && <p className="tabular mt-6 text-sm text-powder">Reference for the administrator: {error.digest}</p>}
      </div>
    </main>
  );
}
