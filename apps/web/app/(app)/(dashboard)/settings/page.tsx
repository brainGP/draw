import type { Metadata } from "next";
import { BANNER_BADGES } from "@/lib/site/badges";
import { Suspense } from "react";
import { cardClasses } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Heading } from "@/components/ui/typography";
import { SignOutButton } from "@/components/sign-out-dialog";
import { UserAvatar } from "@/components/ui/avatar";
import { requireUser } from "@/lib/auth/session";
import { connectDB } from "@/lib/db/connect";
import { User } from "@/models/User";
import { Account } from "@/models/Account";
import { UsernameSetting } from "@/components/settings/username-setting";
import { DeleteAccount } from "@/components/settings/delete-account";
import { EmailRemindersSetting } from "@/components/settings/email-reminders-setting";
import { LegalFooter } from "@/components/legal/legal-page";
import { SignInButtons } from "@/components/sign-in-buttons";
import { enabledProviders, isSignInProvider, PROVIDER_LABEL } from "@/lib/auth/providers";
import { Types } from "mongoose";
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
          badge={BANNER_BADGES.profile}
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
  const [record, accounts] = await Promise.all([
    User.findById(user.id)
      .select({ createdAt: 1, emailReminders: 1 })
      .lean<{ createdAt?: Date; emailReminders?: boolean }>(),
    Account.find({ userId: new Types.ObjectId(user.id) })
      .select({ provider: 1 })
      .lean<{ provider: string }[]>(),
  ]);
  const linked = [...new Set(accounts.map((a) => a.provider))].filter(isSignInProvider);
  const connectable = enabledProviders().filter((p) => !linked.includes(p));
  const memberSince = record?.createdAt
    ? new Intl.DateTimeFormat("en", { dateStyle: "long" }).format(record.createdAt)
    : "—";

  return (
    <>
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
        <dl className="mt-5 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-6 gap-y-3 text-sm">
          <dt className="text-dim">Username</dt>
          <dd className="min-w-0">
            <UsernameSetting username={user.username} />
          </dd>
          <dt className="text-dim">Signed in with</dt>
          <dd data-testid="profile-providers">
            {linked.length ? linked.map((p) => PROVIDER_LABEL[p]).join(", ") : "—"}
          </dd>
          <dt className="text-dim">Emails</dt>
          <dd className="min-w-0">
            <EmailRemindersSetting on={record?.emailReminders !== false} />
          </dd>
          <dt className="text-dim">Member since</dt>
          <dd>{memberSince}</dd>
        </dl>
        {connectable.length > 0 && (
          <div className="mt-6 border-t border-elev pt-5">
            <Heading as="h2" size="section">
              Connect another way to sign in
            </Heading>
            <p className="mt-1 text-sm text-dim">
              Then you can sign in to this same account with either one.
            </p>
            <SignInButtons
              providers={connectable}
              callbackUrl="/settings"
              verb="Connect"
              className="mt-4 max-w-sm"
            />
          </div>
        )}
        <div className="mt-6 border-t border-elev pt-5">
          <Heading as="h2" size="section">
            Delete account
          </Heading>
          <p className="mt-1 mb-4 text-sm text-dim">
            Deletes your canvases, username and sign-in links for good.
          </p>
          <DeleteAccount username={user.username} />
        </div>
      </section>
      <LegalFooter className="max-w-none px-1" home={false} />
    </>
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
