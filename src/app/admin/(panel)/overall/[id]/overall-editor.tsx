"use client";

import { useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { typedShare } from "@/lib/pageant-setup";
import { reach } from "@/lib/reach";
import type { ActionResult } from "@/lib/types";
import { addQuest, addTeam, deleteOverall, removeQuest, removeTeam, renameOverall, renameTeam, setEntryTeam, setQuestWeight } from "../../../overall-actions";
import { FormMessage } from "../../form-message";
import { toastSaved } from "../../toaster";

/** Runs an overall's action, toasting what it did and keeping what went wrong to show beside the field. */
function useSave() {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, start] = useTransition();
  const save = (action: () => Promise<ActionResult>, after?: (r: ActionResult) => void) =>
    start(async () => {
      const r = toastSaved(await reach(action));
      setResult(r);
      after?.(r);
    });
  return { pending, save, problem: <FormMessage state={result?.ok ? null : result} small /> };
}

/** A quest's weight, saved once it's changed. */
export function QuestWeight({ overallId, questId, name, weight }: { overallId: string; questId: string; name: string; weight: number }) {
  const [typed, setTyped] = useState(String(weight));
  const { pending, save, problem } = useSave();
  const id = `weight-${questId}`;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save(() => setQuestWeight(overallId, questId, typed));
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <label htmlFor={id} className="sr-only">
        {name}’s weight, in percent
      </label>
      <input
        id={id}
        inputMode="decimal"
        value={typed}
        onChange={(e) => setTyped(typedShare(e.target.value))}
        className="field tabular h-9 w-20 py-0 text-right"
      />
      <span aria-hidden>%</span>
      {typed !== String(weight) && (
        <button type="submit" className="btn btn-quiet btn-sm" disabled={pending}>
          Save<span className="sr-only"> {name}’s weight</span>
        </button>
      )}
      {problem}
    </form>
  );
}

export function RemoveQuest({ overallId, questId, name }: { overallId: string; questId: string; name: string }) {
  return (
    <ConfirmDialog
      triggerLabel={
        <>
          Remove<span className="sr-only"> {name}</span>
        </>
      }
      triggerClassName="btn btn-sm px-2.5 text-danger hover:bg-danger/10"
      title={`Remove ${name} from the overall?`}
      tone="danger"
      confirmLabel="Remove quest"
      onConfirm={async () => toastSaved(await reach(() => removeQuest(overallId, questId)))}
    >
      The event stays as it is, with its scores; it no longer counts here, and its entries lose their teams.
    </ConfirmDialog>
  );
}

/** One of the owner's other events, as a quest, with its weight. */
export function AddQuest({ overallId, open }: { overallId: string; open: { id: string; name: string }[] }) {
  const [eventId, setEventId] = useState("");
  const [weight, setWeight] = useState("");
  const { pending, save, problem } = useSave();
  if (open.length === 0) return <p className="hint">Every one of your events is already in an overall, or archived. Create an event to add it here.</p>;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save(
          () => addQuest(overallId, eventId, weight),
          (r) => {
            if (!r.ok) return;
            setEventId("");
            setWeight("");
          },
        );
      }}
      className="flex flex-wrap items-end gap-3"
    >
      <div className="min-w-0 flex-1 basis-56">
        <label htmlFor="add-quest" className="label">
          Add a quest
        </label>
        <select id="add-quest" value={eventId} onChange={(e) => setEventId(e.target.value)} required className="field">
          <option value="">Choose an event</option>
          {open.map((event) => (
            <option key={event.id} value={event.id}>
              {event.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="add-quest-weight" className="label">
          Weight (%)
        </label>
        <input
          id="add-quest-weight"
          inputMode="decimal"
          required
          placeholder="35"
          value={weight}
          onChange={(e) => setWeight(typedShare(e.target.value))}
          className="field tabular w-24 text-right"
        />
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Adding…" : "Add quest"}
      </button>
      <div className="basis-full">{problem}</div>
    </form>
  );
}

/** A team's name, saved once it's changed, and a way to remove it. */
export function TeamRow({ team }: { team: { id: string; name: string } }) {
  const [typed, setTyped] = useState(team.name);
  const { pending, save, problem } = useSave();
  const id = `team-${team.id}`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save(() => renameTeam(team.id, typed));
        }}
        className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
      >
        <label htmlFor={id} className="sr-only">
          Team name
        </label>
        <input id={id} value={typed} maxLength={120} onChange={(e) => setTyped(e.target.value)} className="field h-9 min-w-0 flex-1 basis-48 py-0" />
        {typed.trim() !== team.name && (
          <button type="submit" className="btn btn-quiet btn-sm" disabled={pending}>
            Save<span className="sr-only"> {team.name}</span>
          </button>
        )}
      </form>
      <ConfirmDialog
        triggerLabel={
          <>
            Remove<span className="sr-only"> {team.name}</span>
          </>
        }
        triggerClassName="btn btn-sm px-2.5 text-danger hover:bg-danger/10"
        title={`Remove ${team.name}?`}
        tone="danger"
        confirmLabel="Remove team"
        onConfirm={async () => toastSaved(await reach(() => removeTeam(team.id)))}
      >
        Its entries in every quest are left with no team, and it leaves the standings.
      </ConfirmDialog>
      <div className="basis-full empty:hidden">{problem}</div>
    </div>
  );
}

