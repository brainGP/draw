import { Providers } from "@/components/providers";

/** Authenticated area. Every page below calls requireUser() itself. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <Providers>{children}</Providers>;
}
