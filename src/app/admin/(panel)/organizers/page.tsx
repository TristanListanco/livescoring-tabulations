import type { Metadata } from "next";
import Link from "next/link";
import { Avatar } from "@/components/avatar";
import { listAdmins } from "@/lib/data";
import { requireSuperAdmin } from "@/lib/session";
import { EmptyList } from "../empty-list";

export const metadata: Metadata = { title: "Organizers" };

export default async function OrganizersPage() {
  await requireSuperAdmin();
  const organizers = await listAdmins();

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="title">Organizers</h1>
        </div>
        {/* An empty list offers it under its title instead, as Activities does. */}
        {organizers.length > 0 && (
          <Link href="/admin/organizers/new" className="btn btn-primary">
            New organizer
          </Link>
        )}
      </div>

      {organizers.length === 0 ? (
        <EmptyList title="No organizer accounts yet" action="Create an organizer" href="/admin/organizers/new" />
      ) : (
        <ul className="card mt-8 divide-y divide-line overflow-hidden">
          {organizers.map((o) => (
            <li key={o.id} className="group relative flex items-center gap-4 px-5 py-4 hover:bg-mint/60">
              <Avatar name={o.name} src={o.photoUrl} size={48} />
              <div className="min-w-0 flex-1">
                <Link href={`/admin/organizers/${o.id}`} className="font-semibold text-regal after:absolute after:inset-0 group-hover:underline">
                  {o.name}
                </Link>
                <p className="hint truncate">{o.email}</p>
              </div>
              <p className="tabular hint shrink-0">
                {o.activityCount} {o.activityCount === 1 ? "activity" : "activities"}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
