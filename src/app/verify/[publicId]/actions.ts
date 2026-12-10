"use server";

import { checkableActivity, getAdminBoard } from "@/lib/data";
import { sheetsNow } from "@/lib/exports";
import type { ActionResult } from "@/lib/types";

const no = (error: string): ActionResult => ({ ok: false, error });

/**
 * Checks a results sheet someone has (an accounting firm verifying the results, say) against the activity's results as
 * they stand now, from the address printed on the sheet: its report ID says which results it was printed from. Says
 * only whether it matches and which sheet it is, never a score.
 */
export async function checkSheet(publicId: string, _previous: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const activity = await checkableActivity(publicId);
  if (!activity) return no("These results can't be checked here: the activity is gone.");
  const board = await getAdminBoard(activity.id);
  const sheets = board ? await sheetsNow(board) : [];
  if (!sheets.length) return no(`${activity.name} has no official results right now, so there's nothing to check a sheet against.`);

  const typed = String(formData.get("report_id") ?? "").replace(/\s+/g, "").toUpperCase();
  if (!typed) return no("Type the report ID printed at the top of the sheet.");
  const labels = [...new Set(sheets.filter((s) => s.reportId === typed).map((s) => `“${s.label}”`))];
  if (!labels.length) {
    return no(`${typed} isn't the report ID of any of ${activity.name}'s results as they stand now: the sheet is from another activity, or a score has changed since it was printed.`);
  }
  return { ok: true, message: `${typed} is the report ID of ${labels.join(" and ")}, as ${activity.name}'s results stand now.` };
}
