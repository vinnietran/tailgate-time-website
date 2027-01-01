import { expect, test, type Page } from "@playwright/test";

const signed = "https://storage.googleapis.com/demo-tailgatetime/photos/lot.jpg?X-Goog-Signature=test";
const image = ".tailgate-details-carousel-image";
const spinner = ".tailgate-details-carousel-image-spinner";

async function photos(page: Page, urls: string[], { guest = true, preload = false } = {}) {
  if (guest) await page.addInitScript(() => sessionStorage.setItem("tt.mock.guest", "1"));
  await page.route("**/src/data/mockTailgates.ts", route => route.fulfill({
    contentType: "application/javascript",
    body: `
    if (${preload}) {
      const cover = new Image();
      cover.src = ${JSON.stringify(urls[0])};
      await cover.decode();
    }
    export const mockTailgates = [{
      id: "lot", name: "Buffalo Lot 4", visibilityType: "open_free", hostUserId: "dev-host-001",
      startDateTime: new Date("2030-10-06T15:00:00Z"), locationSummary: "Orchard Park, NY",
      coverImageUrl: ${JSON.stringify(urls[0])}, coverImageUrls: ${JSON.stringify(urls)}
    }];`
  }));
}

async function expectReady(page: Page, src: string) {
  const photo = page.locator(image);
  await expect(page.locator(".tailgate-details-carousel-viewport")).toBeVisible();
  await expect(photo).toHaveAttribute("src", src);
  await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  await expect(page.locator(spinner)).toHaveCount(0);
  await expect(photo).toHaveCSS("opacity", "1");
  await expect(page.getByText("Image unavailable.", { exact: false })).toHaveCount(0);
}

test.describe("Event detail photos", () => {
  test.skip(process.env.PLAYWRIGHT_E2E_MODE === "qa", "Isolated image fixtures only.");

  test("a guest sees a signed cover without any rewritten or duplicate request", async ({ page }) => {
    const requests: string[] = [];
    await page.route("https://storage.googleapis.com/**", route => {
      requests.push(route.request().url());
      return route.request().url() === signed
        ? route.fulfill({ path: "public/images/bt1-480.jpg" })
        : route.fulfill({ status: 403 });
    });
    await photos(page, [signed]);
    await page.goto("/tailgates/lot");
    await expectReady(page, signed);
    expect(requests).toEqual([signed]);
  });

  test("a host can switch away from a slow slide and revisit a loaded cover", async ({ page }) => {
    const first = "/images/bt1-480.jpg";
    const second = "/images/bt2-480.jpg";
    let finish!: () => void;
    const hold = new Promise<void>(resolve => { finish = resolve; });
    await page.route("**" + second, async route => {
      await hold;
      await route.fulfill({ path: "public" + second });
    });
    await photos(page, [first, second], { guest: false });
    await page.goto("/tailgates/lot");
    await expectReady(page, first);
    await page.getByRole("button", { name: "Next photo" }).click();
    await expect(page.locator(spinner)).toBeVisible();
    await page.getByRole("button", { name: "Previous photo" }).click();
    await expectReady(page, first);
    finish();
    await page.getByRole("button", { name: "Next photo" }).click();
    await expectReady(page, second);
  });

  test("a broken cover stops loading and does not block the next photo", async ({ page }) => {
    await page.route("**/broken.jpg", route => route.fulfill({ status: 404 }));
    await photos(page, ["/broken.jpg", "/images/bt3-480.jpg"]);
    await page.goto("/tailgates/lot");
    await expect(page.getByText("Image unavailable.", { exact: false })).toBeVisible();
    await expect(page.locator(spinner)).toHaveCount(0);
    await page.getByRole("button", { name: "Next photo" }).click();
    await expectReady(page, "/images/bt3-480.jpg");
  });

  test("only the selected Storage path needs a lookup and a ready Firebase link stays put", async ({ page }) => {
    const cover = "https://firebasestorage.googleapis.com/v0/b/demo/o/cover.jpg?alt=media&token=test";
    const lookups: string[] = [];
    const rawRequests: string[] = [];
    page.on("request", request => {
      if (request.url().includes("/uploads/")) rawRequests.push(request.url());
    });
    await page.route("**/src/lib/firebase.ts", route => route.fulfill({
      contentType: "application/javascript",
      body: 'export * from "/src/lib/firebase.ts?base"; export const storage = {};'
    }));
    await page.route("**/firebase_storage.js*", route => route.fulfill({
      contentType: "application/javascript",
      body: `
        export const getStorage = () => null;
        export const ref = (_, name) => name;
        export const getDownloadURL = async name => (await fetch("/lookup?key=" + encodeURIComponent(name))).text();
        export const getBlob = async () => { throw Error("Unexpected blob fallback"); };
        export const uploadBytes = () => {};
      `
    }));
    await page.route("**/lookup?*", route => {
      lookups.push(new URL(route.request().url()).searchParams.get("key")!);
      return route.fulfill({ body: "/images/bt2-480.jpg" });
    });
    await page.route("https://firebasestorage.googleapis.com/**", route =>
      route.fulfill({ path: "public/images/bt1-480.jpg" }));
    await photos(page, [cover, "uploads/second.jpg", "uploads/third.jpg"]);
    await page.goto("/tailgates/lot");
    await expectReady(page, cover);
    expect(lookups).toEqual([]);
    await page.getByRole("button", { name: "Next photo" }).click();
    await expectReady(page, "/images/bt2-480.jpg");
    expect([...new Set(lookups)]).toEqual(["uploads/second.jpg"]);
    expect(rawRequests).toEqual([]);
  });

  test("an already decoded photo stays visible on a return visit", async ({ page }) => {
    const src = "/images/bt3-480.jpg";
    await photos(page, [src], { preload: true });
    await page.goto("/tailgates/lot");
    await expectReady(page, src);
    await page.reload();
    await expectReady(page, src);
  });
});
