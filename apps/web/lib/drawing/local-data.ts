/**
 * Artwork saved on this device: one IndexedDB database per canvas (`dt-doc:<projectId>`) plus
 * the shared `dt-blobs` store. Client only. Nothing here talks to a server; the server copy
 * is kept in step by CanvasSync.
 */
const DOC_PREFIX = "dt-doc:";
const BLOB_DB = "dt-blobs";

/** Local canvas databases, or null when the browser can't list them. */
export async function listLocalDrawings(): Promise<string[] | null> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return null;
  try {
    const dbs = await indexedDB.databases();
    return dbs.map((d) => d.name ?? "").filter((n) => n.startsWith(DOC_PREFIX));
  } catch {
    return null;
  }
}

function deleteDb(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve(true);
    req.onerror = () => resolve(false);
    // Another tab still has it open: it is deleted once that tab lets go.
    req.onblocked = () => resolve(true);
  });
}

/** Deletes one canvas's local artwork (after it was deleted forever). */
export async function deleteLocalDrawing(projectId: string): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  const base = `${DOC_PREFIX}${projectId}`;
  const names = await listLocalDrawings();
  // This function is called only after an explicit permanent purge, never a checkpoint.
  const generations = (names ?? []).filter(
    (name) =>
      name.startsWith(`${base}:epoch:`) &&
      /^(0|[1-9][0-9]*)$/.test(name.slice(`${base}:epoch:`.length)),
  );
  const deleted = await Promise.all([base, ...generations].map(deleteDb));
  return names !== null && deleted.every(Boolean);
}

/**
 * Deletes every drawing saved in this browser. Returns how many canvases were removed, or
 * null when the browser can't list its databases (then only the shared blob store goes).
 */
export async function clearLocalDrawings(): Promise<number | null> {
  if (typeof indexedDB === "undefined") return 0;
  const names = await listLocalDrawings();
  for (const n of names ?? []) await deleteDb(n);
  await deleteDb(BLOB_DB);
  return names ? names.length : null;
}

/** How many canvases have changes on this device that haven't reached the server yet. */
export function unsentCanvasCount(): number {
  if (typeof localStorage === "undefined") return 0;
  try {
    let n = 0;
    for (let i = 0; i < localStorage.length; i++) {
      if (localStorage.key(i)?.startsWith("dt-unsent:")) n++;
    }
    return n;
  } catch {
    return 0;
  }
}
