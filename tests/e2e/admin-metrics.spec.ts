import { expect, test, type Page } from "@playwright/test";

// Keep the admin fixture inside Playwright. The website has no preview admin switch.
async function mockAdmin(page: Page) {
  await page.route("**/src/hooks/useAuth.tsx", route => route.fulfill({
    contentType: "application/javascript",
    body: `
      import { mockUser } from "/src/data/mockUser.ts";
      export const AuthProvider = ({ children }) => children;
      export const useAuth = () => ({ user: mockUser, loading: false, adminLoading: false, isAdmin: true });
    `
  }));
  await page.route("**/src/hooks/useAdminMetricsDashboard.ts", route => route.fulfill({
    contentType: "application/javascript",
    body: `export const useAdminMetricsDashboard = () => ({
      summary: {
        schemaVersion: 1, totalUsers: 812, totalTailgates: 126, totalPrivateTailgates: 52,
        totalOpenFreeTailgates: 55, totalOpenPaidTailgates: 19, upcomingTailgates: 12,
        upcomingTailgatesWithoutEngagement: 0, totalTicketsSold: 475, grossRevenueCents: 1355100,
        platformFeeRevenueCents: 21550, refundedRevenueCents: 0, refundedTickets: 0,
        totalFeedPosts: 80, stripeConnectedHosts: 4, pendingPayoutTailgates: 0,
        failedPayoutTailgates: 0, estimatedTailgateSizeKnownCount: 0, updatedAt: new Date()
      },
      topHosts: [], dailyBuckets: [], recentActivity: [], largestUpcomingTailgates: []
    });`
  }));
}

