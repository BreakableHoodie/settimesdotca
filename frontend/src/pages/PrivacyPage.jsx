import { Helmet } from 'react-helmet-async'
import { ArrowLeft } from 'lucide-react'
import { Link } from 'react-router-dom'
import DownloadPdfButton from '../components/DownloadPdfButton'

export default function PrivacyPage() {
  return (
    <div className="min-h-screen">
      {/* description/canonical are SSR-owned for this route --
          functions/utils/staticPageMeta.js's STATIC_PAGES["/privacy"] entry
          injects them server-side; declaring them here too would duplicate
          them on mount instead of replacing them. */}
      <Helmet>
        <title>Privacy Policy | SetTimes</title>
      </Helmet>

      <main id="main-content" tabIndex={-1} className="container mx-auto px-4 max-w-2xl py-12 legal-document">
        <div className="no-print mb-8 flex items-center justify-between gap-3">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-accent-400 hover:text-accent-500 text-sm transition-colors"
          >
            <ArrowLeft size={14} aria-hidden="true" /> Back to SetTimes
          </Link>
          <DownloadPdfButton />
        </div>

        <h1 className="text-text-primary text-3xl font-bold mb-2">Privacy Policy</h1>
        <p className="text-text-tertiary text-sm mb-10">Last updated: November 2026</p>

        <div className="space-y-8 text-text-secondary leading-relaxed">
          <section>
            <h2 className="text-text-primary text-lg font-semibold mb-3">What SetTimes is</h2>
            <p>
              SetTimes (settimes.ca) is a free, community-run schedule tool for Waterloo region music festivals. It
              helps festival-goers plan their evening. This site is operated by a single developer in the Waterloo
              region.
            </p>
          </section>

          <section>
            <h2 className="text-text-primary text-lg font-semibold mb-3">What we collect</h2>

            <h3 className="text-text-secondary font-medium mb-2 mt-4">If you just browse</h3>
            <p>
              We count anonymous page views and artist profile visits (including social link clicks, ticket link clicks,
              event views, and schedule builds) to understand which features are useful. When you add sets to your
              schedule, including by importing a shared one, the site sends which sets you picked plus a random browser
              id. The server stores your picks under a one-way code that is different for each event, so they cannot be
              linked across events. Thirty days after the event, that code is replaced by an anonymous sequence number.
              Database backups may hold the earlier code for up to 30 days more. The counts show how many people plan
              schedules and which sets are popular. An artist&apos;s page shows how many people planned each of their
              sets once the count reaches three. It is a count only: it says how many, never who. None of this
              identifies you. We use Cloudflare Analytics Engine — a privacy-safe, aggregate, first-party metrics sink
              on our infrastructure provider (Cloudflare) — rather than third-party tracking scripts or tracking pixels.
              We also count how each visit started by the kind of site that sent you — Instagram, Facebook, Google,
              other search, direct, or another site — never its address. Show-night counts record only total event-page
              views by Toronto hour; neither of those two kinds of count contains visitor information. Limited request
              metadata may be processed briefly by Cloudflare for security and abuse prevention, but public browsing is
              not tied to a persistent account or profiling identifier in our application data.
            </p>

            <h3 className="text-text-secondary font-medium mb-2 mt-4">If you open a shared schedule link</h3>
            <p>
              When you open a schedule that someone shared, we store a one-way code, keyed with a server secret, made
              from your IP address and browser, different for each link, only to count how many different people opened
              it. A link stops working 30 days after it is created, and our daily cleanup deletes it, with its codes,
              within a day after that. After that cleanup, only totals (how many links were shared, opened and imported
              for an event) are kept, with no visitor information. Codes recorded before 28 October 2026 were not keyed;
              they are deleted with their links, all of which expire by the end of November 2026.
            </p>

            <h3 className="text-text-secondary font-medium mb-2 mt-4">Email updates have ended</h3>
            <p>
              Until October 2026 you could follow a band or subscribe to updates by email. We no longer send those
              emails, and on 31 October 2026 we deleted every email address, consent record and IP address we stored for
              them. Database backups that may still contain them expire within 30 days. Old unsubscribe links now just
              say so.
            </p>

            <h3 className="text-text-secondary font-medium mb-2 mt-4">If you are an organiser with admin access</h3>
            <p>
              We store your email address, hashed password (PBKDF2-SHA256, 100,000 iterations), and session tokens.
              Login attempts and admin actions may include security metadata such as IP address and user agent for
              account protection, abuse investigation, and session management. These records are retained for limited
              periods and deleted automatically according to our retention rules (see below). Organiser accounts and the
              event catalogue are also copied to a private monthly backup, and each copy is deleted after about 13
              months, so a deleted organiser account can remain in a backup for that long. A copy made before an invited
              email address is cleared (see below) keeps that address for the life of the copy. Login attempts, security
              logs, sessions and visitor codes are left out of these copies.
            </p>
          </section>

          <section>
            <h2 className="text-text-primary text-lg font-semibold mb-3">Data retention</h2>
            <p className="mb-3">
              We apply the following automatic retention windows. Records are deleted on the schedule below; no manual
              request is needed.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="border-b border-border">
                    <th className="text-left text-text-primary font-medium py-2 pr-4">Data type</th>
                    <th className="text-left text-text-primary font-medium py-2">Retention</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  <tr>
                    <td className="py-2 pr-4">
                      Sessions, MFA challenges, OTP codes, password-reset tokens, trusted devices
                    </td>
                    <td className="py-2">Deleted at expiry</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Rate-limit counters (by IP address)</td>
                    <td className="py-2">Up to about 25 hours</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">
                      Per-address email limit (a one-way code of an address we sent an account activation email to)
                    </td>
                    <td className="py-2">Up to about 2 days</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Login attempt log (IPs, emails)</td>
                    <td className="py-2">30 days</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Security audit log (IPs, events)</td>
                    <td className="py-2">90 days</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Shared schedule links, and a one-way visitor code per link</td>
                    <td className="py-2">Expire after 30 days; deleted by the daily cleanup within a day after</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Schedule-build visitor codes</td>
                    <td className="py-2">Anonymised 30 days after the event</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">
                      Hourly event-page view counts (show days only, no visitor information)
                    </td>
                    <td className="py-2">Kept with the event, deleted if the event is deleted</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">
                      Visit counts by kind of referring site (totals only, no personal data)
                    </td>
                    <td className="py-2">Kept indefinitely</td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">
                      Email address of someone invited to be an organiser (whether or not they ever sign up)
                    </td>
                    <td className="py-2">
                      Cleared 30 days after the invitation is used or expires. An invitation revoked before it was used
                      is cleared once it is 30 days old, so never more than 30 days after revoking and possibly sooner.
                      The invitation record itself (without the address) is kept as an account audit trail
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2 pr-4">Admin action log (actions, IP address)</td>
                    <td className="py-2">1 year</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <h2 className="text-text-primary text-lg font-semibold mb-3">Your browser storage</h2>
            <p className="mb-3">
              We use <code className="text-accent-400 text-sm">localStorage</code> on your device for:
            </p>
            <ul className="list-disc list-outside pl-5 space-y-1">
              <li>
                <code className="text-accent-400 text-sm">selectedBandsByEvent</code> — bands you have added to your
                personal schedule; selected sets are sent when schedule-build metrics are recorded
              </li>
              <li>
                <code className="text-accent-400 text-sm">settimes-theme</code> — your preferred colour theme
              </li>
              <li>
                <code className="text-accent-400 text-sm">timeFiltersByEvent</code> — the time-of-day filter you last
                chose on each event page
              </li>
              <li>
                <code className="text-accent-400 text-sm">scheduleHintDismissed</code> — whether you have dismissed the
                schedule tip
              </li>
              <li>
                <code className="text-accent-400 text-sm">currentEventId</code> — the event you last viewed, so the site
                can reopen it
              </li>
              <li>
                <code className="text-accent-400 text-sm">debugScheduleTime</code> — a pretend clock, set only if you
                open a page with a <code className="text-accent-400 text-sm">debugTime</code> address parameter
              </li>
              <li>
                <code className="text-accent-400 text-sm">userEmail</code>,{' '}
                <code className="text-accent-400 text-sm">userName</code>,{' '}
                <code className="text-accent-400 text-sm">userFirstName</code>,{' '}
                <code className="text-accent-400 text-sm">userLastName</code> and{' '}
                <code className="text-accent-400 text-sm">userRole</code> — your name, email address and role, kept only
                for signed-in organisers so the admin area can show who is signed in
              </li>
              <li>
                <code className="text-accent-400 text-sm">scheduleSessionId</code> — an anonymous session identifier
                sent with selected sets when schedule-build metrics are recorded
              </li>
              <li>Privacy banner acknowledgement</li>
            </ul>
            <p className="mt-3">
              Theme, filter and tip choices stay on your device. Your selected sets are sent when schedule-build metrics
              are recorded or when you create a share link. The random schedule session id is sent only with
              schedule-build metrics, never with a share link.
            </p>
            <p className="mt-3">
              We also use your browser&apos;s session storage, which is cleared when the tab closes, for technical
              flags: whether this visit was already counted (
              <code className="text-accent-400 text-sm">settimes_visit_sent</code>) and, in the organiser area, the
              active tab, filters, an unsaved event-wizard draft and the idle sign-out notice.
            </p>
          </section>

          <section>
            <h2 className="text-text-primary text-lg font-semibold mb-3">Cookies</h2>
            <p>
              Admin accounts use a secure, HTTP-only session cookie. Signed-in organisers in the admin area also get a{' '}
              <code className="text-accent-400 text-sm">csrf_token</code> cookie for cross-site request forgery
              protection; public pages set no cookie of our own. Cloudflare (our hosting provider) may also set security
              and anti-abuse cookies as part of its infrastructure. The privacy banner acknowledgement is stored in{' '}
              <code className="text-accent-400 text-sm">localStorage</code>, not a cookie.
            </p>
          </section>

          <section>
            <h2 className="text-text-primary text-lg font-semibold mb-3">Infrastructure and processors</h2>
            <p>
              SetTimes runs on <strong className="text-text-secondary">Cloudflare Pages</strong> (hosting and edge
              functions) and <strong className="text-text-secondary">Cloudflare D1</strong> (database). Data is
              processed on Cloudflare infrastructure, which may include data centres outside Canada. Account emails
              (password resets, invitations, security notices) are sent via a third-party transactional email provider.
            </p>
          </section>

          <section>
            <h2 className="text-text-primary text-lg font-semibold mb-3">Email</h2>
            <p>
              We do not send marketing or update emails. The only emails we send are to organiser accounts (password
              resets, invitations and security notices), and they identify the sender as{' '}
              <strong className="text-text-secondary">SetTimes</strong>. You can reach us at{' '}
              <a
                href="mailto:hello@settimes.ca"
                className="text-accent-400 underline underline-offset-2 hover:text-accent-500 transition-colors"
              >
                hello@settimes.ca
              </a>
              .
            </p>
          </section>

          <section>
            <h2 className="text-text-primary text-lg font-semibold mb-3">Your rights</h2>
            <p>
              For any request — access, correction, erasure, or questions — email{' '}
              <a
                href="mailto:hello@settimes.ca"
                className="text-accent-400 underline underline-offset-2 hover:text-accent-500 transition-colors"
              >
                hello@settimes.ca
              </a>
              . We will respond within 30 days.
            </p>
          </section>

          <section>
            <h2 className="text-text-primary text-lg font-semibold mb-3">Changes</h2>
            <p>
              If we make material changes to this policy, we will update the date at the top of this page. We will not
              retroactively weaken privacy protections for data already collected.
            </p>
          </section>

          <section>
            <h2 className="text-text-primary text-lg font-semibold mb-3">Terms of Service</h2>
            <p>
              Your use of the Service is also governed by our{' '}
              <Link
                to="/terms"
                className="text-accent-400 underline underline-offset-2 hover:text-accent-500 transition-colors"
              >
                Terms of Service
              </Link>
              .
            </p>
          </section>
        </div>
      </main>
    </div>
  )
}
