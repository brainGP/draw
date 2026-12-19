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
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { INTL_LOCALES, LOCALE_NAMES } from "@/lib/i18n/config";
import { getLocale, getMessages } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getMessages()).settings.title };
}

export default async function SettingsPage() {
  const t = await getMessages();
  return (
    <PageTransition>
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-3 pt-3 pb-12 sm:px-6 lg:px-3">
        <PageBanner
          color="bg-tangerine"
          motif="swirl"
          badge={t.badges.profile}
          title={t.settings.title}
          subtitle={t.settings.subtitle}
        />
        <Suspense fallback={<ProfileSkeleton label={t.settings.loading} />}>
          <Profile />
        </Suspense>
      </main>
    </PageTransition>
  );
}

async function Profile() {
  const user = await requireUser("/settings");
  const [m, locale] = await Promise.all([getMessages(), getLocale()]);
  const t = m.settings;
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
    ? new Intl.DateTimeFormat(INTL_LOCALES[locale], { dateStyle: "long" }).format(record.createdAt)
    : "—";

  return (
    <>
      <section className={cardClasses({ className: "settle-in mt-3" })}>
        <div className="flex flex-wrap items-center gap-4">
          <UserAvatar name={user.name} email={user.email} image={user.image} size={56} />
          <div className="min-w-0 flex-1">
            <Heading as="p" className="truncate">
              {user.name ?? m.common.unnamedArtist}
            </Heading>
            <p className="truncate text-sm text-dim">{user.email}</p>
          </div>
          <SignOutButton />
        </div>
        <dl className="mt-5 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-6 gap-y-3 text-sm">
          <dt className="text-dim">{t.username}</dt>
          <dd className="min-w-0">
            <UsernameSetting username={user.username} />
          </dd>
          <dt className="text-dim">{t.signedInWith}</dt>
          <dd data-testid="profile-providers">
            {linked.length ? linked.map((p) => PROVIDER_LABEL[p]).join(", ") : "—"}
          </dd>
          <dt className="text-dim">{t.emails}</dt>
          <dd className="min-w-0">
            <EmailRemindersSetting on={record?.emailReminders !== false} />
          </dd>
          <dt className="text-dim">{t.memberSince}</dt>
          <dd>{memberSince}</dd>
          <dt className="text-dim">{t.language}</dt>
          <dd
            data-testid="profile-language"
            className="flex flex-wrap items-center gap-x-4 gap-y-1"
          >
            <span>{LOCALE_NAMES[locale]}</span>
            <LanguageSwitcher className="text-dim" />
          </dd>
        </dl>
        {connectable.length > 0 && (
          <div className="mt-6 border-t border-elev pt-5">
            <Heading as="h2" size="section">
              {t.connectTitle}
            </Heading>
            <p className="mt-1 text-sm text-dim">{t.connectText}</p>
            <SignInButtons
              providers={connectable}
              callbackUrl="/settings"
              verb="connect"
              className="mt-4 max-w-sm"
            />
          </div>
        )}
        <div className="mt-6 border-t border-elev pt-5">
          <Heading as="h2" size="section">
            {t.deleteTitle}
          </Heading>
          <p className="mt-1 mb-4 text-sm text-dim">{t.deleteText}</p>
          <DeleteAccount username={user.username} />
        </div>
      </section>
      <LegalFooter className="max-w-none px-1" home={false} />
    </>
  );
}

/** The profile card's shape while it loads. */
function ProfileSkeleton({ label }: { label: string }) {
  return (
    <div aria-busy="true" aria-label={label} className={cardClasses({ className: "mt-3" })}>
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