async function checkContrast(page: Page) {
  const targets = page.locator([
    ".paid-analytics-summary-card strong",
    ".paid-analytics-chart-card p",
    ".paid-analytics-chart-card strong",
    ".paid-analytics-preset-group button.active"
  ].join(", "));
  await expect(targets.first()).toBeVisible();
  const failures = await targets.evaluateAll(elements => {
    const luminance = (rgb: string) => {
      const [r, g, b] = rgb.match(/\d+/g)!.map(value => {
        const c = Number(value) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return elements.filter(element => {
      const surface = element.closest("article, button")!;
      const foreground = luminance(getComputedStyle(element).color);
      const background = luminance(getComputedStyle(surface).backgroundColor);
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05) < 4.5;
    }).map(element => element.textContent);
  });
  expect(failures).toEqual([]);
}

test.describe("Admin Metrics", () => {
  test.skip(process.env.PLAYWRIGHT_E2E_MODE === "qa", "Isolated mock accounts only.");

  test("admins can open metrics and read totals and trends in both appearances", async ({ page }) => {
    await mockAdmin(page);
    await page.goto("/dashboard");
    await expect(page.getByRole("link", { name: "Admin Metrics" })).toBeVisible();
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByRole("menuitem", { name: "Admin Metrics" }).click();
    await expect(page).toHaveURL(/\/admin\/metrics$/);
    await expect(page.getByRole("heading", { name: "Platform Metrics" })).toBeVisible();
    await expect(page.locator(".paid-analytics-summary-card strong").first()).toHaveText("812");
    await expect(page.locator(".admin-metrics-trend-bars").first().locator("span")).toHaveCount(30);
    for (const theme of ["dark", "light"]) {
      await page.getByLabel("Appearance").selectOption(theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await checkContrast(page);
    }
    await page.addStyleTag({ content: "html { font-size: 200% }" });
    await page.getByRole("button", { name: "Last 7 Days" }).click();
    await expect(page.locator(".admin-metrics-trend-bars").first().locator("span")).toHaveCount(7);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test("ticket analytics shares the readable chart and summary colors", async ({ page }) => {
    await mockAdmin(page);
    await page.route("**/src/hooks/usePaidTailgateAnalyticsDashboard.ts", route => route.fulfill({
      contentType: "application/javascript",
      body: `export const usePaidTailgateAnalyticsDashboard = () => ({ data: {
        range: { start: "2026-10-01", end: "2026-10-07" }, analyticsStartedAt: "2026-10-01",
        summary: { views: 200, checkoutStarts: 24, completedOrders: 10, ticketsSold: 17,
          grossRevenueCents: 17000, platformFeeRevenueCents: 850,
          viewConversionRate: 0.05, checkoutConversionRate: 0.42 },
        trends: [{ date: "2026-10-02", views: 200, checkoutStarts: 24, purchases: 10, grossRevenueCents: 17000 }],
        events: [], hosts: [], sources: [], funnel: []
      } });`
    }));
    await page.goto("/admin/ticket-analytics");
    await expect(page.locator(".paid-analytics-summary-card strong").first()).toHaveText("200");
    for (const theme of ["light", "dark"]) {
      await page.getByLabel("Appearance").selectOption(theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await checkContrast(page);
    }
  });

  test("regular hosts have no metrics shortcuts or dashboard access", async ({ page }) => {
    await page.goto("/admin/metrics");
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await expect(page.getByText("Admin Metrics", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Platform Metrics" })).toHaveCount(0);
  });

  test("signed-out visitors must log in before returning to metrics", async ({ page }) => {
    await page.addInitScript(() => sessionStorage.setItem("tt.mock.guest", "1"));
    await page.goto("/admin/metrics");
    await expect(page).toHaveURL(/\/login\?redirect=%2Fadmin%2Fmetrics/);
    await expect(page.getByText("Total users", { exact: true })).toHaveCount(0);
  });
});

async function mockDetails(page: Page) {
  await mockAdmin(page);
  await page.route("**/src/lib/adminMetricDetails.ts", route => route.fulfill({
    contentType: "application/javascript",
    body: `
      const event = { id: "buffalo", eventId: "buffalo", name: "Buffalo Lot 4", hostName: "Jordan",
        date: "2027-01-10T16:00:00Z", visibility: "private" };
      export async function fetchMetricRows({ metric, host, days }, cursor) {
        if (metric === "host" && host !== "user-1") throw new Error("wrong host");
        if (metric === "users") return {rows: [{id: "user-1", userId: "user-1", name: "Jordan"}], cursor: null};
        if (metric === "created" && days !== 7) throw new Error("wrong range");
        if (metric === "tailgates" && !cursor) return {rows: [], cursor: "filtered"};
        if (metric === "tailgates" && cursor === "filtered") return {rows: [event], cursor: "next"};
        if (metric === "tailgates" && cursor === "next") return {rows: [
          {...event, id: "second", eventId: "second", name: "Sunday at the stadium", visibility: "open_paid"}
        ], cursor: null};
        return {rows: [event], cursor: null};
      }
      export async function fetchAdminEvent(id) {
        if (id === "deleted") throw {code: "functions/not-found"};
        if (id === "restricted") return {event: null, snapshot: {
          titleSnapshot: "Members only", hostDisplayNameSnapshot: "Jordan", visibilityType: "private",
          rsvpCount: 6, feedPostsCount: 0
        }};
        return { event: { id, eventName: event.name, hostName: event.hostName, visibilityType: "private",
          locationSummary: "Lot 4", description: "Look for the blue canopy.", rsvpsConfirmed: 13
        }, snapshot: null };
      }
    `
  }));
}

test.describe("Metric drill-down", () => {
  test.skip(process.env.PLAYWRIGHT_E2E_MODE === "qa", "Local fixtures only.");

  test("opens a searchable event list and an invite-only event without host controls", async ({ page }) => {
    await mockDetails(page);
    await page.goto("/admin/metrics");
    await page.locator(".paid-analytics-summary-card").filter({ hasText: "Total tailgates" }).locator("strong").click();
    await expect(page.getByRole("heading", { name: "All tailgates" })).toBeVisible();
    await page.getByRole("button", { name: "Load more" }).click();
    await expect(page.locator(".metric-row")).toHaveCount(2);
    await page.getByRole("link", { name: "Invite only", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/metrics\/private$/);
    await page.getByRole("searchbox").fill("missing");
    await expect(page.getByText("No matches", { exact: true })).toBeVisible();
    await page.getByRole("searchbox").fill("buffalo");
    const row = page.getByRole("link", { name: /Buffalo Lot 4/ });
    await row.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/tailgates\/buffalo\?view=admin$/);
    await expect(page.getByText("Admin view · Read only")).toBeVisible();
    await expect(page.getByText("Look for the blue canopy.")).toBeVisible();
    await expect(page.getByText("13", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /rsvp|invite guest|edit tailgate|buy tickets/i })).toHaveCount(0);
    await page.getByRole("button", { name: "Back to results" }).click();
    await expect(page.getByRole("searchbox")).toHaveValue("buffalo");
    await expect(row).toBeVisible();
    await page.getByRole("button", { name: "Platform Metrics" }).click();
    await expect(page).toHaveURL(/\/admin\/metrics$/);
  });

  test("keeps trend ranges and connects people with the events they host", async ({ page }) => {
    await mockDetails(page);
    await page.goto("/admin/metrics");
    await page.getByRole("button", { name: "Last 7 Days" }).click();
    await page.getByRole("link", { name: "Tailgates created", exact: true }).click();
    await expect(page.getByRole("link", { name: /Buffalo Lot 4/ })).toBeVisible();
    await expect(page).toHaveURL(/\/created\?days=7$/);
    await page.goBack();
    await expect(page.getByRole("button", { name: "Last 7 Days" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("link", { name: "Total users" }).click();
    await page.getByRole("link", { name: /Hosted tailgates/ }).click();
    await expect(page.getByRole("heading", { name: "Tailgates by Jordan" })).toBeVisible();
  });

  test("separates dashboard summaries from restricted and missing event details", async ({ page }) => {
    await mockDetails(page);
    await page.goto("/tailgates/restricted?view=admin");
    await expect(page.getByText(/Showing the dashboard summary/)).toBeVisible();
    await expect(page.getByText("Look for the blue canopy.")).toHaveCount(0);
    await page.goto("/tailgates/deleted?view=admin");
    await expect(page.getByRole("alert")).toContainText("Tailgate unavailable");
    await expect(page.getByText("Members only")).toHaveCount(0);
  });

  test("admin URLs do not grant access to hosts or signed-out visitors", async ({ page }) => {
    for (const path of ["/admin/metrics/private", "/tailgates/tg-001?view=admin"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/dashboard$/);
    }
    await page.addInitScript(() => sessionStorage.setItem("tt.mock.guest", "1"));
    await page.goto("/tailgates/tg-001?view=admin");
    await expect(page).toHaveURL(/\/login\?redirect=%2Ftailgates%2Ftg-001%3Fview%3Dadmin/);
  });
});
