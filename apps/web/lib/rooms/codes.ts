import { CODE_ALPHABET, CODE_LENGTH } from "./constants";

/** A random room code from a CSPRNG, e.g. "K7MQ2XDP" (stored without the dash). */
export function generateRoomCode(random: (n: number) => number = cryptoInt): string {
  let s = "";
  for (let i = 0; i < CODE_LENGTH; i++) s += CODE_ALPHABET[random(CODE_ALPHABET.length)];
  return s;
}

function cryptoInt(n: number): number {
  // Rejection sampling keeps every symbol equally likely.
  const limit = 256 - (256 % n);
  const buf = new Uint8Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % n;
  }
}

/**
 * Normalises what someone typed or pasted ("k7mq-2xdp", " K7MQ 2XDP ", a full invite link)
 * to the stored form, or null when it can't be a code (codes never contain 0, 1, O, I or L).
 */
export function normalizeRoomCode(input: string): string | null {
  let s = input.trim();
  const fromLink = /\/room\/([A-Za-z0-9-]+)/.exec(s);
  if (fromLink) s = fromLink[1];
  s = s.toUpperCase().replace(/[\s-]/g, "");
  if (s.length !== CODE_LENGTH) return null;
  for (const ch of s) if (!CODE_ALPHABET.includes(ch)) return null;
  return s;
}

/** "K7MQ2XDP" → "K7MQ-2XDP" for display. */
export function formatRoomCode(code: string): string {
  return code.length === CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/**
 * What the "Have a code?" box shows while typing: upper case, letters and digits only, at
 * most 8 of them, with the dash added after the 4th ("k7mq2x" → "K7MQ-2X"). A pasted invite
 * link is reduced to its code.
 */
export function formatCodeInput(raw: string): string {
  const fromLink = /\/room\/([A-Za-z0-9-]+)/.exec(raw);
  const chars = (fromLink ? fromLink[1] : raw)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, CODE_LENGTH);
  return chars.length > 4 ? `${chars.slice(0, 4)}-${chars.slice(4)}` : chars;
}

/** True when the box holds a full 8-character code (Join turns on). */
export const codeInputComplete = (value: string) => value.replace(/-/g, "").length === CODE_LENGTH;
