import { getCurrentUser } from "@/lib/auth/session";
import { suggestFreeUsername } from "@/lib/users/service";
import { WelcomeUsername } from "./welcome-username";

/**
 * Right after the first sign-in (and for accounts from before usernames existed), asks for a
 * username before anything else, so friends always see a chosen name in rooms.
 */
export async function UsernameGate() {
  const user = await getCurrentUser();
  if (!user || user.username) return null;
  return <WelcomeUsername suggestion={await suggestFreeUsername(user)} />;
}
