import { ArrowLeft } from "lucide-react";
import Link from "@/components/i18n/link";
import { buttonClasses } from "@/components/ui/button";
import { getMessages } from "@/lib/i18n/server";

/**
 * "← Home": the way back to the landing page from pages that have no navigation of their
 * own (login, the legal pages, an invite card). The logo links home too, but isn't obvious.
 */
export async function BackHome({ className }: { className?: string }) {
  const t = await getMessages();
  return (
    <Link href="/" className={buttonClasses({ variant: "paper", className })}>
      <ArrowLeft size={16} aria-hidden />
      {t.common.home}
    </Link>
  );
}
