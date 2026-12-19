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
