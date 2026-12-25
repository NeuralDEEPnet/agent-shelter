/**
 * A checkout pays for the row it was created for, and nothing else. The row's own stored session id is the
 * only one accepted: a session id passed by a caller, or a webhook snapshot, must be that same session.
 * A row with no stored session has not been sent to Stripe yet, so nothing can have paid for it.
 */
export function sessionBelongsToRow(stored: string | null | undefined, given: string | null | undefined, snapshot?: { id?: string | null } | null): boolean {
  if (!stored) return !given && !snapshot;
  if (given && given !== stored) return false;
  if (snapshot && snapshot.id !== stored) return false;
  return true;
}
