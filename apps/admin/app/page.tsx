import { Suspense } from "react";
import Link from "next/link";
import { redirect, notFound } from "next/navigation";
import { ApiError } from "@/lib/api/errors";
import { Card } from "@/components/ui/card";
import { Heading, Text } from "@/components/ui/typography";
import { AdminDashboard } from "@admin/components/admin-dashboard";
import { getAdminView } from "@admin/lib/admin/service";
import type { AdminParams } from "@admin/lib/admin/query";
import { endAdminSession } from "./actions";

async function Content({ searchParams }: { searchParams: Promise<AdminParams> }) {
  let view;
  try {
    view = await getAdminView(await searchParams);
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) redirect("/login");
      if (err.status === 403) notFound();
      if (err.status === 400)
        return (
          <main className="mx-auto max-w-lg p-6">
            <Card>
              <Heading as="h1">Check your filters</Heading>
              <Text className="my-4">{err.message}</Text>
              <Link href="/">Return to overview</Link>
            </Card>
          </main>
        );
    }
    throw err;
  }
  return <AdminDashboard view={view} onSignOut={endAdminSession} />;
}

export default function Page(props: { searchParams: Promise<AdminParams> }) {
  return (
    <Suspense
      fallback={
        <main className="p-8" role="status">
          Loading private workspace…
        </main>
      }
    >
      <Content {...props} />
    </Suspense>
  );
}
