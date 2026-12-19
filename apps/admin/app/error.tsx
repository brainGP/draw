"use client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Heading, Text } from "@/components/ui/typography";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="mx-auto max-w-xl p-6">
      <Card>
        <Heading as="h1">This view is unavailable</Heading>
        <Text className="my-4">
          No administrative data was changed. Retry, or check server logs for the request failure.
        </Text>
        <Button onClick={reset}>Try again</Button>
      </Card>
    </main>
  );
}
