const test = require("node:test");
const assert = require("node:assert/strict");
const { getFirestore } = require("firebase-admin/firestore");
const { _test, renderHostPage, renderHostSitemap } = require("../index");

test("normalizes host slugs deterministically", () => {
  assert.equal(_test.normalizeSlug("East 32 Dolphins Tailgate"), "east-32-dolphins-tailgate");
  assert.equal(_test.normalizeSlug("Café & Crew!!!"), "cafe-crew");
  assert.equal(_test.normalizeSlug("one---two"), "one-two");
});

test("preserves only intentionally public profile fields", () => {
  const profile = _test.publicProfile("host-1", {
    enabled: true,
    slug: "safe-host",
    displayName: "Safe Host",
    email: "private@example.com",
    phone: "555-555-5555",
    stripeAccountId: "acct_private"
    ,galleryImageUrls: [
      "https://example.com/one.jpg",
      "javascript:alert(1)",
      ...Array.from({ length: 9 }, (_, index) => `https://example.com/${index + 2}.jpg`)
    ]
  });
  assert.equal(profile.displayName, "Safe Host");
  assert.equal("email" in profile, false);
  assert.equal("phone" in profile, false);
  assert.equal("stripeAccountId" in profile, false);
  assert.equal(profile.galleryImageUrls.length, 8);
  assert.equal(profile.galleryImageUrls.includes("javascript:alert(1)"), false);
});

test("recognizes free, paid, and private event visibility", () => {
  assert.equal(_test.eventVisibility({ visibilityType: "open_free" }), "open_free");
  assert.equal(_test.eventVisibility({ visibilityType: "open_paid" }), "open_paid");
  assert.equal(_test.eventVisibility({ ticketPriceCents: 2500 }), null);
  assert.equal(_test.eventVisibility({ isPrivate: true }), null);
  assert.equal(_test.eventVisibility({}), null);
  assert.equal(_test.eventVisibility({ visibilityType: "public" }), null);
});

test("a private, canceled or hidden flag blocks publication even when an event looks public", () => {
  const conflicts = [
    { isPrivate: true }, { accessType: "invite_only" }, { accessType: " Private " },
    { canceledAt: new Date() }, { cancelledAt: new Date() }, { isCancelled: true }, { isCanceled: true },
    ...["Cancelled", "canceled", "Draft", "hidden", "private", " deleted ", "archived"]
      .flatMap((status) => [{ status }, { status: "upcoming", eventStatus: status }])
  ];
  for (const visibilityType of ["open_free", "open_paid"]) {
    for (const flags of conflicts) {
      const record = { visibilityType, ...flags };
      assert.equal(_test.eventVisibility(record), null);
      assert.equal(_test.normalizeEvent({ id: "private-event", data: () => record }), null);
    }
  }
});

test("requires authentication for Host Page writes", () => {
  assert.throws(() => _test.requireAuth({}), /Sign in to manage a Host Page/);
  assert.equal(_test.requireAuth({ auth: { uid: "host-1" } }), "host-1");
});

test("renders host-specific SEO metadata server-side", () => {
  const html = _test.renderHtml({
    profile: {
      hostId: "private-id",
      enabled: true,
      slug: "buffalo-tailgates",
      displayName: "Buffalo Tailgates",
      description: "The best game-day traditions in Buffalo.",
      galleryImageUrls: ["https://example.com/gallery.jpg"],
      publicPageSetupCompleted: true
    },
    upcomingTailgates: []
  }, "tailgatetime-prod");
  assert.match(html, /<title>Buffalo Tailgates \| TailgateTime<\/title>/);
  assert.match(html, /rel="canonical" href="https:\/\/tailgate-time\.com\/hosts\/buffalo-tailgates"/);
  assert.match(html, /application\/ld\+json/);
  assert.match(html, /Tailgate gallery/);
  assert.match(html, /https:\/\/example.com\/gallery.jpg/);
  assert.doesNotMatch(html, /private-id/);
});

