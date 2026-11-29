// Canonical venue-name matching (#1538).
//
// Every writer that asks "does this venue already exist?" goes through here.
// A bare `WHERE name = ?` is case-sensitive and whitespace-exact, so
// "the iron horse" or "Stage  86" created a second venue (with its own stamp
// ink) beside "The Iron Horse" and "Stage 86", shown publicly as two venues.
//
// The comparison is done in JS over `SELECT id, name FROM venues`, not in SQL:
// SQLite's lower() folds ASCII only (so "Électriques" would not match
// "électriques"), and collapsing internal whitespace has no simple SQL form.
// The venues table is tens of rows, so reading it whole is cheap and the
// result is correct for every name.

/** Display form of a name: trimmed, internal whitespace runs collapsed to one space. */
export function normalizeVenueName(name) {
  return String(name ?? "")
    .trim()
    .replace(/\s+/g, " ");
}

/** Matching key: the display form, lower-cased. */
export function venueNameKey(name) {
  return normalizeVenueName(name).toLowerCase();
}

/**
 * Find an existing venue whose name matches `name` after normalisation.
 * `excludeId` skips one row (a rename must not match itself).
 * Returns `{ id, name }` or null. Lowest id wins if the table already holds
 * near-duplicates.
 */
export async function findVenueByName(DB, name, { excludeId = null } = {}) {
  const key = venueNameKey(name);
  if (!key) return null;
  const { results } = await DB.prepare("SELECT id, name FROM venues ORDER BY id").all();
  return (results || []).find((v) => v.id !== excludeId && venueNameKey(v.name) === key) || null;
}
