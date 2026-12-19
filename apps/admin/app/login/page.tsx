import { Suspense } from "react";
import { signIn } from "@admin/auth";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Heading, Text } from "@/components/ui/typography";
import { BrandMark } from "@/components/brand-mark";

async function Login({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  return (
    <main className="flex min-h-dvh items-center justify-center p-5">
      <Card className="w-full max-w-md space-y-6">
        <BrandMark size={48} />
        <div className="space-y-2">
          <p className="text-xs font-bold tracking-widest text-dim uppercase">
            CanvasTogether Admin
          </p>
          <Heading as="h1" size="page">
            Private workspace
          </Heading>
          <Text>
            Sign in with your approved Google account. Public-site sessions do not grant admin
            access.
          </Text>
        </div>
        {params.error && (
          <p role="alert" className="text-sm text-danger">
            Sign-in was not completed. Check your account and contact the administrator if needed.
          </p>
        )}
        <form
          action={async () => {
            "use server";
            await signIn("google", { redirectTo: "/" });
          }}
        >
          <Button type="submit" className="w-full">
            Continue with Google
          </Button>
        </form>
        <Text size="xs">Account registration and account linking are disabled here.</Text>
      </Card>
    </main>
  );
}
export default function LoginPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <Suspense fallback={<main className="p-8">Loading sign-in…</main>}>
      <Login {...props} />
    </Suspense>
  );
}
