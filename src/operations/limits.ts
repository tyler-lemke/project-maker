/**
 * Maintenance bounds for operation output and history. They are not
 * performance claims; changing one requires its boundary test and docs.
 */
export const LIMITS = {
  /** Longest logical output line kept; longer lines are dropped whole. */
  lineBytes: 16 * 1024,
  /** Lines retained for live display. */
  uiRingBytes: 256 * 1024,
  /** Persisted per-operation output log. */
  operationLogBytes: 8 * 1024 * 1024,
  /** Persisted semantic event records per operation. */
  eventRecords: 10_000,
  /** Structural records kept available for cancellation, resources and the final result. */
  reservedStructuralRecords: 100,
  /** One persisted event record. */
  eventRecordBytes: 256 * 1024,
  /** Intent/result JSON read before parsing. */
  recordJsonBytes: 8 * 1024 * 1024,
  /** One selected verification value. */
  verificationValueBytes: 8 * 1024,
} as const;
