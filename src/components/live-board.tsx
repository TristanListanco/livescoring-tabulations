"use client";

import { runningSegment } from "@/lib/lifecycle";
import { showingBoard } from "@/lib/pageant";
import { combinedBoard, hasEventParts, PARTS_ROUNDING_NOTE, partPoints, partProgress, partsAddUp } from "@/lib/event-parts";
import { scoreProgress } from "@/lib/scoring";
import { SURVEY_URL } from "@/lib/survey";
import type { Activity, Board } from "@/lib/types";
import { JUDGING_OVER, useLiveRefresh } from "@/lib/use-live-refresh";
import { useStage } from "@/lib/use-stage";
import { AwardsBoard } from "./awards-board";
import { Scoreboard } from "./scoreboard";
import { ShowStatus } from "./show-status";
import { SurveyLink } from "./survey-link";

/**
 * What a pageant's live results say with no sub-activity on: that it hasn't started, that judging starts soon, that
 * pageant proper does, that the next part does, or that it has ended. `scored`: whether any score has come in yet.
 */
function pageantWaiting(activity: Activity, scored: boolean): string {
  if (activity.sessionState === "draft") return "The pageant hasn't started yet. Scores appear here as the judges submit them.";
  if (activity.sessionState === "ended") return "Judging has ended.";
  if (!scored) return "Judging starts soon. Scores appear here as the judges submit them.";
  if (runningSegment(activity) === null) return "Pageant proper starts soon. Scores appear here as the judges submit them.";
  return "The next part of the pageant starts soon. Scores appear here as the judges submit them.";
}

/**
 * The public live results: scoreboard plus its heading (with the organizer's logo, when they've added one), kept
 * current over realtime. Ranks follow the activity's setting. A pageant shows the sub-activity being judged, with only
 * the candidates still in the running. While the scores are held back, a tick shows each one that's in.
 *
 * On a projector or venue screen (a stage, see useStage) the page is exactly one screen: a shorter heading, the board
 * paging through long lists below it, and, while the scores are held back, why in its footer.
 */
