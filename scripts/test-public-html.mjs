// Run against the compiled files, not Vite's development HTML. Block all
// external requests and bypass any running dev server or production backend.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";

const dir = resolve(process.argv[2] ?? "dist");
const read = file => readFileSync(join(dir, file), "utf8");
const origin = "https://tailgate-time.com";
const metadata = JSON.parse(readFileSync("src/data/pageMetadata.json", "utf8"));
const sitemap = [...read("sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
assert.deepEqual(sitemap.sort(), Object.keys(metadata).map(route => origin + route).sort());
for (const filename of ["sitemap.xml", "sitemap-hosts.xml"]) {
  assert.ok(read("robots.txt").includes(`Sitemap: ${origin}/${filename}`));
}

const { hosting } = JSON.parse(readFileSync("firebase.json", "utf8"));
const fallback = hosting.rewrites.find(item => item.source === "**").destination;
for (const filename of [fallback, "rsvp.html", "connect-return.html", "connect-refresh.html"]) {
  assert.match(read(filename), /<meta name="robots" content="noindex"/, filename);
  assert.doesNotMatch(read(filename), /rel="canonical"|game-home/, filename);
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 375, height: 812 } });
  await page.route("**/*", route => {
    const { origin: requested, pathname } = new URL(route.request().url());
    if (requested !== origin) return route.abort();
    const file = pathname === "/" ? "index.html" : pathname.slice(1);
    const path = join(dir, Object.hasOwn(metadata, pathname) && pathname !== "/" ? file + ".html" : file);
    return existsSync(path) ? route.fulfill({ path }) : route.abort();
  });

  for (const [route, [title, description]] of Object.entries(metadata)) {
    const url = origin + route;
    await page.goto(url);
    assert.equal(await page.title(), title);
    assert.equal(await page.locator('meta[name="description"]').getAttribute("content"), description);
    assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), url);
    assert.equal(await page.locator('meta[property="og:url"]').getAttribute("content"), url);
    assert.equal(await page.locator('meta[name="robots"][content*="noindex"]').count(), 0);
    assert.ok(await page.locator("h1").isVisible(), route);
    const visible = await page.locator("body").innerText();
    assert.doesNotMatch(visible, /Jordan Tailgater|Sunday Tailgate vs\. Chiefs|Loading listings/);
    const schemas = (await page.locator('script[type="application/ld+json"]').allTextContents()).map(text => JSON.parse(text));
    for (const faq of schemas.filter(item => item["@type"] === "FAQPage")) {
      assert.deepEqual(faq.mainEntity.map(item => item.name), await page.locator("details summary").allTextContents());
      assert.deepEqual(faq.mainEntity.map(item => item.acceptedAnswer.text), await page.locator("details p").allTextContents());
    }

    if (route === "/") {
      assert.match(visible, /track RSVPs/);
      assert.match(visible, /Ticketed/);
      assert.match(visible, /Before you host/);
      assert.ok(schemas.some(item => item["@graph"]?.some(entry => entry["@type"] === "WebSite")));
      assert.ok(schemas.some(item => item["@type"] === "FAQPage"));
      const links = await page.locator("a[href]").evaluateAll(anchors => anchors.map(a => a.href.replace(/\.html$/, "")));
      for (const target of sitemap) assert.ok(links.includes(target), `Homepage is missing ${target}`);
      const words = visible.match(/[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/gu).length;
      console.log(`Homepage without JS: ${words} visible words, ${links.length} links`);
      await page.locator("details").first().locator("summary").click();
      assert.ok(await page.locator("details").first().locator("p").isVisible());
      await page.locator('nav a[href="/pricing"]').click();
      assert.match(await page.locator("body").innerText(), /standard platform fee/);
    }
  }
  console.log(`Checked ${sitemap.length} sitemap pages, structured data and noindex fallbacks.`);
} finally {
  await browser.close();
}
