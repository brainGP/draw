import type { Metadata } from "next";
import { trusted } from "mongoose";
import { Suspense } from "react";
import { signOutEverywhereAction } from "@/app/actions/auth";
import { SignOutButton } from "@/components/sign-out-dialog";
import { UserAvatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/session";
import { connectDB } from "@/lib/db/connect";
import { Session } from "@/models/Session";
import { User } from "@/models/User";
import { PageTransition } from "@/components/page-transition";

export const metadata: Metadata = { title: "Profile" };

export default function SettingsPage() {
  return (
    <PageTransition>
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-3 pt-3 pb-12 sm:px-6 lg:px-3">
        <div className="rounded-[32px] bg-sunshine px-6 py-8 sm:px-10 sm:py-10">
          <h1 className="text-[clamp(2rem,4.5vw,3.5rem)] leading-[1] font-extrabold tracking-tight">
            Profile
          </h1>
          <p className="mt-3 text-[15px] font-medium">
            Your account and where you&apos;re signed in.
          </p>
        </div>
        <Suspense
          fallback={<div className="mt-3 h-48 animate-pulse rounded-[32px] bg-paper" aria-hidden />}
        >
          <Profile />
        </Suspense>
      </main>
    </PageTransition>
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
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <section className="rounded-[32px] bg-paper p-6 sm:p-8">
          <div className="flex items-center gap-4">
            <UserAvatar name={user.name} email={user.email} image={user.image} size={56} />
            <div className="min-w-0">
              <p className="truncate font-display text-2xl font-bold">
                {user.name ?? "Unnamed artist"}
              </p>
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

        <section className="rounded-[32px] bg-paper p-6 sm:p-8">
          <h2 className="text-2xl font-bold">Sessions</h2>
          <p className="mt-1 text-sm text-dim">
            Signing out everywhere ends your session on every device and browser.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <SignOutButton />
            <form action={signOutEverywhereAction}>
              <Button type="submit" variant="danger">
                Sign out everywhere
              </Button>
            </form>
          </div>
        </section>
      </div>
    </>
  );
}
