import { expect, test } from "@playwright/test";

test.describe("Season 3 Discover", () => {
  test.skip(process.env.PLAYWRIGHT_E2E_MODE === "qa", "Local mock data only.");

  test.beforeEach(async ({page}) => {
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      return url.hostname === "127.0.0.1" && route.request().method() === "GET" &&
        !url.pathname.startsWith("/functions/") ? route.continue() : route.abort();
    });
    await page.goto("/discover");
    await expect(page.getByRole("heading", {name: "Sunday Tailgate vs. Chiefs"})).toBeVisible();
  });

  test("searches team and venue, drafts admission filters and resets", async ({page}) => {
    const search = page.getByRole("searchbox", {name: /team, stadium/});
    const cards = page.getByRole("article");
    await search.fill("Steelers Acrisure");
    await expect(cards).toHaveCount(2);
    await search.fill("");
    const open = page.getByRole("button", {name: "Filters", exact: true});
    await open.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", {name: "Free"}).click();
    await dialog.getByRole("button", {name: "Custom"}).click();
    await dialog.getByLabel("From").fill("2031-01-02");
    await dialog.getByLabel("To", {exact:true}).fill("2031-01-01");
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByRole("button", {name: /Show/})).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(cards).toHaveCount(3);
    await open.click();
    await dialog.getByRole("button", {name: "Free"}).click();
    await dialog.getByRole("button", {name: "Show 1 tailgate"}).click();
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText("Thursday Night Pre-Game Social");
    await page.getByRole("button", {name: "Clear filters"}).click();
    await expect(cards).toHaveCount(3);
  });

  test("keeps bookmarks per account and only surfaces matching public listings", async ({page}) => {
    const button = (name: string) => page.getByRole("button", {name, exact: true});
    await button("Save Prime Lot All-Access").click();
    await page.reload();
    await button("Saved").click();
    await expect(page.getByRole("article")).toHaveCount(1);
    await expect(button("Unsave Prime Lot All-Access")).toHaveAttribute("aria-pressed", "true");
    await page.evaluate(() => sessionStorage.setItem("tt.mock.guest", "1"));
    await page.reload();
    await button("Saved").click();
    await expect(page.getByText(/No saved tailgates/)).toBeVisible();
    await button("For you").click();
    await button("Choose favorites").click();
    await button("Panthers +").click();
    await button("Done").click();
    await expect(page.getByRole("article")).toHaveCount(1);
    await page.reload();
    await button("For you").click();
    await expect(page.getByRole("article")).toContainText("Thursday Night Pre-Game Social");
    await button("Edit favorites").click();
    await page.getByLabel("City or ZIP code").fill("Pittsburgh");
    await button("Done").click();
    await expect(page.getByRole("article")).toHaveCount(3);
    await page.getByRole("button", {name: /Hosted by/}).first().click();
    await expect(page.getByRole("dialog").getByRole("link", {name: "Sign in"})).toBeVisible();
  });

  test("supports area search and map fallback while preserving shared URLs", async ({page}) => {
    await page.goto("/discover?utm_campaign=shared");
    await page.getByPlaceholder("Search by ZIP, city, or address").fill("15212");
    await page.getByRole("button", {name: "Search location"}).click();
    await expect(page.getByText("Near Pittsburgh, PA")).toBeVisible();
    await expect(page).toHaveURL(/lat=/);
    await page.getByRole("button", {name: "Map", exact:true}).click();
    await expect(page.getByText(/Map unavailable/)).toBeVisible();
    await page.getByRole("button", {name:"Clear location"}).click();
    await expect(page).toHaveURL(/discover\?utm_campaign=shared$/);
    await expect(page.getByRole("article")).toHaveCount(3);
  });

  test("keeps the list and dialogs inside a narrow screen at 200% text", async ({page}) => {
    await page.setViewportSize({width: 375, height: 812});
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await expect(page.getByRole("heading", {name:"Discover"})).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await page.getByRole("button", {name:"Filters", exact:true}).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await dialog.getByRole("switch").click();
    await dialog.getByRole("button", {name: "Show 3 tailgates"}).click();
    await expect(dialog).not.toBeVisible();
  });
});