test("renders the full navigation and a quote-safe share handler", () => {
  const html = _test.renderHtml({
    profile: {
      hostId: "private-id",
      enabled: true,
      slug: "quoted-host",
      displayName: "Vinnie's \"Best\" Tailgate",
      publicPageSetupCompleted: true
    },
    upcomingTailgates: []
  }, "tailgatetime-prod");

  assert.match(html, /class="public-nav"/);
  assert.match(html, />Discover<\/a>/);
  assert.match(html, />My Dashboard<\/a>/);
  assert.match(html, /id="share-host-page"/);
  assert.match(html, /button\.addEventListener\("click"/);
  assert.match(html, /Vinnie's \\"Best\\" Tailgate/);
  assert.doesNotMatch(html, /onclick=/);
  assert.doesNotMatch(html, /this\.textContent/);
});


test("public cards use the Season 3 shell and only render escaped public content", () => {
  const event = {
    id: "game-day", name: "Cookout & <lunch>", visibilityType: "open_paid",
    startDateTime: "2030-05-05T17:00:00Z", timeZone: "America/New_York", ticketPriceCents: 2500,
    coverImageUrl: "javascript:bad-image"
  };
  const html = _test.renderHtml({
    profile: {
      slug: "safe-host", displayName: "Host </script><b>Example</b>",
      coverImageUrl: "https://example.com/cover.jpg?foo=1&bar=2",
      galleryImageUrls: ["//invalid.example/remote.jpg", "data:text/html,<b>Fake</b>"]
    },
    upcomingTailgates: [event, { ...event, name: "Never public", isPrivate: true }]
  }, "tailgatetime-prod");
  assert.match(html, /appearance\.js/);
  assert.match(html, /static-page-shell\.css/);
  assert.match(html, /images\/pennant\.svg/);
  assert.match(html, /Cookout &amp; &lt;lunch&gt;/);
  assert.match(html, /tailgates\/game-day\?source=host_page/);
  assert.match(html, /From \$25\.00/);
  assert.match(html, /foo=1&amp;bar=2/);
  assert.doesNotMatch(html, /Never public|javascript:bad-image|invalid\.example|<b>|background-image:url/);
});

for (const [projectId, origin] of [
  ["tailgatetime-prod", "https://tailgate-time.com"],
  ["lot-legends", "https://lot-legends.web.app"],
  ["demo-tailgatetime", "https://lot-legends.web.app"]
]) {
  test(`host sitemap, SEO and share URLs agree for ${projectId}`, () => {
    const canonical = `${origin}/hosts/example-host`;
    const xml = _test.renderHostSitemapXml([
      "example-host", "", "example-host", undefined, "bad/slug", "<loc>malformed</loc>"
    ], projectId);
    assert.deepEqual([...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1]), [canonical]);
    const html = _test.renderHtml({
      profile: { slug: "example-host", displayName: "Example Host" },
      upcomingTailgates: []
    }, projectId);
    assert.ok(html.includes(`<link rel="canonical" href="${canonical}">`));
    assert.ok(html.includes(`<meta property="og:url" content="${canonical}">`));
    assert.ok(html.includes(`<meta property="og:image" content="${origin}/images/lot-at-sunset.jpg">`));
    const schema = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);
    const share = JSON.parse(html.match(/const shareData = (.*?);/)[1]);
    assert.equal(schema.url, canonical);
    assert.equal(share.url, canonical);
    const other = projectId === "tailgatetime-prod" ? "lot-legends.web.app" : "tailgate-time.com";
    assert.ok(!html.includes(other));
    assert.ok(!xml.includes(other));
  });
}

test("request hosts cannot change cached links, the sitemap or a renamed host redirect", async (t) => {
  const db = getFirestore();
  const profile = { enabled: true, slug: "new-host", displayName: "Home Fans" };
  const claim = { hostId: "owner", canonicalSlug: profile.slug };
  t.mock.method(db, "doc", (path) => ({
    get: async () => ({ exists: true, data: () => path.startsWith("hostSlugClaims/") ? claim : profile })
  }));
  t.mock.method(db, "collection", (name) => ({
    where(field, op, value) {
      if (name === "hostProfiles") assert.deepEqual([field, op, value], ["enabled", "==", true]);
      return { get: async () => ({ docs: name === "hostProfiles" ? [{ data: () => profile }] : [] }) };
    }
  }));
  const headers = { host: "arbitrary.example", "x-forwarded-host": "tailgate-time.com.arbitrary.example" };
  const request = { path: "/hosts/new-host", headers, get: name => headers[name] };
  const response = {
    status(status) { assert.equal(status, 200); return this; },
    set() { return this; },
    send(body) { this.body = body; },
    redirect(status, url) { this.redirected = { status, url }; }
  };
  const url = _test.hostPageUrl(profile.slug);
  await renderHostPage(request, response);
  assert.ok(response.body.includes(`rel="canonical" href="${url}"`));
  assert.doesNotMatch(response.body, /arbitrary\.example/);
  await renderHostSitemap(request, response);
  assert.ok(response.body.includes(`<loc>${url}</loc>`));
  assert.doesNotMatch(response.body, /arbitrary\.example/);
  await renderHostPage({ ...request, path: "/hosts/old-host" }, response);
  assert.deepEqual(response.redirected, { status: 301, url });
});
