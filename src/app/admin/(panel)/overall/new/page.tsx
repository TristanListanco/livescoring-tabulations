import type { Metadata } from "next";
import { requireAdmin } from "@/lib/session";
import { BackLink } from "../../back-link";
import { NewOverallForm } from "./new-overall-form";

export const metadata: Metadata = { title: "New overall" };

export default async function NewOverallPage() {
  await requireAdmin();
  return (
    <>
      <BackLink href="/admin">Activities</BackLink>
      <h1 className="title mt-1">New overall</h1>
      <p className="hint mt-2 max-w-prose">
        An overall ranks teams across several events, its quests: each quest has its own participants and judges, and counts for its weight. You add the
        quests and teams next.
      </p>
      <NewOverallForm />
    </>
  );
}
