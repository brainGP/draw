import { z } from "zod";

/**
 * In the browser, zod checks once whether it may compile code (`new Function`). Our CSP
 * forbids eval, so the check fails: harmless, but Firefox logs it as a CSP error on every
 * page. Jitless skips the check (parsing is the same, just not compiled). Imported by the
 * modules that parse in the browser; the server keeps the faster compiled parsers.
 */
if (typeof window !== "undefined") z.config({ jitless: true });
