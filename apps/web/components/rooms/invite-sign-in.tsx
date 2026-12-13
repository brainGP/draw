import { GoogleMark } from "@/components/google-mark";
import { GoogleSignInForm } from "@/components/google-sign-in-button";
import { Brand } from "@/components/brand";
import { ModeArt } from "./mode-art";
import { headingClasses } from "@/components/ui/typography";
import { cardClasses } from "@/components/ui/card";

/**
 * /room/CODE for someone who isn't signed in (a friend opening the invite, or a link
 * preview bot). Shows nothing about the room itself: codes stay secret, and the room is
 * looked up only after sign-in.
 */
export function InviteSignIn({ code }: { code: string }) {
  return (
    <main className="flex min-h-dvh flex-col bg-daylight">
      <header className="mx-auto flex h-20 w-full max-w-[1440px] items-center px-5 sm:px-10">
        <Brand />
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
              You&apos;re invited
            </p>
            <h1 className={headingClasses("page", "mt-3")}>Come draw together!</h1>
            <p className="mt-2 text-[15px] text-dim">
              A friend invited you to a drawing room. Sign in with Google and you&apos;ll go
              straight in.
            </p>
            <GoogleSignInForm
              callbackUrl={`/room/${encodeURIComponent(code)}`}
              icon={<GoogleMark />}
            />
            <p className="mt-5 text-[13px] text-dim">
              We use your Google name, email and picture only to show who&apos;s drawing.
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}
