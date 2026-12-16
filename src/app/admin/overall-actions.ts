"use server";

import { redirect } from "next/navigation";
import { isUuid } from "@/lib/codes";
import { lacksOveralls } from "@/lib/data";
import { changed } from "@/lib/live-cache";
import { log } from "@/lib/log";
import { traced } from "@/lib/observe";
import { parseShare } from "@/lib/pageant-setup";
import { canManageActivity, currentAdmin, requireAdmin } from "@/lib/session";
import { db } from "@/lib/supabase/server";
import type { ActionResult } from "@/lib/types";
import type { FormResult } from "./actions";

// Overalls (see overall.ts): several events, its quests, weighted, and the teams their entries represent. Managed as an
// activity is: an organizer's own, or the super admin's when no organizer owns it.

const MAX_NAME = 120;
const MAX_TEAMS = 100;
const OVERALL_HINT = "Overalls need a database update. Run supabase/migrations/056_overall.sql in the Supabase SQL editor.";

const ok = (message?: string): ActionResult => ({ ok: true, message });
const err = (error: string): ActionResult => ({ ok: false, error });
const NOT_FOUND = err("Overall not found. Reload the page.");
/** A database failure the organizer can't fix from the panel: the details go to the server log, not the screen. */
const dbErr = (error: { message: string; code?: string }): ActionResult => {
  log("error", "db_failed", { code: error.code, error: error.message });
  return err("That didn’t save. Check the connection and try again.");
};
/** Before migration 056: the super admin (the developer) gets the file to run, an organizer who can run it. */
async function needsMigration(): Promise<ActionResult> {
  if ((await currentAdmin())?.kind === "super") return err(OVERALL_HINT);
  log("error", "needs_migration", { hint: OVERALL_HINT });
  return err("This needs a database update. Ask your Tabulous administrator to apply it, then try again.");
}
const failed = (error: { message: string; code?: string }) => (lacksOveralls(error) ? needsMigration() : dbErr(error));

const cleanName = (value: unknown) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME);

/** The overall, when this admin manages it: its owner, which its quests must share. */
async function manageOverall(id: unknown): Promise<{ ownerId: string | null } | null> {
  const session = await requireAdmin();
  if (typeof id !== "string" || !isUuid(id)) return null;
  const { data, error } = await db().from("overalls").select("owner_id").eq("id", id).maybeSingle();
  if (error || !data) return null;
  const ownerId = (data as { owner_id: string | null }).owner_id;
  return canManageActivity(session, ownerId) ? { ownerId } : null;
}

/** A quest's weight as typed: more than 0 and at most 100, with up to two decimal places. */
function readWeight(value: unknown): number | null {
  const weight = parseShare(String(value ?? ""));
  return weight > 0 && weight <= 100 ? weight : null;
}

export const createOverall = traced("createOverall", async function createOverall(_prev: FormResult, data: FormData): Promise<FormResult> {
  const session = await requireAdmin();
  const name = cleanName(data.get("name"));
  if (!name) return err("Name the overall.");
  const { data: row, error } = await db()
    .from("overalls")
    .insert({ name, owner_id: session.kind === "super" ? null : session.admin.id })
    .select("id")
    .single();
  if (error) return failed(error);
  redirect(`/admin/overall/${(row as { id: string }).id}`);
});

export const renameOverall = traced("renameOverall", async function renameOverall(id: string, typed: string): Promise<ActionResult> {
  if (!(await manageOverall(id))) return NOT_FOUND;
  const name = cleanName(typed);
  if (!name) return err("Name the overall.");
  const { error } = await db().from("overalls").update({ name }).eq("id", id);
  if (error) return failed(error);
  changed();
  return ok(`Renamed ${name}`);
});

/** The overall goes; its events stay as they are, out of it, and their entries lose their teams. */
export const deleteOverall = traced("deleteOverall", async function deleteOverall(id: string): Promise<ActionResult> {
  if (!(await manageOverall(id))) return NOT_FOUND;
  const { error } = await db().from("overalls").delete().eq("id", id);
  if (error) return failed(error);
  redirect("/admin");
});

/** One of the owner's events joins the overall as a quest, with its weight: only an event in no other overall. */
export const addQuest = traced("addQuest", async function addQuest(id: string, activityId: string, typedWeight: string): Promise<ActionResult> {
  const overall = await manageOverall(id);
  if (!overall) return NOT_FOUND;
  const weight = readWeight(typedWeight);
  if (weight === null) return err("Give the quest a weight from 0.01 to 100, like 35.");
  if (typeof activityId !== "string" || !isUuid(activityId)) return err("Choose an event.");
  const { data: event } = await db().from("activities").select("kind, owner_id, overall_id, archived_at").eq("id", activityId).maybeSingle();
  const found = event as { kind?: string; owner_id: string | null; overall_id?: string | null; archived_at?: string | null } | null;
  if (!found || found.owner_id !== overall.ownerId) return err("That event isn’t one of yours. Reload the page.");
  if (found.kind === "pageant") return err("A pageant can’t be a quest: only an event can.");
  if (found.archived_at) return err("That event is archived. Restore it first.");
  if (found.overall_id) return err(found.overall_id === id ? "That event is already a quest here." : "That event is already in another overall.");
  const { data, error } = await db().from("activities").update({ overall_id: id, overall_weight: weight }).eq("id", activityId).is("overall_id", null).select("name");
  if (error) return failed(error);
  if (!data.length) return err("That event just joined an overall. Reload the page.");
  changed();
  return ok(`${(data[0] as { name: string }).name} added at ${weight}%`);
});

