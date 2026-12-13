/** The message of a thrown value, for showing a failure to the user. */
export function describeError(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
