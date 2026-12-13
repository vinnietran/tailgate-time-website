import { expect, test } from "@playwright/test";

const isQaMode = process.env.PLAYWRIGHT_E2E_MODE === "qa";

test.describe("Public flows", () => {
  test.skip(isQaMode, "Mock-only smoke coverage.");

  test("home page routes users into discover", async ({ page }) => {
    await page.goto("/#/");

    await expect(
      page.getByRole("heading", {
        name: /game day starts here/i
      })
    ).toBeVisible();

    await page.getByRole("link", { name: /explore tailgates/i }).click();

    await expect(page).toHaveURL(/\/discover$/);
    await expect(page.getByRole("heading", { name: "Discover" })).toBeVisible();
    await expect(page.getByText("Sunday Tailgate vs. Chiefs")).toBeVisible();
    await expect(page.getByText("Thursday Night Pre-Game Social")).toBeVisible();
  });

  test.describe("Discover for signed-out visitors", () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => sessionStorage.setItem("tt.mock.guest", "1"));
    });

    test("discover page shows list, map and browsing controls", async ({ page }) => {
      await page.goto("/#/discover");

      await expect(page.getByRole("heading", { name: "Discover" })).toBeVisible();
      const view = page.getByRole("group", { name: "View" });
      await expect(view.getByRole("button", { name: "List", pressed: true })).toBeVisible();
      await expect(view.getByRole("button", { name: "Map", pressed: false })).toBeVisible();
      await expect(page.getByRole("button", { name: /use my location/i })).toBeVisible();
      await expect(page.getByRole("searchbox", { name: /team, stadium, event or host/i })).toBeVisible();
      await expect(page.getByRole("button", { name: "Filters", exact: true })).toBeVisible();
      for (const name of ["Explore", "For you", "Saved"]) {
        await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
      }
    });

    test("discover supports direct links to location-filtered results", async ({ page }) => {
      await page.goto(
        "/#/discover?lat=40.4468&lng=-79.9901&location=Pittsburgh%2C%20PA&utm_campaign=pittsburgh"
      );

      const location = page.getByRole("textbox", { name: "Search by ZIP, city, or address" });
      const area = page.getByRole("button", { name: "Near Pittsburgh, PA" });
      await expect(area).toBeVisible();
      await area.click();
      await expect(location).toBeFocused();
      await expect(location).toHaveValue("Pittsburgh, PA");
      await expect(page.getByRole("link", { name: "Sunday Tailgate vs. Chiefs" })).toBeVisible();
      await expect(page).toHaveURL(/utm_campaign=pittsburgh/);
      await page.getByRole("button", { name: "Clear location" }).click();
      await expect(location).toHaveValue("");
      await expect(page).toHaveURL(/\/discover\?utm_campaign=pittsburgh$/);
    });

    test("discover supports direct links to host-filtered results", async ({ page }) => {
      await page.goto("/#/discover?host=Demo%20Host&utm_campaign=partner");

      const host = page.getByRole("searchbox", { name: "Host name" });
      await expect(host).toHaveValue("Demo Host");
      await expect(page.getByRole("link", { name: "Sunday Tailgate vs. Chiefs" })).toBeVisible();
      await expect(page).toHaveURL(/host=Demo(?:\+|%20)Host/);
      await expect(page).toHaveURL(/utm_campaign=partner/);

      await host.fill("Another Host");
      await expect(page).toHaveURL(/host=Another(?:\+|%20)Host/);
      await expect(page).toHaveURL(/utm_campaign=partner/);
      await expect(page.getByText("No tailgates match these filters")).toBeVisible();
      await page.getByRole("button", { name: "Clear filters" }).click();
      await expect(page).toHaveURL(/\/discover\?utm_campaign=partner$/);
      await expect(page.getByRole("link", { name: "Sunday Tailgate vs. Chiefs" })).toBeVisible();
    });

    test("discover ignores invalid location coordinates", async ({ page }) => {
      await page.goto("/#/discover?lat=200&lng=-79.9901&location=Invalid");

      await expect(page.getByRole("button", { name: "Set a location" })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Search by ZIP, city, or address" })).toHaveValue("");
      await expect(page.getByRole("button", { name: "Clear location" })).toHaveCount(0);
    });
  });

  test("local RSVP links default to QA and respect an explicit environment", async ({ page }) => {
    const requests: string[] = [];
    await page.route("**/functions/**", async (route) => {
      requests.push(new URL(route.request().url()).pathname);
      await route.fulfill({ json: { eventName: "Sample invite", visibilityType: "private" } });
    });
    for (const flag of ["", "&env=qa", "&env=prod"]) {
      await page.goto(`/rsvp.html?eventId=sample&guestId=guest${flag}#token=example`);
      await expect(page.getByRole("heading", { name: "Sample invite" })).toBeVisible();
    }
    expect(requests).toEqual([
      "/functions/lot-legends/getEventDetails",
      "/functions/lot-legends/getEventDetails",
      "/functions/tailgatetime-prod/getEventDetails"
    ]);
  });

  test("invite RSVP keeps the form closed for missing or rejected credentials", async ({ page }) => {
    const requests: string[] = [];
    await page.route("**/functions/**", async (route) => {
      requests.push(route.request().url());
      await route.fulfill({ status: 404, body: "Invite unavailable" });
    });
    await page.goto("/rsvp.html?eventId=sample&guestId=guest");
    await expect(page.getByText("Invite link issue")).toBeVisible();
    await expect(page.locator("#rsvpForm")).toBeHidden();
    expect(requests).toHaveLength(0);
    await page.goto("/rsvp.html?eventId=sample&guestId=guest#token=invalid");
    await expect(page.getByText("Invite unavailable")).toBeVisible();
    await expect(page.locator("#rsvpForm")).toBeHidden();
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0]).search).toBe("");
  });

  test("invite RSVP preserves the saved plus-one contact when updating", async ({ page }) => {
    let savedPayload: unknown;
    await page.route("**/functions/lot-legends/getEventDetails", async (route) => {
      await route.fulfill({ json: {
        eventName: "Sample invite",
        visibilityType: "private",
        allowGuestPlusOnInvite: true,
        guest: { id: "guest-1", name: "Guest", status: "Attending", plusGuestsAnonymousCount: 1 },
        additionalGuests: [{ id: "child", name: "Sample contact", phone: "+14125550123" }]
      } });
    });
    await page.route("**/functions/lot-legends/submitInviteRsvpPublic", async (route) => {
      savedPayload = route.request().postDataJSON();
      await route.fulfill({ json: { ok: true } });
    });

    await page.goto("/rsvp.html?eventId=private-1&guestId=guest-1#token=token-1");
    await expect(page.getByLabel("Total additional guests you are bringing")).toHaveValue("2");
    await page.getByRole("button", { name: "Update RSVP" }).click();
    await expect(page.getByText("You're all set")).toBeVisible();
    expect(savedPayload).toMatchObject({
      anonymousGuestCount: 1,
      additionalGuests: [{ attendeeId: "child", name: "Sample contact", phone: "(412) 555-0123" }]
    });
  });

  test("invite RSVP hides and ignores plus-guest count when host did not allow guests", async ({
    page
  }) => {
    let savedPayload: {
      anonymousGuestCount?: number;
      additionalGuests?: unknown[];
    } | null = null;

    await page.route("**/functions/lot-legends/getEventDetails", async (route) => {
      expect(route.request().method()).toBe("POST");
      expect(route.request().headers().referer).toBeUndefined();
      expect(route.request().postDataJSON()).toEqual({
        eventId: "private-1", guestId: "guest-1", token: "token-1"
      });
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          eventName: "Private No Plus Guests",
          hostName: "Codex Host",
          visibilityType: "private",
          allowGuestPlusOnInvite: false,
          maxAdditionalGuestsPerInvite: 0,
          guest: {
            id: "guest-1",
            name: "Guest Tester",
            status: "Pending",
            allowGuestPlusOnInvite: false,
            maxAdditionalGuestsPerInvite: 0
          },
          event: {
            visibilityType: "private",
            allowGuestPlusOnInvite: false,
            maxAdditionalGuestsPerInvite: 0
          }
        })
      });
    });

    await page.route("**/functions/lot-legends/submitInviteRsvpPublic", async (route) => {
      savedPayload = route.request().postDataJSON();
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ ok: true })
      });
    });

    await page.goto("/rsvp.html?eventId=private-1&guestId=guest-1&token=token-1&env=qa");

    await expect(
      page.getByText("This invite does not include guest +1 permissions.")
    ).toBeVisible();
    await expect(page.getByLabel("Total additional guests you are bringing")).toBeHidden();
    expect(new URL(page.url()).searchParams.has("token")).toBe(false);

    await page.locator("#inviteGuestCount").evaluate((input) => {
      const guestCountInput = input as HTMLInputElement;
      guestCountInput.value = "5";
      guestCountInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.getByRole("button", { name: "Save RSVP" }).click();

    await expect(page.getByText("You're all set")).toBeVisible();
    expect(savedPayload).toEqual(
      expect.objectContaining({
        token: "token-1",
        anonymousGuestCount: 0,
        additionalGuests: []
      })
    );
  });
});