export const setQuestWeight = traced("setQuestWeight", async function setQuestWeight(id: string, activityId: string, typedWeight: string): Promise<ActionResult> {
  if (!(await manageOverall(id))) return NOT_FOUND;
  const weight = readWeight(typedWeight);
  if (weight === null) return err("Give the quest a weight from 0.01 to 100, like 35.");
  if (typeof activityId !== "string" || !isUuid(activityId)) return NOT_FOUND;
  const { data, error } = await db().from("activities").update({ overall_weight: weight }).eq("id", activityId).eq("overall_id", id).select("name");
  if (error) return failed(error);
  if (!data.length) return NOT_FOUND;
  changed();
  return ok(`${(data[0] as { name: string }).name}: ${weight}%`);
});

/** The event leaves the overall, as it was, and its entries lose their teams. */
export const removeQuest = traced("removeQuest", async function removeQuest(id: string, activityId: string): Promise<ActionResult> {
  if (!(await manageOverall(id))) return NOT_FOUND;
  if (typeof activityId !== "string" || !isUuid(activityId)) return NOT_FOUND;
  const { data, error } = await db().from("activities").update({ overall_id: null, overall_weight: null }).eq("id", activityId).eq("overall_id", id).select("name");
  if (error) return failed(error);
  if (!data.length) return NOT_FOUND;
  const teams = await db().from("entries").update({ team_id: null }).eq("activity_id", activityId).not("team_id", "is", null);
  if (teams.error) return failed(teams.error);
  changed();
  return ok(`${(data[0] as { name: string }).name} removed`);
});

export const addTeam = traced("addTeam", async function addTeam(id: string, typed: string): Promise<ActionResult> {
  if (!(await manageOverall(id))) return NOT_FOUND;
  const name = cleanName(typed);
  if (!name) return err("Name the team.");
  const { count, error: countError } = await db().from("overall_teams").select("id", { count: "exact", head: true }).eq("overall_id", id);
  if (countError) return failed(countError);
  if ((count ?? 0) >= MAX_TEAMS) return err(`An overall has at most ${MAX_TEAMS} teams.`);
  const { error } = await db().from("overall_teams").insert({ overall_id: id, name, position: count ?? 0 });
  if (error) return failed(error);
  changed();
  return ok(`${name} added`);
});

/** The team's overall, when this admin manages it. */
async function teamOverall(teamId: unknown): Promise<string | null> {
  if (typeof teamId !== "string" || !isUuid(teamId)) return null;
  const { data } = await db().from("overall_teams").select("overall_id").eq("id", teamId).maybeSingle();
  const overallId = (data as { overall_id: string } | null)?.overall_id ?? null;
  return overallId && (await manageOverall(overallId)) ? overallId : null;
}

export const renameTeam = traced("renameTeam", async function renameTeam(teamId: string, typed: string): Promise<ActionResult> {
  if (!(await teamOverall(teamId))) return NOT_FOUND;
  const name = cleanName(typed);
  if (!name) return err("Name the team.");
  const { error } = await db().from("overall_teams").update({ name }).eq("id", teamId);
  if (error) return failed(error);
  changed();
  return ok(`Renamed ${name}`);
});

/** The team goes, and its entries are left with none. */
export const removeTeam = traced("removeTeam", async function removeTeam(teamId: string): Promise<ActionResult> {
  if (!(await teamOverall(teamId))) return NOT_FOUND;
  const { data, error } = await db().from("overall_teams").delete().eq("id", teamId).select("name");
  if (error) return failed(error);
  changed();
  return ok(`${(data[0] as { name: string } | undefined)?.name ?? "Team"} removed`);
});

/** The team a quest's entry represents (null: none). A team has one entry in each quest. */
export const setEntryTeam = traced("setEntryTeam", async function setEntryTeam(entryId: string, teamId: string | null): Promise<ActionResult> {
  await requireAdmin();
  if (typeof entryId !== "string" || !isUuid(entryId)) return NOT_FOUND;
  // Two lookups: entries and activities are linked more than one way (an activity's current entry), so no embed.
  const { data: entry, error: entryError } = await db().from("entries").select("name, activity_id").eq("id", entryId).maybeSingle();
  if (entryError) return failed(entryError);
  const found = entry as { name: string; activity_id: string } | null;
  if (!found) return NOT_FOUND;
  const { data: quest, error: questError } = await db().from("activities").select("overall_id").eq("id", found.activity_id).maybeSingle();
  if (questError) return failed(questError);
  const overallId = (quest as { overall_id: string | null } | null)?.overall_id;
  if (!overallId || !(await manageOverall(overallId))) return NOT_FOUND;
  let teamName: string | null = null;
  if (teamId !== null) {
    if (typeof teamId !== "string" || !isUuid(teamId)) return NOT_FOUND;
    const { data: team } = await db().from("overall_teams").select("name").eq("id", teamId).eq("overall_id", overallId).maybeSingle();
    if (!team) return err("That team isn’t in this overall. Reload the page.");
    teamName = (team as { name: string }).name;
  }
  const { error } = await db().from("entries").update({ team_id: teamId }).eq("id", entryId);
  if (error?.code === "23505") return err(`${teamName} already has an entry in this quest.`);
  if (error) return failed(error);
  changed();
  return ok(teamName ? `${found.name}: ${teamName}` : `${found.name}: no team`);
});
