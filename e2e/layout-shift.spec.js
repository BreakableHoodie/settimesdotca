// Layout shift while data loads. Each page here renders a short "Loading..."
// state, then its content once /api answers. If anything already on screen
// (the footer, a header line) moves when that content lands, the shift counts
// against CLS. Lighthouse CI caught it on /venue/1 only in 2 of 3 runs (0.30,
// against a 0.1 budget), because whether it happens depends on whether the data
// arrives before first paint. This spec removes the race: every /api response
// is held back, so the loading state is always painted first.
//
// Budget is Lighthouse's own: 0.1, the "good" CLS threshold. Measured on a phone
// viewport, as Lighthouse does, where a footer is most likely to be in view.

import { test, expect } from "@playwright/test";

const API_DELAY_MS = 1500;
const CLS_BUDGET = 0.1;
// Each page, with text from the seed data (database/seed-test-data.sql) that it
// can render only once its /api data has arrived. An error state, or a page
// that never got past loading, fails here rather than passing with no shift.
const PAGES = {
  "/": (page) => page.getByText("Future Fest E2E Long Weekend Edition").first(),
  "/venues": (page) => page.getByText("Cambridge Folk Club").first(),
  "/venue/1": (page) => page.getByRole("heading", { level: 1, name: "Waterloo Music Hall" }),
  "/artists": (page) => page.getByText("Future Sound").first(),
  "/history": (page) => page.getByText("Multi-Day Fest E2E").first(),
  "/band/2": (page) => page.getByRole("heading", { level: 1, name: "Future Sound" }),
  // Its "Shared a bill with" section sits high on a phone screen, so a section
  // fetched after the profile shifts the page (0.222 before the fix). Band 2's
  // sits near the fold, where the same bug measured 0.023.
  "/band/8": (page) => page.getByRole("heading", { level: 1, name: "Brass Cascade" }),
  "/event/future-fest-e2e": (page) =>
    page.getByRole("heading", { level: 2, name: "Future Fest E2E Long Weekend Edition" }),
};

// Cases the seed data cannot reach on its own: each rewrites one /api response
// before the page sees it. Between seasons (no event now or upcoming), the home
// timeline opens its Past section by itself. Opened after the first paint, that
// pushed the page down (0.303 in production, 2026-11-28), but only when the
// browser happened to paint between two renders, which a fast local machine
// rarely does. That race is pinned in EventTimeline.test.jsx; this case covers
// any shift in this state that happens every time.
const REWRITES = {
  "/ (between seasons)": {
    path: "/",
    api: /\/api\/events\/timeline/,
    rewrite: (body) => ({ ...body, now: [], upcoming: [] }),
    loaded: (page) => page.getByRole("heading", { name: "No upcoming events right now" }),
  },
};

const CASES = [
  ...Object.entries(PAGES).map(([path, loaded]) => ({ name: path, path, loaded })),
  ...Object.entries(REWRITES).map(([name, c]) => ({ name, ...c })),
];

test.use({ viewport: { width: 412, height: 823 }, serviceWorkers: "block" });

for (const { name, path, loaded, api, rewrite } of CASES) {
  test(`${name} does not shift once its data loads`, async ({ page }) => {
    await page.addInitScript(() => {
      window.__layoutShift = { total: 0, sources: [] };
      const accumulate = (entries) => {
        for (const entry of entries) {
          if (entry.hadRecentInput) continue;
          window.__layoutShift.total += entry.value;
          for (const s of entry.sources) {
            const node = s.node;
            window.__layoutShift.sources.push(
              node ? `${node.nodeName}.${String(node.className || "").slice(0, 60)}` : "?",
            );
          }
        }
      };
      const observer = new PerformanceObserver((list) => accumulate(list.getEntries()));
      observer.observe({ type: "layout-shift", buffered: true });
      // The browser may hold records back from the callback; take them directly.
      window.__flushLayoutShift = () => accumulate(observer.takeRecords());
    });
    let delayed = 0;
    await page.route("**/api/**", async (route) => {
      delayed += 1;
      await new Promise((resolve) => setTimeout(resolve, API_DELAY_MS));
      if (!api?.test(route.request().url())) return route.continue();
      const response = await route.fetch();
      await route.fulfill({ response, json: rewrite(await response.json()) });
    });
    // Outstanding /api requests, counted from the browser's own request events
    // (a response counts once its body has finished), and when the last one
    // started or ended.
    const isApi = (request) => /^\/api\//.test(new URL(request.url()).pathname);
    let inFlight = 0;
    let lastActivity = Date.now();
    page.on("request", (request) => {
      if (!isApi(request)) return;
      inFlight += 1;
      lastActivity = Date.now();
    });
    const settle = (request) => {
      if (!isApi(request)) return;
      inFlight -= 1;
      lastActivity = Date.now();
    };
    page.on("requestfinished", settle);
    page.on("requestfailed", settle);

    await page.goto(path, { waitUntil: "domcontentloaded" });
    await expect(loaded(page)).toBeVisible({ timeout: 15000 });
    // Keep measuring until no /api request is left: a section fetched AFTER the
    // page renders (the band page's stage-mates did, CLS 0.138 in production)
    // lands later, and stopping at the first content missed it. Each request
    // can only start once the one before it answered, so wait for a quiet
    // spell longer than one delay, with nothing outstanding.
    await expect
      .poll(() => inFlight === 0 && Date.now() - lastActivity > API_DELAY_MS + 250, {
        timeout: 20000,
        intervals: [100],
      })
      .toBe(true);
    // Two frames after the last data lands, so the layout it caused has run.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    // A page that requested no /api data exercised nothing here.
    expect(delayed, `${name} made no /api request, so the delay tested nothing`).toBeGreaterThan(0);
    const { total, sources } = await page.evaluate(() => {
      window.__flushLayoutShift();
      return window.__layoutShift;
    });
    expect(
      total,
      `${name} layout shift ${total.toFixed(4)} from: ${[...new Set(sources)].join(" ; ")}`,
    ).toBeLessThanOrEqual(CLS_BUDGET);
  });
}
