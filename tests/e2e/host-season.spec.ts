import { expect, test } from "@playwright/test";

test.describe("Season 3 host workspace", () => {
  test.skip(process.env.PLAYWRIGHT_E2E_MODE === "qa", "Isolated mock events only.");

  test("public discovery fields survive edits and stay off private events", async ({ page }) => {
    await page.goto("/tailgates/new");
    const nav = page.getByRole("navigation", { name: "Creation steps" });
    const chooseType = nav.getByRole("button", { name: "Type", exact: true });
    const next = page.getByRole("button", { name: /next: event details/i });
    const team = page.getByLabel("Team or matchup");
    const stadium = page.getByLabel("Stadium", { exact: true });
    await page.getByRole("radio", { name: "Open (Free)" }).check();
    await next.click();
    await team.fill("Steelers vs. Ravens");
    await stadium.fill("Acrisure Stadium");
    await chooseType.click();
    await page.getByRole("radio", { name: "Invite Only" }).check();
    await next.click();
    await expect(team).toHaveCount(0);
    await expect(stadium).toHaveCount(0);
    await chooseType.click();
    await page.getByRole("radio", { name: "Open (Free)" }).check();
    await next.click();
    await expect(team).toHaveValue("Steelers vs. Ravens");
    await expect(stadium).toHaveValue("Acrisure Stadium");
  });

  test("keyboard navigation keeps timeframe and card actions independent", async ({ page }) => {
    await page.goto("/dashboard");
    await page.getByRole("tab", { name: "Upcoming" }).press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Past" })).toBeFocused();
    await expect(page.getByText("Classic Rivalry Tailgate")).toBeVisible();
    await page.getByRole("tab", { name: "Past" }).press("Home");
    const card = page.getByRole("article").filter({ hasText: "Sunday Tailgate vs. Chiefs" });
    await card.getByRole("link", { name: "Share event" }).press("Enter");
    await expect(page).toHaveURL(/\/tailgates\/tg-001\/promote$/);
  });

  test("type guidance is dismissible and 200% text reflows", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/tailgates/new");
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    const info = page.getByRole("button", { name: "How it works" }).first();
    await info.click();
    await expect(page.getByRole("dialog", { name: "Invite Only" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(info).toBeFocused();
    await expect(page.getByRole("radio", { name: "Invite Only" })).toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole("button", { name: /next: event details/i }).click();
    await expect(page.getByLabel("Tailgate Event Name")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
