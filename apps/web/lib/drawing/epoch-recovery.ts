"use client";

export const epochLocalId = (projectId: string, epoch: number) =>
  `${projectId}${epoch ? `:epoch:${epoch}` : ""}`;

/** Read the original IndexedDB rows without instantiating y-indexeddb (opening a provider
 * can compact its store). Missing DB opens are aborted before schema creation commits.
 * This export is evidence/recovery data, never an update to merge into a different epoch.
 */
export async function exportLocalEpoch(projectId: string, epoch: number) {
  const name = `dt-doc:${epochLocalId(projectId, epoch)}`;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    let abandoned = false;
    const request = indexedDB.open(name);
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onsuccess = () => {
      if (abandoned) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () =>
      reject(new Error("No readable local recovery data for this generation."));
    request.onblocked = () => {
      abandoned = true;
      reject(new Error("Local recovery data is busy. Close other tabs and try again."));
    };
  });
  try {
    if (!db.objectStoreNames.contains("updates"))
      throw new Error("Unsupported local recovery format; original data is unchanged.");
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const tx = db.transaction("updates", "readonly");
      const request = tx.objectStore("updates").getAll();
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () =>
        reject(new Error("Couldn't read the original local recovery rows."));
    });
    return {
      format: "canvastogether-local-epoch-v1",
      projectId,
      epoch,
      rows: rows.map((value) => {
        const bytes =
          value instanceof Uint8Array
            ? value
            : value instanceof ArrayBuffer
              ? new Uint8Array(value)
              : null;
        if (!bytes) throw new Error("Unsupported local row. Original data is unchanged.");
        // Avoid spreading large binary arrays onto the JS stack.
        let result = "";
        for (let offset = 0; offset < bytes.length; offset += 8192)
          result += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
        return btoa(result);
      }),
    };
  } finally {
    db.close();
  }
}

export function downloadRecovery(value: unknown, name: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
