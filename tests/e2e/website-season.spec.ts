import { expect, test } from "@playwright/test";
import { publicVisibility } from "../../src/utils/publicVisibility";
import { getEventStatus } from "../../src/utils/tailgate";

test("public cards require an explicit open event and consistent flags", () => {
  for (const visibilityType of ["open_free", "open_paid"]) {
    expect(publicVisibility({ visibilityType })).toBe(visibilityType);
    for (const flag of [
      { isPrivate: true }, { accessType: "Invite Only" }, { accessType: "private" },
      { eventStatus: "cancelled", status: "upcoming" }, { status: "CANCELED" },
      { canceledAt: "2030-03-01" }, { isCancelled: true }, { status: "draft" },
      { eventStatus: "hidden" }, { status: "archived" }, { status: "deleted" }
    ]) {
      expect(publicVisibility({ visibilityType, ...flag })).toBeNull();
    }
  }
  for (const data of [{}, { ticketPriceCents: 5000 }, { visibilityType: "private" }]) {
    expect(publicVisibility(data)).toBeNull();
  }
});

test("the dashboard keeps an in-progress event available through its end time", () => {
  const event = {
    id: "early", hostUserId: "host", name: "Early kickoff", visibilityType: "open_paid" as const,
    startDateTime: new Date(1000), endDateTime: new Date(2000)
  };
  expect(getEventStatus(event, new Date(999))).toBe("upcoming");
  expect(getEventStatus(event, new Date(1000))).toBe("live");
  expect(getEventStatus(event, new Date(1999))).toBe("live");
  expect(getEventStatus({ ...event, status: "live" }, new Date(2000))).toBe("past");
  expect(getEventStatus({ ...event, status: "canceled" }, new Date(1100))).toBe("cancelled");
});

test.describe("Season 3 navigation", () => {
  test.skip(process.env.PLAYWRIGHT_E2E_MODE === "qa", "Local fixture accounts only.");

  test("a visitor can host or explore and change appearance across pages", async ({ page }) => {
    await page.addInitScript(() => sessionStorage.setItem("tt.mock.guest", "1"));
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await page.goto("/");
    const theme = page.locator("html");
    const picker = page.getByLabel("Appearance", { exact: true });
    await expect(theme).toHaveAttribute("data-theme", "light");
    await expect(page.getByRole("link", { name: "Plan your tailgate" })).toHaveAttribute("href", "/login?mode=signup");
    await expect(page.getByRole("link", { name: "Explore tailgates" })).toHaveAttribute("href", "/discover");
    await expect(page.locator(".game-stores img")).toHaveCount(2);
    await picker.selectOption("dark");
    await expect(theme).toHaveAttribute("data-theme", "dark");
    await page.goto("/terms.html");
    await expect(theme).toHaveAttribute("data-theme", "dark");
    await page.goto("/login?mode=signup");
    await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
    await expect(picker).toHaveValue("dark");
    await picker.selectOption("system");
    await expect(theme).toHaveAttribute("data-theme", "light");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(theme).toHaveAttribute("data-theme", "dark");
  });

  test("a guest can sign in from the feed without an error or an empty post list", async ({ page }) => {
    await page.addInitScript(() => sessionStorage.setItem("tt.mock.guest", "1"));
    const feed = "/tailgates/tg-002/feed";
    await page.goto(feed);
    const prompt = page.locator(".event-feed-signin-note");
    await expect(prompt).toContainText("Sign in to read and post");
    await expect(page.locator(".error-banner, .event-feed-post-list article")).toHaveCount(0);
    await prompt.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/login\?/);
    expect(new URL(page.url()).searchParams.get("redirect")).toBe(feed);
  });

  test("workspace tools route hosts to guest lists or ticket check-in", async ({ page }) => {
    await page.goto("/dashboard");
    await page.getByRole("navigation", { name: "Hosting tools" }).getByRole("link", { name: "Check in guests" }).click();
    await expect(page.getByRole("link", { name: /Thursday Night Pre-Game Social/ })).toHaveAttribute("href", "/tailgates/tg-002");
    await expect(page.getByRole("link", { name: /Sunday Tailgate vs. Chiefs/ })).toHaveAttribute("href", "/tailgates/tg-001/checkin");
    await expect(page.getByText("Prime Lot All-Access")).toHaveCount(0);
    await page.getByText(/Past tailgates \(/).click();
    await expect(page.getByRole("link", { name: /Classic Rivalry Tailgate/ })).toHaveAttribute("href", "/tailgates/tg-003?panel=guests");
  });

  test("the account menu restores keyboard focus", async ({ page }) => {
    await page.goto("/dashboard");
    const account = page.getByRole("button", { name: "Account", exact: true });
    await account.press("Enter");
    await expect(page.getByRole("menuitem", { name: "View profile" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Logout" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(account).toBeFocused();
    await account.click();
    await page.getByRole("menuitem", { name: "Logout" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.getByRole("button", { name: "Preview as host" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });
});
