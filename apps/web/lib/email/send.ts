import "server-only";

/**
 * Sending email. Off until a provider is set up: the reminder job asks `emailTransport()` and
 * sends nothing while it is null. A provider (installed from the Vercel Marketplace) plugs in
 * with `setEmailTransport` at startup; tests use a fake. Messages and addresses are never
 * logged, nor any provider key.
 */
export type Email = {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** e.g. List-Unsubscribe, so mail apps show their own unsubscribe button. */
  headers?: Record<string, string>;
};

export type EmailTransport = { send(email: Email): Promise<void> };

let transport: EmailTransport | null = null;

export function setEmailTransport(t: EmailTransport | null) {
  transport = t;
}

/** The provider, or null while email is off. */
export function emailTransport(): EmailTransport | null {
  return transport;
}
