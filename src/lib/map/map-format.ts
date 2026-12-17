/** Shown when a feed has no waterbody or species name. */
export const UNKNOWN_NAME = "Unknown";

/** Shown when a stocking feed has no life stage. */
export const UNKNOWN_STAGE = "Unknown Stage";

export function titleCase(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\b([a-z])/g, (ch) => ch.toUpperCase());
}