export function AddTeam({ overallId }: { overallId: string }) {
  const [name, setName] = useState("");
  const { pending, save, problem } = useSave();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save(
          () => addTeam(overallId, name),
          (r) => {
            if (r.ok) setName("");
          },
        );
      }}
      className="flex flex-wrap items-end gap-3"
    >
      <div className="min-w-0 flex-1 basis-56">
        <label htmlFor="add-team" className="label">
          Add a team
        </label>
        <input id="add-team" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} placeholder="College of Engineering" className="field" />
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Adding…" : "Add team"}
      </button>
      <div className="basis-full">{problem}</div>
    </form>
  );
}

/**
 * The team a quest's entry represents. A team already given another entry in this quest isn't offered: it has one in
 * each quest.
 */
export function EntryTeam({
  entry,
  teamId,
  teams,
  taken,
}: {
  entry: { id: string; name: string };
  teamId: string | null;
  teams: { id: string; name: string }[];
  /** The teams other entries in this quest have. */
  taken: string[];
}) {
  const [value, setValue] = useState(teamId ?? "");
  const { pending, save, problem } = useSave();
  const id = `entry-team-${entry.id}`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="sr-only">
        {entry.name}’s team
      </label>
      <select
        id={id}
        value={value}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.value;
          const before = value;
          setValue(next);
          save(
            () => setEntryTeam(entry.id, next || null),
            (r) => {
              if (!r.ok) setValue(before);
            },
          );
        }}
        className="field h-9 w-auto max-w-full py-0 text-sm"
      >
        <option value="">No team</option>
        {teams.map((team) => (
          <option key={team.id} value={team.id} disabled={taken.includes(team.id)}>
            {team.name}
            {taken.includes(team.id) ? " (has an entry)" : ""}
          </option>
        ))}
      </select>
      {problem}
    </div>
  );
}

/** The overall's name, and deleting it: its events stay as they are. */
export function OverallSettings({ overallId, name }: { overallId: string; name: string }) {
  const [typed, setTyped] = useState(name);
  const { pending, save, problem } = useSave();
  return (
    <div className="space-y-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save(() => renameOverall(overallId, typed));
        }}
        className="flex flex-wrap items-end gap-3"
      >
        <div className="min-w-0 flex-1 basis-56">
          <label htmlFor="overall-name" className="label">
            Name
          </label>
          <input id="overall-name" value={typed} maxLength={120} onChange={(e) => setTyped(e.target.value)} className="field" />
        </div>
        {typed.trim() !== name && (
          <button type="submit" className="btn btn-quiet" disabled={pending}>
            Save name
          </button>
        )}
        <div className="basis-full">{problem}</div>
      </form>
      <ConfirmDialog
        triggerLabel="Delete overall"
        triggerClassName="btn btn-quiet text-danger"
        title={`Delete ${name}?`}
        tone="danger"
        confirmLabel="Delete overall"
        onConfirm={async () => toastSaved(await reach(() => deleteOverall(overallId)))}
      >
        Its quests stay as events, with their scores, and their entries lose their teams. The teams and the standings go.
      </ConfirmDialog>
    </div>
  );
}
