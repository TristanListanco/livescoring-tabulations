import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { correctionView, correctionVoters, withoutValues } from "@/lib/corrections";
import { getAdminBoard, getBoard, getCorrections, getJudgeNotes, getJudgeSeat, getOwnBreakdown, getOwnBreakdowns, getRoundSignatures, getSignatures, withBreakdowns } from "@/lib/data";
import { awardTies } from "@/lib/awards";
import { deliberationGap } from "@/lib/deliberation";
import { byCandidate, chairPicks, cutChair, cutPlan, judgesFor, onPanel, partsOf, programOrder, roundBoard, roundDeliberating, showingBoard, stillToScore, unitOf } from "@/lib/pageant";
import { combinedBoard, eventParts } from "@/lib/event-parts";
import { runningSegment, segmentPhase } from "@/lib/lifecycle";
import { atOwnPace, chairMovesEntries } from "@/lib/judging";
import { judgeSession } from "@/lib/session";
import { getJudgeAssistance } from "@/lib/assistance";
import { averageText, eventDeductions, formatScore, isWithdrawn, rankEntries } from "@/lib/scoring";
import { applyTieBreaks, breakFor, tieStep, tiesIn } from "@/lib/ties";
import { LeaveJudging } from "./leave-judging";
import { ScoringPanel, ToastKeeper, type CorrectionDecider, type DeviceGate } from "./scoring-panel";

export const metadata: Metadata = { title: "Scoring", description: "A judge’s screen: the entry on stage, and the keypad to score it." };

