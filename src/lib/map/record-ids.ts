/** Keeps stocking pins from different provinces from sharing an id. */
export const STOCKING_OBJECT_ID = {
  MB: 3_000_000,
  AB: 4_000_000,
  BC: 5_000_000,
  SK: 6_000_000,
  NB: 7_000_000,
  NS: 8_000_000,
} as const;

/** Keeps species-presence pins from different provinces from sharing an id. */
export const PRESENCE_OBJECT_ID = {
  QC: 1_000_000_000,
  MB: 2_000_000_000,
  AB: 3_000_000_000,
  BC: 4_000_000_000,
  SK: 5_000_000_000,
  NB: 6_000_000_000,
  NS: 7_000_000_000,
  PE: 8_000_000_000,
} as const;

export function presenceObjectId(base: number, objectId: number): number {
  return base + (objectId % 1_000_000_000);
}
