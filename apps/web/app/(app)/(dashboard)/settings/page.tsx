import type { Metadata } from "next";
import { Suspense } from "react";
import { SignOutButton } from "@/components/sign-out-dialog";
import { UserAvatar } from "@/components/ui/avatar";
import { requireUser } from "@/lib/auth/session";
import { connectDB } from "@/lib/db/connect";
import { User } from "@/models/User";
import { PageTransition } from "@/components/page-transition";
import { PageBanner } from "@/components/page-banner";

export const metadata: Metadata = { title: "Profile" };

export default function SettingsPage() {
  return (
    <PageTransition>
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-3 pt-3 pb-12 sm:px-6 lg:px-3">
        <PageBanner
          color="bg-tangerine"
          motif="swirl"
          badge="That's you!"
          title="Profile"
          subtitle="Your account."
        />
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
  const record = await User.findById(user.id).select({ createdAt: 1 }).lean<{ createdAt?: Date }>();
  const memberSince = record?.createdAt
    ? new Intl.DateTimeFormat("en", { dateStyle: "long" }).format(record.createdAt)
    : "—";

  return (
    <section className="mt-3 rounded-[32px] bg-paper p-6 sm:p-8">
      <div className="flex flex-wrap items-center gap-4">
        <UserAvatar name={user.name} email={user.email} image={user.image} size={56} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-2xl font-bold">
            {user.name ?? "Unnamed artist"}
          </p>
          <p className="truncate text-sm text-dim">{user.email}</p>
        </div>
        <SignOutButton />
      </div>
      <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
        <dt className="text-dim">Signed in with</dt>
        <dd>Google</dd>
        <dt className="text-dim">Member since</dt>
        <dd>{memberSince}</dd>
      </dl>
    </section>
  );
}
