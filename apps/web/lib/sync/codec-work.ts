import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

// Measured scheduling width (see F6_AUDIT), not an aggregate memory/admission budget.
const WIDTH = 4;
type Work = { active: number; waiting: (() => void)[] };
const shared = globalThis as typeof globalThis & { __dtStoredCodecWork?: Work };
const work = (shared.__dtStoredCodecWork ??= { active: 0, waiting: [] });

/** One FIFO native-codec queue per process, shared by separately bundled routes.
 * Preserve the initiating async context when a previous caller releases a permit.
 * No data is dropped; errors release the slot and propagate to the original caller.
 */
export function storedCodecWork<T>(fn: () => Promise<T>): Promise<T> {
  const inCaller = AsyncLocalStorage.snapshot();
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      work.active++;
      void Promise.resolve()
        .then(() => inCaller(fn))
        .then(resolve, reject)
        .finally(() => {
          work.active--;
          work.waiting.shift()?.();
        });
    };
    if (work.active < WIDTH) start();
    else work.waiting.push(start);
  });
}
