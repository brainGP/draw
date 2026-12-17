/** Pure release check: no environment, network or database access. */
import { assertLegalEntity } from "../lib/site/legal.ts";
assertLegalEntity();
console.log("Legal identity: complete (owner/legal review still required).");
