# Show-day runbook

What to do when something changes during an event, and which actions silently do nothing.

Written 2026-08-05, before Buddies Fest 2 (event 36, Aug 7–9). Re-verified 2026-09-30 for **Vol. 18 (event 37, `lwbc18`, single day, Oct 11)**, and rehearsed end to end on a local copy on 2026-11-28 for LWBC19 (#1539), which added the running-late, onboarding and after-the-show sections. If a procedure stops matching the code, fix this file in the same change.

---

## A band drops

**Cancel the set. Do not un-announce it, and do not delete it.**

Admin → the event's **Lineup** tab → find the set → **Cancel**. It is reversible; **Restore** puts it back.

**Replacing the act:** a cancelled set frees its slot, so the replacement can be booked at the exact same venue and time. Once it is, **Restore** on the pulled act is refused ("now holds this slot") rather than double-booking it — move one of the two sets first if the original act is back on.

What that does for fans:

- the set stays visible, struck through, with a "Cancelled" label — on the schedule, the artist page, the venue page and the event page
- it stops being offered as "up next", never shows "Live Now" or "starts in N minutes", and cannot be added to a route
- calendar subscribers get `STATUS:CANCELLED`, which Google and Apple render natively

Why not the alternatives:

| Action                     | What actually happens                                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Set `is_announced = 0`     | **No public change at all** on a published lineup. See "Silent no-ops" below                                                      |
| Delete the performance row | Hides it — but a fan who already saw the lineup gets no signal, and the stop vanishes from their shared route without explanation |

**A band with two sets needs each one cancelled separately.** At BF2, ALL and Kepi Ghoulie each play twice.

## A set time changes

Admin → Lineup tab → edit the set's start/end time.

Changing the start time moves the end time with it, keeping the set's length.

**If the new time is after midnight on a multi-day event, check the date field.** `performance_date` stores **the evening the set belongs to**, not the wall-clock calendar date. The date field appears only on multi-day events; on a single-day event, just enter the time (e.g. 00:30) as-is.

Worked example: a set that starts at **00:25 in the early hours of Sunday, August 9** — i.e. the tail of **Saturday, August 8's** night — is stored as `performance_date = 2026-08-08`. Where's Shane? is exactly this case at BF2.

Getting it wrong sorts the set to the top of the wrong day instead of the end of the right one.

The cutover is 6 AM: anything starting before 06:00 belongs to the previous evening. Fans see the real date and the night it belongs to, e.g. "Sun, Aug 9 · 12:25 AM (Saturday night)".

**Moving several sets at once** (e.g. swapping two acts): use the event's **Schedule** grid, which saves every changed row together and checks the _final_ arrangement for clashes. Saving the rows one at a time would refuse a swap, because each half clashes with the other's old time.

**A set with no end time** (a closing act billed "12:25 – END"): leave the end blank. The site treats it as one hour long for "playing now", "up next" and the calendar feed, so it shows as live once it starts. Enter a real end time only if the organizers give one.

## A band is added last minute

Admin → Lineup tab → add the artist, venue, and set time. If the artist has no profile yet, one is created.

For a multi-day event, set the correct **performance date** — it is not inferred from the time.

## A venue is running late

Admin → the event's **Lineup** tab → **Running late?** → pick the venue → **+10**, **+15** or **+30** minutes, or enter any amount (up to 180 minutes per shift, 600 minutes in total; a negative amount pulls sets earlier).

- Only sets that **have not started** move; a set already playing keeps its time. Cancelled sets and sets with no start time are never moved.
- Fans see a "running late" banner for that venue from the event's first day until it ends (never before the event, never on the recap).
- **Back on time** clears the banner but does **not** move times back.
- **There is no exact undo.** A shift by the negative amount moves every set at that venue that **has not started yet**, whether or not the original shift moved it. So it cannot pull back a set that has already started, and it also moves any set added since the original shift. To reverse a mistake: check the venue's sets on the Lineup tab first; use a negative shift only if every remaining set should move; otherwise fix the affected sets' times by hand. Click Back on time last: it resets the venue's running total to 0, and the total can never go below 0 (or above 600), so after it a negative shift is refused and any remaining correction has to be made by hand.
- A shift that would move a set across **06:00** is refused (it would change which night the set belongs to). Edit that set by hand on the Lineup tab instead.
- Two people tapping +15 at once do not stack: the second request is refused (the delay changed meanwhile) and nothing is written. Reload and check before tapping again.

## Doors / gates times change

Change them in Admin → **Events** → the event → **Edit** → **Doors** (one field per day); the event page then shows "Doors at …".

Doors are stored per day on the event as `doors_json`, e.g. `{"2026-08-07":"15:00","2026-08-08":"15:00","2026-08-09":"15:00"}`.

This drives the "Live Tonight" / "Happening Now" edge on an event's **first day only** — the earliest of doors time, first set, or local midnight wins. Day 2+ is never re-gated.

## Onboarding a helper (do this before show day, not on it)

1. Admin → **Users** → **Invite user**, role **editor**. You will be asked for a fresh 2FA code (step-up) first.
2. The invitee gets an invite email, signs up, then gets a **second** email with an activation link. If that one does not arrive, an admin can click **Activate** on the user's row.
3. On first sign-in, an editor (or admin) must set up 2FA before anything else works. Viewers may choose.
4. An editor can build and edit events and lineups, create venues, and archive events. An editor **cannot** edit or delete an existing venue (even one it created), delete events, or manage users.

## After the show

Admin → **Events** → **Archive**. Despite the confirmation text ("hidden from the default view and unpublished"), an archived event **stays public** as history: it moves to Past on the home page and its recap is at `/events/<slug>/recap`. Check the recap once after archiving. Archiving is one-way.

## Silent no-ops — things that look like they worked

**Un-announcing a set on a published lineup.** Every public read path that returns per-performance rows guards with `AND (e.reveal_mode = 0 OR p.is_announced = 1)`. When `reveal_mode = 0` — the normal state for a published event, and BF2's state — that condition is already true, so `is_announced` is never consulted **for visibility**. The set stays fully visible. Nothing errors.

What follows:

- **Visibility:** un-announcing hides nothing on a `reveal_mode = 0` event. Only the cancel toggle does that. Hiding act-by-act is what `reveal_mode = 1` is for.

**Editing a shared route.** `share_links` stores a snapshot of the band names taken when the link was created. Changing the lineup afterwards does not rewrite existing share links; the page resolves live data for times and venues, and drops sets that no longer exist.

**A fan's saved schedule.** Selections live in the fan's own browser (`localStorage`), not on the server. You cannot edit or clear someone's saved route, and cancelling a set deliberately does **not** remove it from theirs — they see it struck through and remove it themselves.

## If something looks wrong on the live site

1. **Check the API before the page.** `https://settimes.ca/api/events/{id}/details` and `https://settimes.ca/api/venues/{id}` show exactly what the frontend receives (Vol. 18 is event `37`). Most "the page is wrong" reports are the payload being wrong.
2. **Deploys are automatic on merge to `main`**, including database migrations. There is no manual apply step. A change that is merged but not visible is usually a deploy still running — check Actions.
3. **Set times, cancellations and venues cache for about a minute** (`Cache-Control: public, max-age=60` on show-critical endpoints; browse-only pages cache 5 minutes). A correct-looking database and a stale page is usually this: wait a minute rather than re-editing.
4. **Times are Toronto-local everywhere.** If something classifies as the wrong day, suspect the after-midnight rule (above) before suspecting a timezone bug.

## Telling fans about a change

Nothing emails anyone automatically when a set moves or is cancelled.

- **Calendar subscribers** see changes late: the feed is cached for **up to an hour** (`max-age=3600`), and each calendar app then refreshes on its own schedule (often every few hours). Times move and a cancelled set shows as cancelled, but not quickly.
- **No email goes to fans.** The site no longer sends band-follow, announcement or subscriber email, so there is nothing to resend after a change.
- **A venue running late** shows fans a banner for that venue while the event is on (see "A venue is running late"); post on Instagram for anything bigger.
