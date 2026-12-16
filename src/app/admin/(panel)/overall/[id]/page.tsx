import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getOverall, type Overall } from "@/lib/data";
import { overallStandings, questFinal } from "@/lib/overall";
import { formatScore, isWithdrawn } from "@/lib/scoring";
import { canManageActivity, currentAdmin, requireAdmin, type AdminSession } from "@/lib/session";
import { BackLink } from "../../back-link";
import { SessionStatus } from "../../session-status";
import { AddQuest, AddTeam, EntryTeam, OverallSettings, QuestWeight, RemoveQuest, TeamRow } from "./overall-editor";

const canSee = (session: AdminSession | null, overall: Overall | null): overall is Overall => !!overall && canManageActivity(session, overall.ownerId);

export async function generateMetadata({ params }: PageProps<"/admin/overall/[id]">): Promise<Metadata> {
  const [session, overall] = await Promise.all([currentAdmin(), getOverall((await params).id)]);
  return { title: canSee(session, overall) ? overall.name : "Overall not found" };
}

/** Points as the standings show them: two decimal places. */
const points = (n: number) => formatScore(n, 2);

export default async function OverallPage({ params }: PageProps<"/admin/overall/[id]">) {
  const id = (await params).id;
  const [session, overall] = await Promise.all([requireAdmin(), getOverall(id)]);
  if (!canSee(session, overall)) notFound();

  const { quests, teams } = overall;
  const { rows, final, finalCount } = overallStandings(quests, teams);
  const weightSum = Math.round(quests.reduce((n, q) => n + q.weight, 0) * 100) / 100;
  const unassigned = quests.reduce((n, q) => n + q.board.entries.filter((e) => !e.teamId && !isWithdrawn(e)).length, 0);

  return (
    <>
      <BackLink href="/admin">Activities</BackLink>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-4">
        <h1 className="title wrap-anywhere">{overall.name}</h1>
        {quests.length > 0 && teams.length > 0 && (
          <a href={`/admin/overall/${id}/export`} className="btn btn-quiet" download>
            Download PDF
          </a>
        )}
      </div>

      <section aria-labelledby="standings" className="mt-8">
        <h2 id="standings" className="title-sm">
          Standings
        </h2>
        <p className="hint mt-1">
          {quests.length === 0
            ? "Add the quests below, then the teams."
            : final
              ? "Final: every quest’s results are in."
              : `Provisional: ${finalCount} of ${quests.length} ${quests.length === 1 ? "quest" : "quests"} final. A quest counts for a team once its entry is scored by every judge.`}
        </p>
        {weightSum !== 100 && quests.length > 0 && (
          <p className="note mt-3">Weights add up to {weightSum}%, not 100%: totals are out of {weightSum}.</p>
        )}
        {teams.length > 0 && quests.length > 0 && (
          <div tabIndex={0} role="region" aria-label="Standings table" className="card mt-4 overflow-x-auto">
            <table className="table min-w-[32rem]">
              <thead>
                <tr>
                  <th className="w-16">Rank</th>
                  <th>Team</th>
                  {quests.map((q) => (
                    <th key={q.board.activity.id} className="text-right">
                      {q.board.activity.name}
                      <span className="block font-normal text-prussian/70">{q.weight}%</span>
                    </th>
                  ))}
                  <th className="text-right">Total</th>
                </tr>
              </thead>
              <tbody className="tabular">
                {rows.map((row) => (
                  <tr key={row.team.id}>
                    <td>{row.rank ?? <span className="text-prussian/50">—</span>}</td>
                    <td className="font-medium">{row.team.name}</td>
                    {quests.map((q) => {
                      const p = row.points.get(q.board.activity.id);
                      return (
                        <td key={q.board.activity.id} className="text-right">
                          {p === undefined ? <span className="text-prussian/50">—</span> : points(p)}
                        </td>
                      );
                    })}
                    <td className="text-right font-semibold">{points(row.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="quests" className="mt-10">
        <h2 id="quests" className="title-sm">
          Quests
        </h2>
        <p className="hint mt-1">Each quest is an event of its own, with its own participants and judges. A team’s points in it: the weight × its entry’s result ÷ the event’s maximum.</p>
        <div className="card mt-4 p-5 sm:p-7">
          {quests.length > 0 && (
            <ul className="mb-6 divide-y divide-line">
              {quests.map(({ board, weight }) => (
                <li key={board.activity.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0">
                  <div className="min-w-0 flex-1 basis-48">
                    <Link href={`/admin/${board.activity.id}`} className="font-semibold text-regal wrap-anywhere hover:underline">
                      {board.activity.name}
                    </Link>
                    <p className="hint mt-0.5">
                      <SessionStatus state={board.activity.sessionState} className="text-sm" />
                      {questFinal(board.activity) ? " · Final" : ""}
                    </p>
                  </div>
                  <QuestWeight overallId={id} questId={board.activity.id} name={board.activity.name} weight={weight} />
                  <RemoveQuest overallId={id} questId={board.activity.id} name={board.activity.name} />
                </li>
              ))}
            </ul>
          )}
          <AddQuest overallId={id} open={overall.open} />
        </div>
      </section>

      <section aria-labelledby="teams" className="mt-10">
        <h2 id="teams" className="title-sm">
          Teams
        </h2>
        <p className="hint mt-1">The colleges, departments or sections the participants represent. A team has one entry in each quest.</p>
        <div className="card mt-4 space-y-3 p-5 sm:p-7">
          {teams.map((team) => (
            <TeamRow key={`${team.id}-${team.name}`} team={team} />
          ))}
          <div className={teams.length ? "pt-3" : ""}>
            <AddTeam overallId={id} />
          </div>
        </div>
      </section>

      {quests.length > 0 && teams.length > 0 && (
        <section aria-labelledby="participants" className="mt-10">
          <h2 id="participants" className="title-sm">
            Participants
          </h2>
          <p className="hint mt-1">
            {unassigned === 0
              ? "Every participant has a team."
              : `${unassigned} ${unassigned === 1 ? "participant has" : "participants have"} no team, and won’t count for one.`}
          </p>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {quests.map(({ board }) => (
              <div key={board.activity.id} className="card p-5">
                <h3 className="font-semibold wrap-anywhere">{board.activity.name}</h3>
                {board.entries.length === 0 ? (
                  <p className="hint mt-2">No entries yet.</p>
                ) : (
                  <ul className="mt-3 divide-y divide-line">
                    {[...board.entries]
                      .sort((a, b) => a.position - b.position)
                      .map((entry) => (
                        <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                          <span className="min-w-0 wrap-anywhere">
                            {entry.name}
                            {isWithdrawn(entry) && <span className="hint"> · Withdrawn</span>}
                          </span>
                          <EntryTeam
                            key={`${entry.id}-${entry.teamId ?? ""}`}
                            entry={{ id: entry.id, name: entry.name }}
                            teamId={entry.teamId ?? null}
                            teams={teams}
                            taken={board.entries.filter((e) => e.id !== entry.id && e.teamId).map((e) => e.teamId!)}
                          />
                        </li>
                      ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <section aria-labelledby="overall-settings" className="mt-10">
        <h2 id="overall-settings" className="title-sm">
          Settings
        </h2>
        <div className="card mt-4 p-5 sm:p-7">
          <OverallSettings key={overall.name} overallId={id} name={overall.name} />
        </div>
      </section>
    </>
  );
}
