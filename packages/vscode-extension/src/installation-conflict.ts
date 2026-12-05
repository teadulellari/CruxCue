/** The former extension ID is retained only to prevent duplicate installations. */
export function conflictingExtension(ids: readonly string[]): string | undefined {
  return ids.find((id) => id.toLowerCase() === "teadulellari.vibecheck-change-awareness");
}
