import type { Metadata } from "next";
import { Suspense } from "react";
import { cardClasses } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Heading } from "@/components/ui/typography";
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
        <Suspense fallback={<ProfileSkeleton />}>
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
    <section className={cardClasses({ className: "settle-in mt-3" })}>
      <div className="flex flex-wrap items-center gap-4">
        <UserAvatar name={user.name} email={user.email} image={user.image} size={56} />
        <div className="min-w-0 flex-1">
          <Heading as="p" className="truncate">
            {user.name ?? "Unnamed artist"}
          </Heading>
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

/** The profile card's shape while it loads. */
function ProfileSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading your profile"
      className={cardClasses({ className: "mt-3" })}
    >
      <div className="flex flex-wrap items-center gap-4">
        <Skeleton className="size-14 rounded-full" />
        <div className="min-w-0 flex-1">
          <Skeleton className="h-7 w-48 max-w-full rounded-xl" />
          <Skeleton className="mt-2 h-4 w-56 max-w-full rounded-full" />
        </div>
        <Skeleton className="h-11 w-28 rounded-full" />
      </div>
      <div className="mt-5 grid max-w-xs grid-cols-[auto_1fr] gap-x-6 gap-y-3">
        <Skeleton className="h-4 w-24 rounded-full" />
        <Skeleton className="h-4 w-16 rounded-full" />
        <Skeleton className="h-4 w-24 rounded-full" />
        <Skeleton className="h-4 w-28 rounded-full" />
      </div>
    </div>
  );
}
