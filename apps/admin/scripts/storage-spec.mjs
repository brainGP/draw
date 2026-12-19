/**
 * The admin-only collections and the indexes their models declare, written out so the
 * provisioning script runs without the TypeScript models. `test/storage-spec.test.ts`
 * fails if this drifts from the models. The intrinsic unique `_id` needs no entry.
 */
/** @type {Record<string, Array<{ key: Record<string, 1 | -1>, options?: Record<string, unknown> }>>} */
export const ADMIN_STORAGE_SPEC = {
  adminaudit: [{ key: { createdAt: -1, _id: -1 } }],
  adminpaymentoperations: [{ key: { operationId: 1 }, options: { unique: true } }],
};
