import { expect, test, type Page } from "@playwright/test";

const cover = "https://firebasestorage.googleapis.com/v0/b/lot-legends.firebasestorage.app/o/tailgateCovers%2Fsample%2Fparty.jpg?alt=media&token=00000000-0000-4000-8000-000000000000";
const fallback = "/images/lot-at-sunset.jpg";
const link = "/rsvp.html?eventId=sample&guestId=taylor#token=invite";
const invite = {
  eventName: "North Shore Tailgate",
  location: "Gold Lot 1, Pittsburgh, PA",
  dateTime: "2026-12-20T10:00:00-05:00",
  hostName: "Jordan",
  guest: { id: "taylor", name: "Taylor", status: "Pending" },
  visibilityType: "private",
  allowGuestPlusOnInvite: true,
  maxAdditionalGuestsPerInvite: 2
};

async function openInvite(page: Page, mode: "photo" | "missing" | "broken" | "rejected" | "invalid" | "submit") {
  const photos: (string | undefined)[] = [];
  const blocked: string[] = [];
  const responses: unknown[] = [];
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.href === cover) {
      photos.push(request.headers().referer);
      if (mode === "broken") return route.fulfill({ status: 404 });
      return route.fulfill({ path: "public/images/bt2-480.jpg" });
    }
    if (url.hostname === "127.0.0.1") {
      if (url.pathname === "/functions/lot-legends/getEventDetails") {
        if (mode === "rejected") return route.fulfill({ status: 404, json: { coverImageUrl: cover } });
        const coverImageUrl = mode === "missing" ? null : mode === "invalid" ? "https://invalid.example/image.jpg" : cover;
        return route.fulfill({ json: { ...invite, coverImageUrl } });
      }
      if (mode === "submit" && url.pathname === "/functions/lot-legends/submitInviteRsvpPublic") {
        responses.push(request.postDataJSON());
        return route.fulfill({ json: { ok: true } });
      }
      if (request.method() === "GET" && !url.pathname.startsWith("/functions/")) return route.continue();
    }
    blocked.push(url.pathname);
    return route.abort();
  });
  await page.goto(link);
  return { photos, blocked, responses };
}

test.describe("Guest invitation", () => {
  test.skip(process.env.PLAYWRIGHT_E2E_MODE === "qa", "Mock invitations only.");
  test.use({ viewport: { width: 390, height: 844 }, timezoneId: "America/New_York" });

  for (const mode of ["photo", "missing", "broken", "invalid"] as const) {
    test(`renders the correct cover for a ${mode} image without sending invite details`, async ({ page }) => {
      const { photos, blocked } = await openInvite(page, mode);
      await expect(page.locator("#rsvpForm")).toBeVisible();
      const image = page.locator("#eventCover");
      await expect(image).toBeVisible();
      const expected = mode === "photo" ? cover : new URL(fallback, page.url()).href;
      await expect.poll(() => image.evaluate((img: HTMLImageElement) =>
        img.complete && img.naturalWidth > 0 ? img.currentSrc : ""
      )).toBe(expected);
      expect(photos).toEqual(mode === "missing" || mode === "invalid" ? [] : [undefined]);
      expect(blocked).toEqual([]);
    });
  }

  test("guest counter respects the limit and preserves contacts across reply changes", async ({ page }) => {
    const { blocked, responses } = await openInvite(page, "submit");
    const count = page.locator("#inviteGuestCount");
    const fewer = page.getByRole("button", { name: "Decrease guest count" });
    const more = page.getByRole("button", { name: "Increase guest count" });
    const addContact = page.getByRole("button", { name: "Add guest contact" });
    await expect(count).toHaveValue("0");
    await expect(fewer).toBeDisabled();
    await expect(addContact).toBeHidden();
    await more.click();
    await addContact.click();
    const name = page.getByLabel("Guest 1 name (optional)");
    await expect(name).toBeFocused();
    await name.fill("Chris");
    await page.getByLabel("Guest 1 phone (required to link)").fill("4125550100");
    await expect(fewer).toBeDisabled();
    await more.click();
    await expect(count).toHaveValue("2");
    await expect(more).toBeDisabled();
    await page.locator("#noButton").click();
    await expect(count).toBeHidden();
    await page.locator("#yesButton").click();
    await expect(name).toHaveValue("Chris");
    await expect(count).toHaveValue("2");
    await page.getByRole("button", { name: "Save RSVP" }).click();
    await expect(page.getByText("You're all set")).toBeVisible();
    expect(responses).toMatchObject([{
      rsvpStatus: "yes", anonymousGuestCount: 1,
      additionalGuests: [{ name: "Chris", phone: "(412) 555-0100" }]
    }]);
    expect(blocked).toEqual([]);
  });

  test("a denied invite reveals neither the form nor the host photo", async ({ page }) => {
    const { photos, blocked } = await openInvite(page, "rejected");
    await expect(page.getByText("Invite unavailable")).toBeVisible();
    await expect(page.locator("#rsvpForm")).toBeHidden();
    expect(photos).toEqual([]);
    expect(blocked).toEqual([]);
  });

  test("phone guests can see both replies immediately and use them with enlarged text", async ({ page }) => {
    const { blocked } = await openInvite(page, "photo");
    const header = page.getByRole("banner");
    await expect(header.getByRole("link", { name: "TailgateTime", exact: true })).toBeVisible();
    await expect(header.getByRole("link", { name: /help/i })).toBeVisible();
    await expect(header.getByRole("navigation")).toHaveCount(0);
    const yes = page.locator("#yesButton");
    const no = page.locator("#noButton");
    await expect(yes).toBeInViewport({ ratio: 1 });
    await expect(no).toBeInViewport({ ratio: 1 });
    await expect(page.locator("#saveButton")).toBeInViewport({ ratio: 1 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await expect(page.locator("#plusSection")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await yes.focus();
    await page.keyboard.press("Tab");
    await expect(no).toBeFocused();
    await page.keyboard.press("Space");
    await expect(no).toHaveAttribute("aria-pressed", "true");
    await expect(yes).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#plusSection")).toBeHidden();
    await expect(page.locator("#saveButton")).toBeEnabled();
    expect(blocked).toEqual([]);
  });
});
