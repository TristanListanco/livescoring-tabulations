import type { Metadata } from "next";
import { LegalLinks } from "@/components/legal-links";
import { superAdminPhoto } from "@/lib/data";
import { accountInUse } from "@/lib/in-use-server";
import { listPasskeys, PASSKEYS_HINT } from "@/lib/passkeys";
import { listAdminSessions, requireAdmin } from "@/lib/session";
import { Section } from "../section";
import { ChangePassword } from "./change-password";
import { OwnPhoto } from "./own-photo";
import { Passkeys } from "./passkeys";
import { SignedInDevices } from "./signed-in-devices";
import { BackLink } from "../back-link";

export const metadata: Metadata = { title: "Profile" };


/**
 * Your own profile: your photo; for an organizer, who they are on the results PDF, and their password; for anyone,
 * their passkeys and the browsers signed in to their account.
 */
export default async function ProfilePage() {
  const session = await requireAdmin();
  const [sessions, inUse, passkeyRows, superPhoto] = await Promise.all([
    listAdminSessions(session),
    accountInUse(session.kind === "organizer" ? session.admin.id : null),
    listPasskeys(session),
    session.kind === "super" ? superAdminPhoto() : null,
  ]);
  // Signing other devices out (or changing the password, which does) while judges are on an activity could take the
  // desk away mid-show: said where it happens, with the activity's name.
  const warning = inUse && (
    <p role="note" className="note mb-4 max-w-2xl">
      {inUse.running ? `${inUse.name} is running.` : `Judges are waiting on ${inUse.name}.`} Signing your other devices out ends their sessions too, so
      if one of them is running its desk, it goes back to the login page.
    </p>
  );
  const super_ = session.kind !== "organizer";
  // The privacy policy and terms of service live here, with the account, rather than at the foot of every page.
  const legal = <LegalLinks className="mt-8 text-prussian/70" />;
  const passkeys = (
    <Section title="Passkeys">
      {passkeyRows ? (
        <Passkeys
          passkeys={passkeyRows.map((p) => ({ id: p.id, name: p.name, createdAt: p.created_at, lastUsedAt: p.last_used_at }))}
          signOutNote={super_ ? "Changing ADMIN_PASSWORD removes them." : "Changing your password removes them."}
        />
      ) : (
        <p className="hint">{PASSKEYS_HINT}</p>
      )}
    </Section>
  );
  const devices = sessions && (
    <Section title="Signed-in devices">
      {warning}
      <SignedInDevices sessions={sessions} />
    </Section>
  );

  if (super_) {
    return (
      <>
        <BackLink href="/admin">Activities</BackLink>
        <h1 className="title mt-1">Profile</h1>
        <div className="mt-6 max-w-4xl">
          <Section title="Super admin">
            <div className="flex items-center gap-4">
              <OwnPhoto name="Super admin" photoUrl={superPhoto} />
              <p className="hint max-w-sm">Your photo, by your name in the menu.</p>
            </div>
          </Section>
          {passkeys}
          {devices ?? <p className="hint">Signed-in devices need a database update: run supabase/migrations/022_admin_sessions.sql.</p>}
        </div>
        {legal}
      </>
    );
  }
  const { admin } = session;

  return (
    <>
      <BackLink href="/admin">Activities</BackLink>
      <h1 className="title mt-1">Profile</h1>
      <div className="mt-6 max-w-4xl">
        <Section title="Organizer">
          <div className="flex items-center gap-4">
            <OwnPhoto name={admin.name} photoUrl={admin.photoUrl} />
            <div className="min-w-0">
              <p className="text-lg font-semibold">{admin.name}</p>
              <p className="hint">{admin.email}</p>
            </div>
          </div>
        </Section>
        <Section title="Password">
          {inUse && (
            <p role="note" className="note mb-4 max-w-2xl">
              Changing your password signs out your other devices. {inUse.running ? `${inUse.name} is running` : `Judges are waiting on ${inUse.name}`}: if
              another device is running its desk, wait until it&apos;s over.
            </p>
          )}
          <ChangePassword />
        </Section>
        {passkeys}
        {devices}
      </div>
      {legal}
    </>
  );
}
