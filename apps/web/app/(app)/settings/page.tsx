import type { Metadata } from "next";
import { trusted } from "mongoose";
import { Suspense } from "react";
import { signOutAction, signOutEverywhereAction } from "@/app/actions/auth";
import { UserAvatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/session";
import { connectDB } from "@/lib/db/connect";
import { Session } from "@/models/Session";
import { User } from "@/models/User";

export const metadata: Metadata = { title: "Profile" };

export default function SettingsPage() {
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold">Profile</h1>
      <Suspense
        fallback={<div className="mt-6 h-48 animate-pulse rounded-panel bg-panel" aria-hidden />}
      >
        <Profile />
      </Suspense>
    </main>
  );
}

async function Profile() {
  const user = await requireUser("/settings");
  await connectDB();
  const [record, activeSessions] = await Promise.all([
    User.findById(user.id).select({ createdAt: 1 }).lean<{ createdAt?: Date }>(),
    // sanitizeFilter is on globally; trusted() marks this server-built operator as intended.
    Session.countDocuments({ userId: user.id, expires: trusted({ $gt: new Date() }) }),
  ]);
  const memberSince = record?.createdAt
    ? new Intl.DateTimeFormat("en", { dateStyle: "long" }).format(record.createdAt)
    : "—";

  return (
    <>
      <section className="mt-6 rounded-panel border border-line bg-panel p-5">
        <div className="flex items-center gap-4">
          <UserAvatar name={user.name} email={user.email} image={user.image} size={56} />
          <div className="min-w-0">
            <p className="truncate text-lg font-medium">{user.name ?? "Unnamed artist"}</p>
            <p className="truncate text-sm text-dim">{user.email}</p>
          </div>
        </div>
        <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-dim">Signed in with</dt>
          <dd>Google</dd>
          <dt className="text-dim">Member since</dt>
          <dd>{memberSince}</dd>
          <dt className="text-dim">Active sessions</dt>
          <dd>{activeSessions}</dd>
        </dl>
        <p className="mt-4 text-xs text-dim">
          Your name and picture come from your Google account and update each time you sign in.
        </p>
      </section>

      <section className="mt-6 rounded-panel border border-line bg-panel p-5">
        <h2 className="font-medium">Sessions</h2>
        <p className="mt-1 text-sm text-dim">
          Signing out everywhere ends your session on every device and browser.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <form action={signOutAction}>
            <Button type="submit" variant="secondary">
              Sign out
            </Button>
          </form>
          <form action={signOutEverywhereAction}>
            <Button type="submit" variant="danger">
              Sign out everywhere
            </Button>
          </form>
        </div>
      </section>
    </>
  );
}
