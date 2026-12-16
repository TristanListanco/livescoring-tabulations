import { getOverall } from "@/lib/data";
import { overallResponse } from "@/lib/exports";
import { overallStandings } from "@/lib/overall";
import { canManageActivity, currentAdmin } from "@/lib/session";
import { traced } from "@/lib/observe";

/** An overall's standings as a PDF, for its owner: provisional until every quest is final, and it says so. */
export const GET = traced("GET /admin/overall/[id]/export", async function GET(request: Request, { params }: RouteContext<"/admin/overall/[id]/export">) {
  const session = await currentAdmin();
  if (!session) return new Response("Sign in to the admin panel first.", { status: 401 });
  const overall = await getOverall((await params).id);
  if (!overall || !canManageActivity(session, overall.ownerId)) return new Response("Overall not found.", { status: 404 });

  const { rows, final, finalCount } = overallStandings(overall.quests, overall.teams);
  const count = overall.quests.length;
  const sheet = {
    name: overall.name,
    quests: overall.quests.map((q) => ({ name: q.board.activity.name, weight: q.weight })),
    rows: rows.map((r) => ({ team: r.team.name, rank: r.rank, points: overall.quests.map((q) => r.points.get(q.board.activity.id) ?? null), total: r.total })),
    status: final ? "Final" : `Provisional: ${finalCount} of ${count} ${count === 1 ? "quest" : "quests"} final`,
  };
  return overallResponse(sheet, overall.ownerId, new URL(request.url).searchParams);
});
