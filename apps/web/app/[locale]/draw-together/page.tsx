import type { Metadata } from "next";
import { pageBar, pageWidth } from "@/components/ui/page-width";
import { publicPageMetadata } from "@/lib/site/page-metadata";
import Link from "@/components/i18n/link";
import { isLocale } from "@/lib/i18n/config";
import { MESSAGES } from "@/lib/i18n/messages";
import { getMessages } from "@/lib/i18n/server";
import { Brand } from "@/components/brand";
import { BackHome } from "@/components/back-home";
import { LegalFooter } from "@/components/legal/legal-page";
import { Card } from "@/components/ui/card";
import { buttonClasses } from "@/components/ui/button";
import { Heading, Text } from "@/components/ui/typography";

export async function generateMetadata({
  params,
}: PageProps<"/[locale]/draw-together">): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const t = MESSAGES[locale].guide;
  return publicPageMetadata({
    title: t.title,
    description: t.description,
    path: "/draw-together",
    locale,
  });
}

export default async function DrawTogetherGuide() {
  const t = (await getMessages()).guide;
  return (
    <div className="flex min-h-dvh flex-col bg-daylight">
      <header className={`${pageBar} flex h-20 items-center justify-between gap-4`}>
        <Brand />
        <BackHome />
      </header>
      <main className={`${pageWidth} flex-1 space-y-6 pb-12`}>
        <Card className="bg-sky p-7 sm:p-12">
          <p className="text-sm font-semibold">{t.eyebrow}</p>
          <Heading as="h1" size="display" className="mt-4 max-w-2xl">
            {t.heading}
          </Heading>
          <Text size="lg" tone="fg" className="mt-5 max-w-2xl">
            {t.lead}
          </Text>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href="/canvas" className={buttonClasses({ size: "lg" })}>
              {t.start}
            </Link>
            <Link href="/" className={buttonClasses({ variant: "paper", size: "lg" })}>
              {t.explore}
            </Link>
          </div>
        </Card>
        <section aria-labelledby="invitation-steps" className="space-y-4">
          <Heading as="h2" size="title" id="invitation-steps">
            {t.stepsTitle}
          </Heading>
          <ol className="grid gap-4 sm:grid-cols-3">
            {t.steps.map(({ title, text }, index) => (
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
            {t.gotTitle}
          </Heading>
          <Text className="mt-3">{t.gotText}</Text>
          <Text className="mt-3">{t.shareText}</Text>
          <Link
            href="/canvas"
            className={buttonClasses({ variant: "secondary", className: "mt-5" })}
          >
            {t.enterCode}
          </Link>
        </Card>
      </main>
      <LegalFooter />
    </div>
  );
}
