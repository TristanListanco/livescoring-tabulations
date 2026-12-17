# State machines

Tabulous runs on a handful of state machines. Most aren't one declared table: a state lives in a column (or a few), and its moves are checked in a server action, held again by a database trigger, and shown by the panel. This page lists each one, where it lives, what moves it, and which layer guards each move, so a change to one can be made in every place it's checked.

**Where the rules live in code:**
- **`src/lib/lifecycle.ts`:** the activity's phases, the moves between them (`SESSION_MOVES`, `canMove`), a pageant's segments (`segmentPhase`, `runningSegment`, `canMoveSegment`), what can still change in each phase (`editable`), and the mode helpers (`scoresGoOutLive`, `hasLedWall`). It's pure and tested (`lifecycle.test.ts`). Server actions check moves there before writing, and the panel asks there what to offer.
- **`supabase/schema.sql`:** the triggers, which hold the same rules for anything that slips past the server: a stale tab, two requests at once, a direct database call.

Guard columns below: **S** server action, **D** database trigger or constraint, **U** what the panel offers. A move with **S** but no **D** relies on every caller going through the server.

---

## 1. Activity lifecycle (the core)

**Lives in:**
- `activities.session_state` (`draft` · `live` · `deliberation` · `ended`)
- `session_started_at`, `signed_off_at`, `archived_at`
- `phaseOf()` names the phases.

**Phases:**
- **`setup`:** not started yet.
- **`setup-after-reset`:** draft, but it started before and its scores were reset. The panel and the rules stay locked.
- **`live`:** judges are scoring.
- **`deliberation`:** an event without live scoring, with every entry scored. Judges review, correct and sign.
- **`ended`:** judging is over.
- **`signed-off`:** ended through the deliberation, signed by every judge and the organizer.
- **`archived`:** put away for good; it can only be read, exported or deleted.

