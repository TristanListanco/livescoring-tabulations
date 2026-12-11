import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getActivity, getDevice, getJudgeContext } from "@/lib/data";
import { approvedDevice, PAUSED_FOR_JUDGES } from "@/lib/devices";
import { pausedPageant } from "@/lib/lifecycle";
import { judgeSession } from "@/lib/session";
import { TOO_MANY } from "@/lib/sign-in-limits";
import { CookieNotice } from "@/components/cookie-notice";
import { LegalLinks } from "@/components/legal-links";
import { CodeForm } from "./code-form";

export const metadata: Metadata = {
  title: "Judge sign-in",
  description: "Judges sign in with the code from the organizer, then score each entry from their phone or tablet.",
};

export default async function JudgePortal({ searchParams }: PageProps<"/judge">) {
  const query = await searchParams;
  const code = typeof query.code === "string" ? query.code.slice(0, 32) : "";
  const session = await judgeSession();
  const context = session ? await getJudgeContext(session.judgeId) : null;
  // Resetting an activity's scores signs every judge device out: this one's gone, so the judge signs in again. So does
  // archiving it, which closes judging for good: then there's nothing to sign in to.
  const signedOut = !!context && !!session?.deviceId && !(await getDevice(session.deviceId));
  const over = signedOut && context ? await getActivity(context.activityId) : null;
  const archived = !!over?.archivedAt;
  // A judge link for someone else, opened on a device that's judging: it asks before switching (see the join route).
  const switching = query.switch === "1" && !!context && !!session && (await approvedDevice(session.judgeId, session.deviceId));
  // A judge link opened: its code is filled in, for the judge to tap Start judging (the link signs nothing in itself),
  // even on a browser still waiting as another judge.
  const fromLink = query.link === "1" && !!code;
  if (context && !switching && !signedOut && !fromLink) redirect("/judge/score");

  const invalid = query.invalid === "1";
  const limited = query.limited === "1";

  return (
    <main className="flex min-h-dvh items-center justify-center bg-prussian px-4 py-12 text-mint">
      <div className="w-full max-w-md">
        {/* The cookie policy is among the links under the sign-in: the notice points there rather than linking it again. */}
        <CookieNotice dark linked={false} className="mb-8" />
        {switching && context ? (
          <>
            <h1 className="judge-title">Switch judge?</h1>
            <p className="judge-lede mt-3">
              This device is judging as {context.judge.name}. Switching signs it out for them, and the organizer has to approve it again
              before it can score.
            </p>
            <Link href="/judge/score" className="btn mt-8 h-16 w-full bg-mint text-xl text-prussian hover:bg-white">
              <span className="truncate">Keep judging as {context.judge.name}</span>
            </Link>
            <p className="mt-8 text-sm font-semibold text-powder">Or switch to the code from the link:</p>
            <CodeForm initialCode={code} submitLabel="Switch judge" quiet />
          </>
        ) : (
          <>
            <h1 className="judge-title">Judge sign-in</h1>
            {signedOut && (
              <p role="status" className="mt-4 rounded-xl bg-oxford px-4 py-3 font-semibold">
                {archived
                  ? `Judging is over: the organizer archived ${over?.name ?? "the activity"}. Thank you for judging.`
                  : over && pausedPageant(over)
                    ? PAUSED_FOR_JUDGES
                    : "You were signed out because the organizer reset the scores. Sign in again to judge."}
              </p>
            )}
            <p className="judge-lede mt-3">
              {fromLink ? "Your judge code is filled in. Tap Start judging." : "Enter the judge code the organizer gave you."}
            </p>
            <CodeForm
              initialCode={code}
              // Filled in from a link, the keyboard would only cover the button.
              autoFocus={!fromLink}
              initialError={limited ? TOO_MANY : invalid ? "That code doesn't match any judge. Check it with the organizer." : undefined}
            />
            {/*
              What starting means, before it's tapped, and right under it the policies it refers to: the page's one set
              of links to them, rather than the same three again at the foot of the page.
            */}
            <p className="mt-5 text-sm leading-relaxed text-powder">
              By starting, you agree to the terms of service. Tabulous keeps your name, your scores, notes and signature, and a label for this
              device, as the privacy policy says.
            </p>
            <LegalLinks className="mt-2 text-mint" />
          </>
        )}
        {switching && <LegalLinks className="mt-12 text-powder" />}
      </div>
    </main>
  );
}
