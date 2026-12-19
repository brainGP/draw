import type { Metadata } from "next";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { BackHome } from "@/components/back-home";
import { LegalFooter } from "@/components/legal/legal-page";
import { Card } from "@/components/ui/card";
import { buttonClasses } from "@/components/ui/button";
import { Heading, Text } from "@/components/ui/typography";

const description =
  "Create a drawing room, share its invitation link or room code, and draw with friends in your browser. Here's how to start or join.";
export const metadata: Metadata = {
  title: "Draw with friends — room invitations",
  description,
  alternates: { canonical: "/draw-together" },
  openGraph: {
    title: "Draw with friends · CanvasTogether",
    description,
    url: "/draw-together",
    images: [
      {
        url: "/opengraph-image",
        width: 1200,
        height: 630,
        alt: "CanvasTogether — draw online, together",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Draw with friends · CanvasTogether",
    description,
    images: ["/opengraph-image"],
  },
};

export default function DrawTogetherGuide() {
  return (
    <div className="flex min-h-dvh flex-col bg-daylight">
      <header className="mx-auto flex h-20 w-full max-w-5xl items-center justify-between gap-4 px-5">
        <Brand />
        <BackHome />
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 space-y-6 px-4 pb-12">
        <Card className="bg-sky p-7 sm:p-12">
          <p className="text-sm font-semibold">CanvasTogether · Room invitations</p>
          <Heading as="h1" size="display" className="mt-4 max-w-2xl">
            One link. Draw together.
          </Heading>
          <Text size="lg" tone="fg" className="mt-5 max-w-2xl">
            Start a drawing room and invite your friends. They can open your link or enter the room
            code. Everyone signs in before joining.
          </Text>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href="/canvas" className={buttonClasses({ size: "lg" })}>
              Start or join a room
            </Link>
            <Link href="/" className={buttonClasses({ variant: "paper", size: "lg" })}>
              Explore CanvasTogether
            </Link>
          </div>
        </Card>
        <section aria-labelledby="invitation-steps" className="space-y-4">
          <Heading as="h2" size="title" id="invitation-steps">
            How invitations work
          </Heading>
          <ol className="grid gap-4 sm:grid-cols-3">
            {[
              [
                "Create",
                "Sign in, open your canvases and choose a drawing room. Pick the mode and canvas size.",
              ],
              [
                "Invite",
                "Copy the room invitation link or share its 8-character code. Send it to the people you want to draw with.",
              ],
              [
                "Join",
                "Open the invitation and sign in, or enter its code from your canvases. Follow the room's joining requirements.",
              ],
            ].map(([title, text], index) => (
              <li key={title}>
                <Card className="h-full">
                  <span className="inline-flex size-10 items-center justify-center rounded-full bg-sunshine font-bold">
                    {index + 1}
                  </span>
                  <Heading as="h3" size="section" className="mt-4">
                    {title}
                  </Heading>
                  <Text className="mt-2">{text}</Text>
                </Card>
              </li>
            ))}
          </ol>
        </section>
        <Card>
          <Heading as="h2" size="title">
            Got an invitation?
          </Heading>
          <Text className="mt-3">
            The preview shows its room code, not the host&apos;s name or private artwork. Room
            availability is checked after you sign in. A passcode or host approval may still be
            required, and expired or unavailable rooms cannot be joined.
          </Text>
          <Text className="mt-3">
            Share invitation links with people you trust. Messaging services may retain a preview of
            the code, even after the room expires. A preview is not proof that a room is still open.
          </Text>
          <Link
            href="/canvas"
            className={buttonClasses({ variant: "secondary", className: "mt-5" })}
          >
            Enter a room code
          </Link>
        </Card>
      </main>
      <LegalFooter />
    </div>
  );
}