export function LiveBoard({ board: full }: { board: Board }) {
  // The audience's page: one phone per person, so it checks for changes rather than holding a realtime connection
  // (with many activities at once, phones would be most of realtime's connections), at most one refresh every 2
  // seconds. A check reads one row; a refresh reads the shared server cache, cleared only by this activity's changes.
  // Between entries, when nothing changes, the checks stretch to every 12 seconds. Once judging has ended it checks
  // every half minute: archiving it then takes the page away.
  const status = useLiveRefresh(
    full.activity.id,
    full.activity.sessionState === "ended"
      ? JUDGING_OVER
      : { pollMs: 4_000, minGapMs: 2_000, idleMaxMs: 12_000, realtime: false },
  );
  const stage = useStage();
  // An event judged in parts ranks over every part (see combinedBoard), not the part on judges' screens.
  const { board, round } = hasEventParts(full) ? { board: combinedBoard(full), round: null } : showingBoard(full);
  const { activity } = board;
  const ranked = activity.showRank;
  const progress = scoreProgress(board);
  const waiting = activity.kind === "pageant" && !round;
  // Without live scoring the scores stay with the judges until they've deliberated and signed: the server sends only
  // which judge has scored which entry. So does a pageant's sub-activity that deliberates, until it's signed off.
  const held = !activity.liveScoring && !activity.signedOffAt;
  const scored = held ? (board.scored ?? []) : undefined;
  // In parts, each part's score counts as it comes in (see partProgress), so the count moves from the first.
  const parted = partProgress(full);
  const submitted = parted ? parted.submitted : scored ? scored.length : progress.submitted;
  const possible = parted ? parted.possible : progress.possible;
  const { organizer } = full;

  // In parts, once the scores are out: a column each, its points of its share, then the total.
  const parts = held ? null : partPoints(full);
  // Only a board without scores needs saying why, or one whose parts don't add up to a total as shown.
  const summary = held
    ? "A tick shows each score that's in. The scores themselves show here once the judges have deliberated and signed."
    : parts && !partsAddUp(parts.rows, activity.resultDecimals)
      ? PARTS_ROUNDING_NOTE
      : undefined;

  return (
    <section className={`bg-prussian text-mint ${stage ? "flex h-dvh flex-col overflow-hidden" : "min-h-dvh pb-10"}`}>
      <header
        className={`mx-auto flex w-full max-w-[120rem] flex-wrap items-end justify-between gap-x-10 gap-y-3 px-6 ${
          stage ? "shrink-0 pt-[4vh] pb-[3vh]" : "pt-8 pb-8 lg:pt-14 lg:pb-10"
        }`}
      >
        <div className="flex min-w-0 items-center gap-[clamp(1rem,2vw,2rem)]">
          {organizer && (
            // Already a small square from the upload, so the image optimizer adds nothing.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={organizer.logoUrl}
              alt={organizer.name}
              className={`shrink-0 self-start rounded-2xl bg-white object-cover ${stage ? "" : "size-[clamp(3.5rem,7vw,8rem)]"}`}
              style={stage ? { width: "min(5.5vw, 9vh)", height: "min(5.5vw, 9vh)" } : undefined}
            />
          )}
          <div className="min-w-0">
            {round && (
              <p className="text-[clamp(1.1rem,1.6vw,1.75rem)] font-semibold text-powder" style={stage ? { fontSize: "min(1.6vw, 2.8vh)" } : undefined}>
                {round.name}
              </p>
            )}
            <h1
              className="text-[clamp(2rem,5vw,5rem)] leading-[1.04] font-light tracking-[-0.015em] text-balance"
              style={stage ? { fontSize: "min(3.6vw, 6.5vh)" } : undefined}
            >
              {activity.name}
            </h1>
            {!waiting && !stage && summary && <p className="mt-3 max-w-[65ch] text-[clamp(0.95rem,1.1vw,1.25rem)] text-powder">{summary}</p>}
          </div>
        </div>
        <div className="flex items-center gap-6" style={stage ? { fontSize: "max(0.875rem, min(1.25vw, 2.3vh))" } : undefined}>
          {!waiting && (
            <p className={`tabular rounded-full border border-powder/25 px-[0.9em] py-[0.3em] text-powder ${stage ? "" : "text-[clamp(0.95rem,1.1vw,1.25rem)]"}`}>
              <span className="text-[1.4em] font-bold text-mint">{submitted}</span> of {possible} scores in
            </p>
          )}
          <ShowStatus activity={activity} connection={status} className={stage ? "text-mint text-[length:inherit]!" : "text-mint"} />
        </div>
      </header>
      {waiting ? (
        <p className="px-6 py-16 text-center text-[clamp(1.1rem,1.6vw,1.75rem)] text-powder">
          {pageantWaiting(full.activity, full.scores.length > 0 || (full.scored?.length ?? 0) > 0)}
        </p>
      ) : (
        <Scoreboard
          board={board}
          ranked={ranked && !held}
          scored={scored}
          stage={stage}
          footnote={summary}
          parts={parts}
        />
      )}
      {/* Its special awards, once the results are out: on a stage, a strip under the board. */}
      {full.awards && <AwardsBoard awards={full.awards} places={full.activity.resultDecimals} stage={stage} />}
      {/* Once judging has ended, the audience is asked too: not on a venue screen, where no one can follow a link. */}
      {full.activity.sessionState === "ended" && !stage && SURVEY_URL && (
        <p className="mx-auto mt-12 w-full max-w-[120rem] px-6 text-[clamp(0.95rem,1.1vw,1.25rem)] text-powder">
          Followed the results here? A short anonymous survey, about 8 minutes, helps make Tabulous better.{" "}
          <SurveyLink className="font-semibold text-mint underline underline-offset-2">Take the survey</SurveyLink>
        </p>
      )}
    </section>
  );
}