| Move | From | Triggered by | Guards |
|------|------|--------------|--------|
| start | setup, setup-after-reset | `setSessionState(…, "live")` | **S** needs judges, entries, a chair without live scoring, and for a pageant the preliminary's board (judges and chair); every judge whose screen opens signed in (`signInGap`). A pageant's start is its preliminary's. **U** offered once they are |
| deliberate | live | `beginDeliberation` (desk, or the chair's `startDeliberation`) | **S** `deliberationGap`. **D** `check_deliberation` (every score in), `check_entry_added` |
| end | live, deliberation | `setSessionState(…, "ended")`, and `endWhenEveryScoreIsIn` with live scoring | **S** needs the password; a deliberation also needs every signature, no unbroken tie and the organizer's signature; a pageant needs pageant proper running and its deliberated sub-activities signed off. **D** `check_deliberation` (signatures and sign-off) |
| redeliberate | signed-off | `setSessionState(…, "deliberation")` → `redeliberate` | **S** needs the password; writes only if still ended |
| reset | any but archived | `resetScores` | **S** needs the password; clears the scores, moves to draft and retries if a score lands in between, then clears once more what a judge signed or noted meanwhile. **D** `check_session_restart` (no scores when moving to draft) |
| archive | ended, signed-off | `archiveActivity` | **S** needs the password and no open correction; the dialog says when results can't be downloaded. **D** `activities_archived_ended_check`, `forbid_unarchive`, `sign_out_on_archive` |

**Ended is for good:** nothing takes a session from ended back to live (**S** `setSessionState`, **D** `check_session_reopen`, migration 050). A signed-off one can be deliberated again, and Reset scores starts it over; resetting pageant proper alone leaves an ended pageant live between the segments (the trigger lets that through as `proper_started_at` is cleared).

**Every write only happens from the state it was decided on** (`.eq("session_state", …)`), and it checks that a row changed, so a stale click or a second request changes nothing and says so.

**Gaps:**
- The database doesn't hold "no unbroken ties at end".
- The database doesn't refuse deliberation → live (the server does).

## 2. What can still change (`editable`)

| Part | Phases | Notes |
|------|--------|-------|
| judges | setup; a pageant's pageant proper judges until pageant proper starts | **D** `judges_locked` (insert and delete; migrations 039 and 040) and `set_judge_chair`. Photos, boards and an event's parts (`setJudgeParts`) are **S** only; moving a judge between boards stays locked once the preliminary starts. |
| a judge's name, the activity's name, its signatories | until archived | **S** (`renameJudge`, `updateSettings`, `saveSignatories`): a misspelt name can be corrected at any stage, and the results print it as corrected. |
| rules (live scoring, timer, own pace, decimal places, an event's criteria totals) | setup | **S**; writes are conditional on still being draft |
| running order, program, guides | setup, setup-after-reset; a pageant's pageant proper sub-activities until pageant proper starts | **D** `set_entry_order` for the order. `savePageant` keeps the preliminary's part as saved once it has started. A sub-activity's decimal places and totals can also change from Settings (`setRoundScoring`), under the same lock for its segment. |
| entries | until ended | Each action has finer rules: no adding in deliberation, and nothing scored or on screen can be removed |
| judges' options (see ranking) | until ended | |
| an event's special awards | setup, setup-after-reset, live; with live scoring, until archived | **S** (`setSpecialAwards`). They lock once the deliberation starts, where their ties are broken (`awardTies`, refused at both sign-offs), so the judges sign them as they'll stand. |
| an event's deductions (giving and taking back) | setup, setup-after-reset, live | **S** (`addDeduction`, `removeDeduction` via `deductionsOpen`). Before the deliberation, so the judges sign the results as they'll stand. A pageant's follow its segments instead: until pageant proper starts. |

Pass the segment (`editable(activity, part, "proper")`) for a pageant's pageant proper judges and program.

## 3. Activity mode

**Lives in:** `kind` × `live_scoring` × `independent_scoring` (an event's), and a pageant's `rounds.live_scoring` × `rounds.independent_scoring` (migration 041).

**Modes:**
- a live event: scores show as they come in;
- a deliberated event: scores stay with the judges until everyone has signed;
- an own-pace event: a deliberated event where judges pick entries themselves;
- an event in parts (live, deliberated, or at its judges' own pace): weighted parts, each with its own scoring, kept as a pageant's are (one container round worth 100, its parts under it; `src/lib/event-parts.ts`). Judged entry by entry (`rounds.candidate_order`: the container on judges' screens, each judge scoring the entry shown on every part, as a pageant's candidate by candidate) or part by part (the desk puts one part on screens with `setCurrentRound`, then moves through the entries), or at its judges' own pace (its parts carry `rounds.independent_scoring` as a pageant sub-activity's do, and the container never goes entry by entry: nothing is shown and there's no timer; each judge picks the part, `?part=`, the first they haven't scored every entry in unless asked, and the entry; the desk switches no part and counts a score per part, `partProgress`; the chair starts the deliberation once every part is in). With a deliberation its parts can have their own judges, judging at the same time (`judges.part_ids`, migration 055: null, every part; set on the Judges tab by `setJudgeParts` until the panel locks, and `everyJudgeEveryPart`): `onPanel` keeps a judge to their parts, so their screen lists only those and their part-by-part wait says the part has its own judges; `ownJudges` makes an entry's total each part's average over its own judges at its share, once every part's judges are in, carried by every judge (no judge has a total: no judges' columns in the results PDF, no totals in the tally or the score sheets); each part needs a judge before the start (`partGap`), and live scoring stays off while any judge has parts (`setLiveScoring`). Rankings, ties, the deliberation's start, the results PDF, the tally, the live results and (entry by entry) the LED wall use `combinedBoard`: each judge's weighted total out of 100, counted once they've scored every part; beside the total, the results PDF, the live results and the tally show each part's points of its share over the same judges, and before an entry has a total over whoever has scored that part, with the results' own ranks and totals (`partPoints`); the live results count each part's score (`partProgress`);
- a pageant, whose scores go out live, except a sub-activity set to deliberate (see section 15), which can also be judged at its judges' own pace.

**Helpers:** `scoresGoOutLive` (also "has an LED wall" and the "Live" status), `resultsReleased` (in `data.ts`), `atOwnPace` and `chairMovesEntries` (in `judging.ts`), `roundAtOwnPace` (in `pageant.ts`; `showingBoard` narrows the shown board to it, so `atOwnPace` reads it for the sub-activity on screens; a pageant's own row never sets `independent_scoring`).

**Starting:** every judge a start opens screens for (`startBoard`, in `judging.ts`: an event's every judge, a pageant's preliminary board, or pageant proper's in the break) signs in first, with an approved device: `signInGap` says who's still out, on the desk under its start and from the server if it's asked for anyway. `startReady` says when they all have. The activity's other tabs then show "All N judges are in" (`JudgesIn`), whose button opens the Session tab with that start asked (`?start=1`, `?start=proper`).

## 4. Deliberation

**Steps:** reviewing → ties open → a correction open → every judge signed → the organizer signs, which ends the session.

In parts, it starts once every judge has scored every entry on every part (**S** `deliberationGap`, **D** `check_deliberation`, migration 050), or with parts that have their own judges, on each of their parts (migration 055). Each judge reviews their scores a part at a time (`?part=`), and a correction names its part (`requestCorrection`'s round); ties are of the totals over every part.

| Guard | Where |
|-------|-------|
| Ties broken before anyone signs | **S** `signOff`, `setSessionState` |
| Signatures voided by any score change | **D** `void_signatures*` triggers |
| Every judge signed before the end | **D** `check_deliberation` |
| The organizer's signature taken back if the end doesn't happen | **S** removes only the row its own request wrote |

## 5. Judge device

**Lives in:** `judge_devices.status`.

**States:**
- **pending:** signed in with the code and waiting.
- **approved:** the one device that scores.
- **revoked:** signed out, turned away or replaced. It's final.
- **gone:** the row is deleted by a reset or an archive, or (a request waiting) when it's older than the judge's newest five waiting.

| Move | Where | Guards |
|------|-------|--------|
| → pending | `devices.ts` on sign-in | **S** failed codes counted per device (`judgeForCode`); asking again (`requestApproval`) at most every 5 s per judge (`askedJustNow`); the newest five waiting are kept, older ones deleted |
| pending → approved | `approveDevice` | **S** `canApprove`: only a waiting device, and only while it's still waiting. **D** one approved device per judge (unique index) |
| → revoked | `revokeDevice`, the judge signing out, a newer approval | **S** `leavePortal` changes only a device not already revoked |
| → gone | `resetScores` (after the move to draft), `archiveActivity`, `sign_out_on_archive` | |

## 6. Score correction

**Lives in:** `score_corrections.status`.

**States:**
- open
- approved
- rejected
- withdrawn

**Settled** only through `settle_score_correction` (**D**, open rows only).

**Votes:** each vote settles from the votes read after it went in, so two last votes at once still settle it. One open correction per score (**D**).

**Before the deliberation:** an event without live scoring lets a judge change any score they've given while it's live, with no reason and no correction row (**S** `rescore`; **D** `forbid_score_update`, migration 051: the same judge, entry and part, only while the event is live). Once the deliberation starts, a score changes only through a correction.

**Gaps:**
- Opening a correction while live or deliberating is checked by the server only.
- A pageant cut can't be confirmed while a correction is open (**S**), and once confirmed, the scores it ranks by can't be corrected until it's taken back (**S** `requestCorrection`).

## 7. Scoring window and timer

**Lives in:** `scoring_closes_at`, `current_entry_id`, `previous_entry_id`, `previous_round_id`, `previous_closes_at`, `entry_shown_at` (the `previous_*` columns are set by `note_entry_shown`, migration 049).

**Phases** (`timerPhase`):
- open
- closing
- closed

**Guards:**
- **S** `submitScore` with `scoreWindowOpen`, `SUBMIT_GRACE_MS`; at a sub-activity's (or an event's part's) own pace, any candidate (entry) in its pool (`roundPool`), and no one else.
- A pageant's score goes in the sub-activity the judge's screen sent (`pageantScoreRound`): the candidate on screen in the one on screen, or the one moved on from (for `LATE_SCORE_MS`) in the one it was given in, never one judges were moved to meanwhile, nor any other the screen names (`previous_round_id`). A score still on its way as the screen switches sub-activity goes all the same, to the one it was given in.
- A score for the entry moved on from keeps that entry's own timer (`lateAfterTimer`, `previous_closes_at`): one its timer turned away isn't let in by the move.
- **D** `check_score` (only while live; an event's part only by its own judges, migration 055, as **S** `submitScore` and `requestCorrection` check with `onPanel`).
- A score sent again after it was saved counts as saved even if the window has closed since, in a pageant too.

## 8. Pageant rounds and cuts

**Lives in:** `current_round_id`, `rounds.cut_entry_ids` (null means the cut isn't confirmed), `rounds.cut_ties` (the chair's picks for its ties, migration 048).

**Moves:**
- `setCurrentRound`: only a sub-activity of the segment running now (`segmentClosed`), any of them, a judged one again too; not while another is being deliberated; written only while the segments and the sub-activity on screen stand as read (pressed twice, it's done);
- showing a candidate (`setCurrentEntry`, the chair's `moveToEntry`): written only over the sub-activity and candidate on screen as read (`asShown`), so a desk or chair that hasn't caught up can't show one in a sub-activity judges were moved on from. The chair's, to a later candidate (or an event's entry), only once every judge on the panel has scored the one on screen (`stillToScore`); the desk can move on without them. The chair's comes with the entry their screen showed, and is refused once judges are on another (the organizer moved them meanwhile), so a screen that hasn't caught up can't take them back;
- the chair's `breakCutTie`: only the chair of the cut's board (`cutChair`), while the cut is unconfirmed, once it's ready (every score in, every deliberated sub-activity it counts signed off) and has ties, not while a correction is open; sent again, it replaces the first;
- `confirmCut`, which writes only while unconfirmed, not while a correction is open, not before every deliberated sub-activity it counts is signed off (`CutPlan.awaiting`), and with ties only in the chair's picks, while they still fit them (`chairPicks`: a corrected score that changes the tie asks the chair again) and are still the ones the desk showed (changed just then, it's refused, to be checked again); on a database without migration 048, which can't keep the chair's picks, the organizer breaks the tie on the desk, as before; confirmed already with the same candidates (pressed twice, sent again), it's done;
- `undoCut`: only while nobody has scored after it; a later sub-activity on screen goes back to waiting first, then that's checked again.

Neither cut changes once the pageant has ended.

**Gap:** these have no database guards; the server's checks are the only ones.

## 9. Judge screen

**Lives in:** the browser, from `judgeView` in `judging.ts`.

**Layers:**
- the device gate;
- not started, waiting, scoring, scored, deliberation, ended;
- a confirmed score sending, then saved or failed;
- the timer phase;
- the privacy screen.

A confirmed score goes at once, with no undo. The server allows for one still on its way as scoring closes with `SUBMIT_GRACE_MS`, and as judges are moved on with `LATE_SCORE_MS`.

## 10. Judges' calls for help

**Lives in:** `assistance_requests.answered_at` and `cancelled_at`.

**States:**
- open
- answered
- cancelled

A call is answered only while it's open, never once cancelled. One open call per judge (**D**). A new call at most every 5 s per judge (**S** `requestAssistance`), so asking and taking it back can't keep every screen reloading.

## 11. Admin session

**Lives in:** `admin_sessions` rows and a signed cookie.

**States:**
- open
- due for renewal (renewed by `renewAdminSession` while the panel is open)
- ended or expired

**Signing out** isn't allowed while an activity is running or has judges waiting (`accountInUse`).

**Signing in** is with the password, or with a passkey (`admin_passkeys`, migration 052; `passkey-actions.ts`). Both start the same session. A passkey is added on Profile only after the password (`passkeyOptionsToAdd` checks it, then keeps the WebAuthn challenge in a signed HttpOnly cookie for 2 minutes, which `addPasskey` needs). Signing in with one keeps its challenge for 10 minutes, as the email field's suggestions can wait on it, is counted per address like a password, and needs the person verified (fingerprint, face or PIN). An organizer's passkeys go when their password is changed or reset; the super admin's carry ADMIN_PASSWORD's fingerprint and stop working when it changes.

**The password again** (`confirmPassword`, `step-up.ts`, counted per account) before what can't be undone: ending a session, moving or pausing a segment, signing off, deliberating again, resetting, archiving, deleting an activity, handing one to an organizer, and the super admin's deleting an organizer or setting their password.

**Trade-off:** a database error while checking the session lets it through, so a blip doesn't sign the desk out mid-show.

## 12. Create-form drafts

**Lives in:** `activity_drafts.updated_at`.

**States:**
- unsaved
- saved, with a version
- conflict: changed in another window
- claimed by Create
- created, or restored if Create fails
- gone

The forms read **"gone"** from the result's `code: "draft-gone"`, not from its wording. The pageant form is one page, as the event's is; a pageant draft saved while it was in steps opens with the step ignored.

## 13. LED wall

**Lives in:** `led_entry_id`, which follows the entry shown and is cleared when the deliberation starts or the scores are reset.

**Derived states** (`led.ts`):
- each judge's tile is waiting, submitted or shown;
- the average is none, hidden, running or final.

**Wall:** only where `hasLedWall`.

**Out of 10:** a pageant sub-activity scored live by criteria shown as percentages can put its totals on the wall out of 10 (`rounds.led_out_of_ten`, migration 042; `wallBoard`). Nothing else changes: the live results, tally and PDFs keep the percentages.

**Special awards** (`activities.special_awards`, `led_award_id`, migration 050; `src/lib/awards.ts`): an event's, set in Settings until it's archived (**S** `setSpecialAwards` checks each criterion is the event's). Their standings go wherever the results do, worked out on the server from the points behind the scores, never sent with them: the desk once the results are released (`resultsReleased`), the results PDF, and the public board (`loadPublicBoard`). The wall shows the one in `led_award_id` in place of the entry on air once every judge has given its points (`wallAward`); removing that award clears it.

## 14. Pageant segments

**Lives in:** `session_started_at` (the preliminary's start), `activities.preliminary_ended_at`, `activities.proper_started_at` (migration 040), `activities.paused_at` (migration 047: paused in the break), and `session_state` (pageant proper ends with the session). `segmentPhase()` names each segment's phase: setup, live, ended.

| Move | From | Triggered by | Guards |
|------|------|--------------|--------|
| start preliminary | setup | the session's start | as start, above |
| end preliminary | preliminary live | `moveSegment(…, "endPreliminary")` | **S** the password, every preliminary score in, its deliberated sub-activities signed off; writes only while the segments stand as read. **D** `check_score` refuses new preliminary scores after it |
| reopen preliminary | between the two, not paused | `moveSegment(…, "reopenPreliminary")` | **S** only until pageant proper starts |
| start pageant proper | between the two, not paused | `moveSegment(…, "startProper")` | **S** pageant proper's board (three judges, a chair), every one of them signed in (`signInGap`). **D** `check_score` refuses pageant proper scores before it. **U** offered once they're signed in |
| pause | between the two, not paused | `moveSegment(…, "pause")` | **S** the password; writes `paused_at` only while the segments stand as read and it isn't paused; then signs every judge's device out (`signOutJudgeDevices`). Paused, the organizer can sign out (`activityInUse` lets go of it, though deleting the organizer still waits), judges can't sign in (`signInJudgeDevice`), and nothing moves: no reopening, starting pageant proper, deductions or one segment's reset |
| resume | paused | `moveSegment(…, "resume")` | **S** the password; clears `paused_at` only if it's still the one read. Back to the break |
| end pageant proper | pageant proper live | the session's end | as end, above |

**Judges' screens:** a judge of the preliminary only reads "Your part of the pageant is done" once it has ended; one of pageant proper (only, or of both between the segments) reads "Pageant proper starts soon".

**Deductions** stay open through the break after the preliminary, when they're usually tallied, and close when pageant proper starts (`deductionsOpen`).

**The break on the desk:** two steps in order, record deductions and pair pageant proper's judges (approved on the desk, ticked once all are paired), with start pageant proper in the action bar, beside **Pause pageant**. Paused, the desk says so and offers only **Resume pageant**; the status reads "Preliminary done · Paused". The desk offers **End preliminary** only once `preliminaryEndGap` is null, the same check `moveSegment` makes. Once the final cut is confirmed and nothing is left to judge, the desk shows the final placements, with ending pageant proper as its next step. Devices are approved in one place, the panel's approval dialog (`AssistanceAlerts`), on every page: the desk's judge tiles and the Judges tab say a device is waiting (a replacement for an approved one too), with **Review**, which brings the dialog back after **Later**. In a pageant the dialog names the judge's segment. Once the preliminary has ended, its own judges' rows on the Judges tab are faded and say they're done, their sign-in put away.

**Reset** (`resetScores`, `canReset`): both segments (back to not started as if new: `session_started_at` goes too, so its judges, candidates and program can change again; an event's reset keeps it, and its panel stays locked), the preliminary alone until pageant proper starts (it opens again from the start; its deductions and any confirmed cut go), or pageant proper alone once it has started (back to not started, its cuts open again; an ended pageant is live again, between the segments). Judges stay signed in for a segment's reset. A segment's reset is written only while pageant proper stands as read: the preliminary's not once another desk has started pageant proper.

## 15. Deliberation per sub-activity

**Lives in:** `rounds.live_scoring` (false: results after a deliberation; a part follows its sub-activity, unless its results are set for each part), `rounds.deliberation_started_at`, `round_signatures`, `round_signoffs` (migration 040). Each part deliberates on its own.

**Steps:** judged a candidate at a time, or at its judges' own pace (`rounds.independent_scoring`, migration 041: no candidate shown, no timer, any candidate in its pool in any order); a preliminary one in parts can be judged candidate by candidate (`rounds.candidate_order`, migration 045: the sub-activity itself goes on judges' screens, `current_round_id` pointing at it; each judge's screen goes through the parts for the candidate shown on its own, and the audience's shows the last part every judge has finished (`partFor`), the desk counts a judge as scored once they've scored every part (`candidateMarks`), no timer; its parts then deliberate one after another); the audience sees a tick per score (`loadPublicBoard` holds its values) → every score in → the desk starts its deliberation (`startRoundDeliberation`) → its judges review, correct their own with a reason (applied at once) and sign (`signOff` → `signRound`) → the organizer signs it off with their password (`signOffRound`), and its scores go out.

| Guard | Where |
|-------|-------|
| One deliberation at a time; the desk can't switch sub-activity or show a candidate meanwhile | **S** `roundDeliberationGap`, `setCurrentRound`, `showColumns` |
| At its judges' own pace no candidate is shown, and a score only for a candidate in its pool | **S** `showColumns`, `submitScore` |
| Candidate by candidate: the sub-activity goes on whole, never one of its parts alone, and a score goes in a part of it for the candidate shown, never in the sub-activity itself | **S** `setCurrentRound`, `pageantScoreRound`, `requestCorrection` |
| Signatures and sign-off voided by any score change in it | **D** `void_round_signatures` |
| Cuts, the preliminary's end and the pageant's end wait for its sign-off | **S** `awaitingSignoff` |
| Its results PDF waits for its sign-off and prints its judges' signatures | **S** `exports.ts` |

**Gap:** no tie-break step in the deliberation itself: a tie at a cut is broken afterwards by the board's chair (`breakCutTie`, see §8).

## 16. Withdrawn entry

**Lives in:** `entries.withdrawn_at`, `entries.withdrawn_reason` (migration 043; set and cleared together, a reason of 1 to 120 characters). The rules are in `withdrawn.ts`.

**Moves:**
- `withdrawEntry`: an entry (or candidate) that can't go on, with the organizer's reason. Only while judging is live, not while it's on judges' screens, and in a pageant not while a sub-activity is being deliberated nor once the final placements are confirmed (`withdrawGap`). Before the session starts an entry is removed instead. Sent again, it changes nothing.
- `reinstateEntry`: only while judging is live and, in a pageant, while nothing went ahead without them: a confirmed cut they were up for, a sub-activity signed off or under deliberation without their scores, a sub-activity signed off while they were withdrawn, the end of the preliminary without them (`reinstateGap`).

A sub-activity signed off before a candidate withdrew keeps them on its sheets as they were when it was signed (`asSigned`): its judges' signatures stay with what they signed.

From then on it isn't ranked anywhere (`rankEntries`, `standingsBy`: last, no average or total), waited for (`scoreProgress`, `roundProgress`: so a cut, a segment's end, a deliberation and the results go ahead without it) or judged (`showColumns`, `entryNeighbors` pass it over; judges' screens leave it out). A cut takes the next best instead (`cutPlan`). The scores it had stay on record. The audience sees it as withdrawn, never the reason.

| Guard | Where |
|-------|-------|
| No new score for a withdrawn entry (a correction to one it had still goes through) | **D** `check_score`; **S** `showColumns`, `setCurrentEntry` |
| An event's deliberation doesn't wait for a withdrawn entry's scores | **D** `check_deliberation`; **S** `scoreProgress` |
| Withdrawn or reinstated only when it can't undo what's decided | **S** `withdrawGap`, `reinstateGap` |
| The reason stays the organizer's | **S** `loadPublicBoard` |
| Names and details don't change under judges' signatures: not in an event's deliberation once a judge has signed, nor in a pageant for a candidate ranked by a sub-activity being deliberated or signed off | **S** `relabelGap` (`renameEntry`, `setEntryFields`) |

## 17. Overall

**Lives in:** `overalls`, `overall_teams`, `activities.overall_id` and `overall_weight`, `entries.team_id` (migration 056). The rules are in `overall.ts`.

An overall has no phases of its own: its standings follow its quests'. A team's points in a quest count once its entry is scored by every judge (`overallStandings`); the overall is final once every quest is (`questFinal`: ended, and signed off if deliberated). Adding or removing a quest, its weight, the teams and which entry is whose can change at any time, and change only the overall, never a quest's own results.

| Guard | Where |
|-------|-------|
| A quest is one of the overall's owner's events, not archived, in no other overall | **S** `addQuest` |
| A team has at most one entry in each quest | **D** `entries_one_per_team_idx`; **U** a team already given one isn’t offered |
| A weight is more than 0 and at most 100 | **D** `activities_overall_weight_check`; **S** `readWeight` |
| Only the overall's owner (the super admin when it has none) sees or changes it | **S** `manageOverall`, `canManageActivity` |
