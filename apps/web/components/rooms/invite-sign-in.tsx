import Link from "@/components/i18n/link";
import { pageBar } from "@/components/ui/page-width";
import { SignInButtons } from "@/components/sign-in-buttons";
import { enabledProviders } from "@/lib/auth/providers";
import { BackHome } from "@/components/back-home";
import { Brand } from "@/components/brand";
import { ModeArt } from "./mode-art";
import { headingClasses } from "@/components/ui/typography";
import { cardClasses } from "@/components/ui/card";
import { previewRoomCode } from "@/lib/site/invite";
import { formatRoomCode } from "@/lib/rooms/codes";
import { rich } from "@/lib/i18n/rich";
import { localizePath } from "@/lib/i18n/paths";
import { getLocale, getMessages } from "@/lib/i18n/server";

/**
 * /room/CODE for someone who isn't signed in (a friend opening the invite, or a link
 * preview bot). Only the URL code is shown; the room is looked up only after sign-in.
 */
export async function InviteSignIn({ code }: { code: string }) {
  const t = await getMessages();
  const inviteCode = previewRoomCode(code);
  return (
    <main className="flex min-h-dvh flex-col bg-daylight">
      <header className={`${pageBar} flex h-20 items-center justify-between gap-3`}>
        <Brand />
        <BackHome />
      </header>
      <div className="flex flex-1 items-center justify-center px-4 pb-16">
        <div
          className={cardClasses({
            padding: "none",
            className: "pop-in w-full max-w-md overflow-hidden",
          })}
        >
          <div className="grid grid-cols-3 gap-2 bg-sky/20 px-6 pt-8 pb-5">
            <ModeArt mode="shared" />
            <ModeArt mode="side-by-side" />
            <ModeArt mode="relay" />
          </div>
          <div className="p-8" data-testid="invite-sign-in">
            <p className="inline-flex rounded-full bg-sunshine px-3 py-1 text-[13px] font-semibold">
              {t.invite.badge}
            </p>
            <h1 className={headingClasses("page", "mt-3")}>{t.invite.heading}</h1>
            <p className="mt-2 text-[15px] text-dim">{t.invite.lead}</p>
            {inviteCode && (
              <div className="mt-5 rounded-panel bg-daylight p-4 text-center">
                <p className="text-xs font-semibold tracking-wider text-dim uppercase">
                  {t.invite.roomCode}
                </p>
                <p
                  className="mt-1 font-mono text-2xl font-bold tracking-widest text-midnight"
                  data-testid="invite-code"
                >
                  {formatRoomCode(inviteCode)}
                </p>
              </div>
            )}
            <Link
              href="/draw-together"
              className="mt-4 inline-block text-sm font-semibold underline underline-offset-4"
            >
              {t.invite.howItWorks}
            </Link>
            <SignInButtons
              providers={enabledProviders()}
              callbackUrl={localizePath(`/room/${encodeURIComponent(code)}`, await getLocale())}
            />
            <p className="mt-5 text-[13px] text-dim">
              {rich(t.invite.privacy, {
                privacy: (c) => (
                  <Link href="/privacy" className="font-semibold underline underline-offset-2">
                    {c}
                  </Link>
                ),
              })}
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}
