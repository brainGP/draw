import { expect, it } from "vitest";
import { AdminAudit } from "../models/AdminAudit";
import { AdminPaymentOperation } from "../models/AdminPaymentOperation";
import { ADMIN_STORAGE_SPEC } from "../scripts/storage-spec.mjs";

it("provisioning spec matches the admin models' collections and declared indexes", () => {
  const fromModels = Object.fromEntries(
    [AdminAudit, AdminPaymentOperation].map((model) => [
      model.collection.collectionName,
      model.schema.indexes().map(([key, options]) => ({
        key,
        ...(options?.unique ? { options: { unique: true } } : {}),
      })),
    ]),
  );
  expect(ADMIN_STORAGE_SPEC).toEqual(fromModels);
});