export default async function ScorePage({ searchParams }: PageProps<"/judge/score">) {
  // Two trips to the database for the whole screen, not four in a row: every judge's screen in every activity running
  // at once reloads it after each change. First the judge, their activity and this device (and the judge's notes);
  // then the board, corrections, and (with criteria) the points behind the score on screen, all together. The notes
  // reach the screen only once the device is approved (see below).
  const session = await judgeSession();
  const [found, ownNotes] = session ? await Promise.all([getJudgeSeat(session.judgeId, session.deviceId), getJudgeNotes(session.judgeId)]) : [null, null];
  if (!session || !found) redirect("/judge");
  const context = { judge: found.judge, activityId: found.activity.id };
  const { device } = found;
  const onScreen = found.activity.currentEntryId;
  const deliberating = found.activity.sessionState === "deliberation";
  // At their own pace, a judge can open any entry they've scored: the points and corrections behind each come along.
  // An event's, read with the rest; a pageant sub-activity's is known once the sub-activity is (below).
  const eventOwnPace = found.activity.kind === "event" && atOwnPace(found.activity) && found.activity.sessionState === "live";
  // Before its deliberation, an event without live scoring lets a judge open any entry they've scored to score it again.
  const eventRescore = found.activity.kind === "event" && !found.activity.liveScoring && found.activity.sessionState === "live";
  const [board, allCorrections, givenOnScreen, breakdowns, signatures, assistance] = await Promise.all([
    getBoard(context.activityId),
    getCorrections(context.activityId),
    onScreen ? getOwnBreakdown(context.judge.id, onScreen, found.activity.currentRoundId) : null,
    (deliberating || eventOwnPace || eventRescore) && found.activity.scoringMode === "criteria" ? getOwnBreakdowns(context.judge.id) : {},
    deliberating ? getSignatures(context.activityId) : null,
    getJudgeAssistance(context.judge.id),
  ]);
  if (!board) redirect("/judge");
  // The device is gone, not just unapproved: the organizer reset the activity, which signs every device out. Back to
  // the sign-in, which says so.
  if (session.deviceId && !device) redirect("/judge");

  // Scoring opens only on the device the organizer approved for this judge.
  const gate: DeviceGate =
    device && device.judgeId === context.judge.id && device.status !== "revoked"
      ? device.status === "approved"
        ? { status: "approved" }
        : { status: "pending", pairingCode: device.pairingCode, label: device.label }
      : { status: "revoked" };

  // A pageant's judges see the sub-activity being judged: its rules, its candidates, and their scores in it. One judged
  // candidate by candidate shows the part in hand: this judge's next to score the candidate shown in, or one they went
  // back to (?part=), while that candidate is still shown (&for=).
  const asked = await searchParams;
  const pin = typeof asked.part === "string" && typeof asked.for === "string" && asked.for === onScreen ? asked.part : null;
  // An event judged in parts, at its judges' own pace or under review: each judge goes through it a part at a time
  // (?part=; unless asked, at their own pace the first they haven't scored every entry in, under review the first),
  // while the ranking and its ties count every part (see combinedBoard).
  // Only the parts they judge, where the parts have their own judges (see onPanel).
  const reviewParts = board.activity.kind === "event" && (deliberating || eventOwnPace) ? eventParts(board).filter((p) => onPanel(context.judge, p)) : [];
  const partFinished = (partId: string) =>
    board.entries.every((e) => isWithdrawn(e) || board.scores.some((s) => s.roundId === partId && s.judgeId === context.judge.id && s.entryId === e.id));
  const reviewPart =
    reviewParts.find((p) => p.id === asked.part) ?? (eventOwnPace ? reviewParts.find((p) => !partFinished(p.id)) : undefined) ?? reviewParts[0] ?? null;
  const { board: showing, round: inHand, onScreen: onScreenRound } = reviewPart
    ? { board: roundBoard(board, reviewPart), round: reviewPart, onScreen: null }
    : showingBoard(board, context.judge.id, pin);
  // The points behind each of this judge's scores in the part under review.
  const partBreakdowns = deliberating && reviewPart?.scoringMode === "criteria" && gate.status === "approved" ? await getOwnBreakdowns(context.judge.id, reviewPart.id) : null;
  // Ranked as the results are: an event in parts over every part.
  const ranked = combinedBoard(board);
  const wholeUnit = onScreenRound && byCandidate(board.rounds, onScreenRound) ? onScreenRound : null;
  // Waiting for a candidate, a judge is told the sub-activity rather than its first part (an event's parts have none).
  const round = inHand && wholeUnit && !onScreen && board.activity.kind === "pageant" ? { ...inHand, name: wholeUnit.name } : inHand;
  // The points behind the score on screen are the part's: read once the part is known.
  const partGiven = wholeUnit && inHand && onScreen ? await getOwnBreakdown(context.judge.id, onScreen, inHand.id) : null;
  // The preliminary can have its own judges: a judge not on this sub-activity's panel waits for their part.
  const offPanel = round !== null && !onPanel(context.judge, round);
  // A segment just started, nothing judged in it yet: its judges wait for its first sub-activity rather than "the next".
  const segment = board.activity.kind === "pageant" && !round ? runningSegment(board.activity) : null;
  const segmentFresh = segment && !board.scores.some((s) => board.rounds.find((r) => r.id === s.roundId)?.segment === segment) ? segment : null;
  // A sub-activity (or part) whose judges are deliberating it: this judge reviews their scores in it and signs, as in an
  // event's deliberation. Read only then: its signatures, and the points behind each of this judge's scores.
  const underReview = round && !offPanel && gate.status === "approved" && roundDeliberating(round) ? round : null;
  // At their own pace (an event, or the sub-activity on screens: see showingBoard), any of its entries to open.
  const ownPace = atOwnPace(showing.activity) && showing.activity.sessionState === "live" && !offPanel;
  // Any entry this judge has scored opens again: at their own pace, or (an event in parts) to score it again in the part
  // in hand before the deliberation.
  const reopens = ownPace || (eventRescore && !offPanel);
  const paced = round && reopens && gate.status === "approved" ? round : null;
  const [roundSigned, roundBreakdowns] = underReview
    ? await Promise.all([getRoundSignatures(underReview.id), underReview.scoringMode === "criteria" ? getOwnBreakdowns(context.judge.id, underReview.id) : {}])
    : paced?.scoringMode === "criteria"
      ? [null, await getOwnBreakdowns(context.judge.id, paced.id)]
      : [null, null];

  // Judges only ever receive their own scores, and nothing at all until their device is approved.
  const mine =
    gate.status === "approved"
      ? showing.scores.filter((s) => s.judgeId === context.judge.id).map((s) => ({ entryId: s.entryId, value: s.value }))
      : [];

  // Their own notes on the entries, once the device is approved (null when notes aren't available: before migration 018).
  // Not with live scoring: each score is final as it goes in, with no deliberation to review notes in. Not in a pageant
  // either, where the candidate's photo and the keypad have the screen to themselves.
  const notes = gate.status === "approved" && !offPanel && board.activity.kind === "event" && !board.activity.liveScoring ? ownNotes : null;

  // With criteria, the points this judge gave the entry on screen: listed under their score, and where a correction
  // of it starts.
  const breakdown =
    gate.status === "approved" &&
    showing.activity.scoringMode === "criteria" &&
    board.activity.currentEntryId === onScreen &&
    mine.some((s) => s.entryId === onScreen)
      ? wholeUnit
        ? partGiven
        : givenOnScreen
      : null;

  // Score corrections (null before migration 019): the ones waiting for this judge's vote, and this judge's own latest
  // one on the entry on screen. An event with live scoring has none: a submitted score is final. Without it, the judges
  // who vote see only the reason, never the scores.
  const { activity } = board;
  const correctable = activity.kind === "pageant" || !activity.liveScoring;
  // Who decides this judge's corrections: the judge themself in an event (live scoring off: theirs to make, with a
  // reason); in a pageant the rest of their panel, or the organizer when they're alone on it.
  const decides: CorrectionDecider =
    activity.kind === "event" || (round && !round.liveScoring)
      ? "self"
      : correctionVoters(board, { judgeId: context.judge.id, roundId: round?.id ?? null }).length > 0
        ? "judges"
        : "organizer";
  const corrections =
    gate.status === "approved" && allCorrections && correctable
      ? {
          toVote: allCorrections
            .filter((c) => c.status === "open" && !c.votes.some((v) => v.judgeId === context.judge.id) && correctionVoters(board, c).some((j) => j.id === context.judge.id))
            .map((c) => (activity.liveScoring ? correctionView(board, c) : withoutValues(correctionView(board, c)))),
          mine:
            allCorrections
              .filter((c) => c.judgeId === context.judge.id && c.entryId === board.activity.currentEntryId && c.roundId === (round?.id ?? null) && c.status !== "withdrawn")
              .map((c) => correctionView(board, c))
              .at(-1) ?? null,
          // At their own pace, or before the deliberation, their latest correction on each entry, for whichever they open.
          mineByEntry: reopens
            ? Object.fromEntries(
                allCorrections
                  .filter((c) => c.judgeId === context.judge.id && c.roundId === (round?.id ?? null) && c.status !== "withdrawn")
                  .map((c) => [c.entryId, correctionView(board, c)] as const),
              )
            : undefined,
          decides,
        }
      : null;

  // Ties in the event's special awards too, broken the same way before anyone signs: worked out here from the points
  // behind the scores, which never leave the server; the judges get only who's level.
  const awardTied =
    deliberating && gate.status === "approved" && activity.kind === "event" && activity.specialAwards.length ? awardTies(await withBreakdowns(board)) : [];
  const entryRow = (id: string) => board.entries.find((e) => e.id === id);
  const entryNumber = (id: string) => {
    const at = [...board.entries].sort((a, b) => a.position - b.position).findIndex((e) => e.id === id);
    return entryRow(id)?.number ?? at + 1;
  };

  // The deliberation: every entry with this judge's score (and points per criterion), their latest correction on each,
  // whether any correction is still open (no one signs until it's settled), and who has signed.
  const deliberation =
    deliberating && gate.status === "approved"
      ? {
          breakdowns: partBreakdowns ?? breakdowns ?? {},
          mineByEntry: Object.fromEntries(
            (allCorrections ?? [])
              .filter((c) => c.judgeId === context.judge.id && c.status !== "withdrawn" && c.roundId === (reviewPart?.id ?? null))
              .map((c) => [c.entryId, correctionView(board, c)] as const),
          ),
          anyOpen: (allCorrections ?? []).some((c) => c.status === "open"),
          signature: signatures?.find((s) => s.judgeId === context.judge.id) ?? null,
          signed: signatures?.length ?? 0,
          judgeCount: board.judges.length,
          // Before migration 021 there's nowhere to keep a signature.
          canSign: signatures !== null,
          // Ties in the ranking, for every judge to see before signing: which entries are level, and how far a score has to
          // move to change the average shown. Only who's level: never the scores, which stay each judge's own. Broken by a
          // judge correcting a score; an activity whose chair put one in order before keeps that.
          ties: (() => {
            const ranking = rankEntries(ranked.entries, ranked.judges, ranked.scores, ranked.activity, eventDeductions(ranked));
            const row = new Map(ranking.map((r) => [r.entry.id, r]));
            // How far one score has to move to change the average shown, when a judge's smallest change wouldn't. In
            // parts, a score moves the total by its part's share, so there's no one step to say.
            const step = reviewPart ? null : tieStep(activity, board.judges.length);
            const ofRanking = tiesIn(ranking).map((tie) => {
              const settled = breakFor(tie, board.tieBreaks ?? []);
              return {
                key: tie.key,
                place: tie.rank,
                entries: tie.entryIds.map((id) => ({
                  id,
                  name: row.get(id)?.entry.name ?? "An entry",
                  number: row.get(id)?.number ?? 0,
                  mine: row.get(id)?.scores.has(context.judge.id) ?? false,
                })),
                step: step === null ? null : formatScore(step, activity.decimals),
                broken: settled
                  ? { order: settled.entryIds, reason: settled.reason, by: board.judges.find((j) => j.id === settled.judgeId)?.name ?? null }
                  : null,
              };
            });
            const ofAwards = awardTied.map((tie) => ({
              key: tie.key,
              place: tie.rank,
              entries: tie.entryIds.map((id) => ({
                id,
                name: entryRow(id)?.name ?? "An entry",
                number: entryNumber(id),
                mine: board.scores.some((s) => s.entryId === id && s.judgeId === context.judge.id),
              })),
              step: null,
              broken: null,
              award: { name: tie.award, criteria: tie.criteria },
            }));
            return [...ofRanking, ...ofAwards];
          })(),
          isChair: context.judge.isChair,
          chairName: board.judges.find((j) => j.isChair)?.name ?? null,
          // With the organizer's say-so, where each entry stands overall: rank and average, never another judge's score.
          ranking: activity.judgesSeeRanking
            ? applyTieBreaks(rankEntries(ranked.entries, ranked.judges, ranked.scores, ranked.activity, eventDeductions(ranked)), board.tieBreaks ?? [])
                .filter((row) => !isWithdrawn(row.entry))
                .map((row) => ({
                  id: row.entry.id,
                  rank: row.rank,
                  number: row.number,
                  name: row.entry.name,
                  average: averageText(row.average, ranked.activity),
                }))
            : null,
        }
      : null;

  // A pageant sub-activity's deliberation: the same review, on its board, without ties (a cut has the chair break them
  // afterwards, see cutTie). With the organizer's say-so, where each candidate stands in it, as an event's ranking.
  const reviewed = underReview && activity.judgesSeeRanking ? roundBoard(board, underReview) : null;
  const reviewing = underReview
    ? {
        breakdowns: roundBreakdowns ?? {},
        mineByEntry: Object.fromEntries(
          (allCorrections ?? [])
            .filter((c) => c.judgeId === context.judge.id && c.roundId === underReview.id && c.status !== "withdrawn")
            .map((c) => [c.entryId, correctionView(board, c)] as const),
        ),
        anyOpen: (allCorrections ?? []).some((c) => c.status === "open" && c.roundId === underReview.id),
        signature: roundSigned?.signatures.find((s) => s.judgeId === context.judge.id) ?? null,
        signed: roundSigned?.signatures.filter((s) => showing.judges.some((j) => j.id === s.judgeId)).length ?? 0,
        judgeCount: showing.judges.length,
        canSign: roundSigned !== null,
        ties: [],
        isChair: context.judge.isChair,
        chairName: showing.judges.find((j) => j.isChair)?.name ?? null,
        ranking: reviewed
          ? rankEntries(reviewed.entries, reviewed.judges, reviewed.scores, reviewed.activity)
              .filter((row) => !isWithdrawn(row.entry))
              .map((row) => ({ id: row.entry.id, rank: row.rank, number: row.number, name: row.entry.name, average: averageText(row.average, reviewed.activity) }))
          : null,
        part: underReview.name,
      }
    : null;

  // The chair can open the deliberation once every judge has scored every entry (an event without live scoring).
  const deliberationReady = gate.status === "approved" && context.judge.isChair && deliberationGap(board) === null;

  // Candidate by candidate, with a candidate shown: the parts, and which this judge has scored them in.
  const parts =
    wholeUnit && onScreen && gate.status === "approved" && !offPanel
      ? {
          entryId: onScreen,
          list: partsOf(board.rounds, wholeUnit.id)
            .filter((p) => onPanel(context.judge, p))
            .map((p) => ({
              id: p.id,
              name: p.name,
              scored: board.scores.some((s) => s.roundId === p.id && s.judgeId === context.judge.id && s.entryId === onScreen),
            })),
        }
      : null;

  // The chair of the board of judges sees who has scored the entry on screen (never the scores themselves): they move on
  // once everyone has. With live scoring only the organizer moves on, so the chair judges as the others do.
  const waitingOn =
    // Not at a pageant sub-activity's own pace: nothing is shown to move between, and the organizer starts its deliberation.
    gate.status === "approved" && context.judge.isChair && !offPanel && chairMovesEntries(activity) && !(activity.kind === "pageant" && round && ownPace)
      ? new Set(stillToScore(board).map((j) => j.id))
      : null;
  // Candidate by candidate, everyone on it, whichever parts they judge.
  const panel = waitingOn && (wholeUnit ? judgesFor(board, wholeUnit) : showing.judges).map((j) => ({ id: j.id, name: j.name, photoUrl: j.photoUrl, scored: !waitingOn.has(j.id) }));
  // Where the chair moves everyone from entry to entry, each judge is told so as judging gets under way, once a session.
  const chairMoves =
    gate.status === "approved" && !offPanel && !ownPace && chairMovesEntries(activity)
      ? {
          me: context.judge.isChair,
          // An event's one chair, whichever parts they judge.
          name: (activity.kind === "pageant" ? showing.judges : board.judges).find((j) => j.isChair)?.name ?? null,
          key: `${activity.id}:${context.judge.id}:${activity.sessionStartedAt ?? ""}`,
        }
      : null;

  // A tie at a cut is the chair's to break, here, once every score it counts is in and signed off: the first such cut on
  // their board not confirmed yet. Who's tied, and the chair's picks so far: never anyone's scores or totals. Once the
  // organizer confirms it, the chair is told so, until judges are moved on to another sub-activity.
  const onScreenUnit = board.rounds.find((r) => r.id === activity.currentRoundId);
  const chairing = activity.kind === "pageant" && activity.sessionState === "live" && gate.status === "approved" && context.judge.isChair;
  // The cut as confirmCut sees it, deductions and all, so a tie they make is the chair's to break. Only who's tied
  // reaches the screen (below), never a total or a deduction.
  const cutBoard = chairing ? ((await getAdminBoard(context.activityId)) ?? board) : board;
  const chairsCuts = chairing
    ? programOrder(board.rounds)
        // Not on a database without migration 048, where the organizer breaks it on the desk.
        .filter((r) => r.cutSize !== null && r.cutTies !== undefined && cutChair(board, r)?.id === context.judge.id)
        .map((r) => ({ round: r, plan: cutPlan(cutBoard, r) }))
    : [];
  const tiedCut =
    chairsCuts.find(({ round, plan }) => round.cutEntryIds === null && plan.ready && plan.ties.length > 0) ??
    chairsCuts.find(
      ({ round, plan }) =>
        round.cutEntryIds !== null &&
        !!round.cutTies?.length &&
        plan.ties.length > 0 &&
        !!onScreenUnit &&
        unitOf(board.rounds, onScreenUnit).id === round.id,
    );
  const cutTie = tiedCut
    ? {
        roundId: tiedCut.round.id,
        size: tiedCut.plan.size,
        final: tiedCut.plan.final,
        ties: tiedCut.plan.ties.map((t) => ({
          key: t.rows.map((r) => r.entry.id).join(","),
          place: t.rows[0].rank ?? 0,
          places: t.places,
          onTheLine: t.onTheLine,
          candidates: t.rows.map((r) => ({ id: r.entry.id, name: r.entry.name, number: r.number, photoUrl: r.entry.photoUrl })),
        })),
        sent: chairPicks(tiedCut.plan, tiedCut.round.cutTies),
        // Picks sent for a tie that a corrected score has changed since: they no longer count.
        stale: !!tiedCut.round.cutTies?.length && chairPicks(tiedCut.plan, tiedCut.round.cutTies) === null,
        confirmed: tiedCut.round.cutEntryIds !== null,
        correctionOpen: (allCorrections ?? []).some((c) => c.status === "open"),
      }
    : null;

  // Once judging has started, leaving the screen asks first: not before the device is approved, nor for a preliminary
  // judge whose part is done.
  const partDone = board.activity.kind === "pageant" && context.judge.panel === "preliminary" && segmentPhase(board.activity, "preliminary") === "ended";
  const judging = gate.status === "approved" && (board.activity.sessionState === "live" || board.activity.sessionState === "deliberation") && !partDone;

  // The panel's short message is kept outside it, so it outlives the panel's fresh start (see ToastKeeper).
  return (
    <ToastKeeper>
      <LeaveJudging active={judging} judgeName={context.judge.name} />
      <ScoringPanel
        // A fresh panel for each pageant sub-activity: the scores it remembers saving (until the refreshed page
        // has them) belong to the sub-activity they were given in, and must not mark a candidate scored in the next one.
        key={round?.id ?? "activity"}
        // Under review, the sub-activity's screen is a deliberation's.
        activity={reviewing ? { ...showing.activity, sessionState: "deliberation" } : showing.activity}
        judge={context.judge}
        // A withdrawn entry isn't scored any more: judges don't see it.
        entries={showing.entries.filter((e) => !isWithdrawn(e))}
        myScores={mine}
        notes={notes}
        breakdown={breakdown}
        corrections={corrections}
        deliberation={reviewing ?? deliberation}
        deliberationReady={deliberationReady}
        gate={gate}
        panel={panel}
        chairMoves={chairMoves}
        round={round ? { id: round.id, name: round.name, timerSeconds: round.timerSeconds, ledOutOfTen: round.ledOutOfTen } : null}
        offPanel={offPanel}
        segmentFresh={segmentFresh}
        assistance={assistance}
        ownBreakdowns={reopens ? ((round ? roundBreakdowns : breakdowns) ?? {}) : null}
        parts={parts}
        reviewParts={reviewPart ? { list: reviewParts.map((p) => ({ id: p.id, name: p.name, done: eventOwnPace && partFinished(p.id) })), current: reviewPart.id } : null}
        cutTie={cutTie}
        // The timer counts down on the server's clock. A Server Component renders once per request, so this is the request time.
        // eslint-disable-next-line react-hooks/purity
        serverNow={Date.now()}
      />
    </ToastKeeper>
  );
}
