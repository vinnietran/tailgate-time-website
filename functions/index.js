const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const {
  getPaidTailgateAnalyticsDashboard,
  recordPaidTailgateAnalyticsEvent
} = require("./paid-tailgate-analytics");

const app = initializeApp();
const db = getFirestore();
const REGION = "us-central1";
const PUBLIC_VISIBILITIES = new Set(["open_free", "open_paid"]);
const RESERVED_SLUGS = new Set(["admin", "api", "dashboard", "discover", "help", "login", "new", "signup", "support"]);

function firstString(...values) {
  return values.find((value) => typeof value === "string" && value.trim())?.trim();
}

function normalizeSlug(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64)
    .replace(/-$/g, "");
}

function safeUrl(value) {
  const candidate = firstString(value);
  if (!candidate || candidate.length > 2000 || /[\\\u0000-\u001f]/.test(candidate)) return undefined;
  // Images may be site-relative or HTTPS. Never accept protocol-relative paths.
  if (/^\/(?!\/)/.test(candidate)) return candidate;
  if (!/^https:\/\//i.test(candidate)) return undefined;
  try {
    const url = new URL(candidate);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
  return undefined;
}

function safeUrlArray(value, limit = 8) {
  if (!Array.isArray(value)) return [];
  return value.map(safeUrl).filter(Boolean).slice(0, limit);
}

function publicProfile(id, data) {
  return {
    hostId: id,
    enabled: data.enabled !== false,
    slug: firstString(data.slug) || "",
    displayName: firstString(data.displayName) || "Tailgate Host",
    tagline: firstString(data.tagline),
    description: firstString(data.description),
    logoUrl: safeUrl(data.logoUrl),
    coverImageUrl: safeUrl(data.coverImageUrl),
    galleryImageUrls: safeUrlArray(data.galleryImageUrls),
    location: firstString(data.location),
    publicPageSetupCompleted: data.publicPageSetupCompleted === true
  };
}

async function initializeHostProfile(hostId, source = {}) {
  const profileRef = db.doc(`hostProfiles/${hostId}`);
  const existing = await profileRef.get();
  if (existing.exists) return publicProfile(hostId, existing.data());

  const userSnapshot = await db.doc(`users/${hostId}`).get();
  const user = userSnapshot.exists ? userSnapshot.data() : {};
  const displayName = firstString(
    source.hostName,
    source.displayName,
    user.displayName,
    user.name,
    user.fullName
  ) || "Tailgate Host";
  const logoUrl = safeUrl(firstString(user.photoURL, user.profilePhotoURL, user.avatarUrl));
  const base = normalizeSlug(displayName) || "tailgate-host";

  for (let suffix = 1; suffix < 10000; suffix += 1) {
    const slug = suffix === 1 ? base : `${base}-${suffix}`;
    if (RESERVED_SLUGS.has(slug)) continue;
    const claimRef = db.doc(`hostSlugClaims/${slug}`);
    try {
      const created = await db.runTransaction(async (transaction) => {
        const [profileDoc, claimDoc] = await Promise.all([
          transaction.get(profileRef),
          transaction.get(claimRef)
        ]);
        if (profileDoc.exists) return publicProfile(hostId, profileDoc.data());
        if (claimDoc.exists && claimDoc.data().hostId !== hostId) {
          throw new Error("slug-claimed");
        }
        const now = FieldValue.serverTimestamp();
        const record = {
          enabled: true,
          slug,
          displayName,
          ...(logoUrl ? { logoUrl } : {}),
          publicPageSetupCompleted: false,
          createdAt: now,
          updatedAt: now
        };
        transaction.set(profileRef, record);
        transaction.set(claimRef, { hostId, canonicalSlug: slug, createdAt: now });
        return { ...publicProfile(hostId, record), slug };
      });
      console.info("host_profile_initialized", { hostId, slug: created.slug });
      return created;
    } catch (error) {
      if (error.message !== "slug-claimed") throw error;
    }
  }
  throw new Error(`Unable to allocate a slug for host ${hostId}`);
}

function requireAuth(request) {
  if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in to manage a Host Page.");
  return request.auth.uid;
}

async function requireHostAccess(hostId) {
  const [profileDoc, userDoc] = await Promise.all([
    db.doc(`hostProfiles/${hostId}`).get(),
    db.doc(`users/${hostId}`).get()
  ]);
  if (profileDoc.exists) return;
  const user = userDoc.exists ? userDoc.data() : {};
  if (
    user.isHost === true ||
    user.host === true ||
    ["host", "admin"].includes(String(user.role || "").toLowerCase())
  ) return;
  for (const field of ["hostUserId", "hostId", "ownerId", "createdByUid"]) {
    const owned = await db.collection("tailgateEvents").where(field, "==", hostId).limit(1).get();
    if (!owned.empty) return;
  }
  throw new HttpsError("permission-denied", "Create or own a tailgate before managing a Host Page.");
}

exports.ensureHostProfile = onCall({ region: REGION }, async (request) => {
  const hostId = requireAuth(request);
  await requireHostAccess(hostId);
  return initializeHostProfile(hostId);
});

exports.saveHostProfile = onCall({ region: REGION }, async (request) => {
  const hostId = requireAuth(request);
  await requireHostAccess(hostId);
  const current = await initializeHostProfile(hostId);
  const input = request.data || {};
  const slug = normalizeSlug(input.slug);
  const displayName = firstString(input.displayName);
  if (!displayName || displayName.length > 100) {
    throw new HttpsError("invalid-argument", "Enter a host name of 100 characters or fewer.");
  }
  if (slug.length < 3 || RESERVED_SLUGS.has(slug) || slug !== String(input.slug || "").trim().toLowerCase()) {
    throw new HttpsError("invalid-argument", "Choose a valid, non-reserved Host Page URL.");
  }

  const nextClaimRef = db.doc(`hostSlugClaims/${slug}`);
  const profileRef = db.doc(`hostProfiles/${hostId}`);
  await db.runTransaction(async (transaction) => {
    const [profileDoc, nextClaimDoc] = await Promise.all([
      transaction.get(profileRef),
      transaction.get(nextClaimRef)
    ]);
    if (!profileDoc.exists) throw new HttpsError("not-found", "Host profile was not found.");
    if (nextClaimDoc.exists && nextClaimDoc.data().hostId !== hostId) {
      throw new HttpsError("already-exists", "That Host Page URL is already in use.");
    }

    const previousSlug = firstString(profileDoc.data().slug);
    const now = FieldValue.serverTimestamp();
    transaction.set(nextClaimRef, { hostId, canonicalSlug: slug, updatedAt: now }, { merge: true });
    if (previousSlug && previousSlug !== slug) {
      // Keep the old claim as a permanent alias so shared links can 301 to the new URL.
      transaction.set(db.doc(`hostSlugClaims/${previousSlug}`), {
        hostId,
        canonicalSlug: slug,
        redirectedAt: now
      }, { merge: true });
    }
    transaction.set(profileRef, {
      displayName,
      slug,
      tagline: firstString(input.tagline)?.slice(0, 140) || FieldValue.delete(),
      description: firstString(input.description)?.slice(0, 3000) || FieldValue.delete(),
      location: firstString(input.location)?.slice(0, 120) || FieldValue.delete(),
      logoUrl: safeUrl(input.logoUrl) || FieldValue.delete(),
      coverImageUrl: safeUrl(input.coverImageUrl) || FieldValue.delete(),
      galleryImageUrls: safeUrlArray(input.galleryImageUrls).length
        ? safeUrlArray(input.galleryImageUrls)
        : FieldValue.delete(),
      enabled: true,
      publicPageSetupCompleted: true,
      updatedAt: now
    }, { merge: true });
  });
  const saved = await profileRef.get();
  console.info("host_profile_saved", { hostId, previousSlug: current.slug, slug });
  return publicProfile(hostId, saved.data());
});

function asDate(value) {
  if (!value) return null;
  if (value instanceof Timestamp) return value.toDate();
  if (typeof value.toDate === "function") return value.toDate();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function eventStart(data) {
  for (const value of [data.startDateTime, data.dateTime, data.startAt, data.eventDateTime, data.eventDate, data.date]) {
    const date = asDate(value);
    if (date) return date;
  }
  return null;
}

// Keep the callable and server-rendered host page aligned with src/utils/publicVisibility.ts.
// Check the original document before normalization drops its access and cancellation flags.
function eventVisibility(data) {
  if (!PUBLIC_VISIBILITIES.has(data.visibilityType)) return null;
  const access = String(data.accessType || "").trim().toLowerCase().replace(/[ -]/g, "_");
  if (data.isPrivate === true || access === "invite_only" || access === "private" ||
      data.canceledAt || data.cancelledAt || data.isCancelled === true || data.isCanceled === true) {
    return null;
  }
  for (const status of [data.status, data.eventStatus]) {
    if (/^(cancel|draft$|hidden$|private$|deleted$|archived$)/i.test(String(status || "").trim())) return null;
  }
  return data.visibilityType;
}

function eventStatus(data) {
  return String(data.status || data.eventStatus || "").trim().toLowerCase();
}

function normalizeEvent(snapshot) {
  const data = snapshot.data();
  const visibilityType = eventVisibility(data);
  if (!visibilityType) return null;
  const start = eventStart(data);
  const end = asDate(data.endDateTime || data.endAt || data.eventEndAt);
  return {
    id: snapshot.id,
    hostUserId: firstString(data.hostUserId, data.hostId, data.ownerId, data.createdByUid) || "",
    name: firstString(data.name, data.eventName, data.title) || "Untitled Tailgate",
    visibilityType,
    timeZone: normalizedTimeZone(data.timeZone),
    startDateTime: start?.toISOString(),
    endDateTime: end?.toISOString(),
    coverImageUrl: safeUrl(firstString(data.coverImageUrl, data.coverPhotoUrl, data.imageUrl)),
    locationSummary: firstString(data.locationSummary, data.venueName, data.address, data.displayAddress, data.locationLabel),
    ticketPriceCents: Number(data.ticketPriceCents ?? data.priceCents ?? data.ticketPrice ?? 0),
    currency: firstString(data.currency) || "USD",
    status: eventStatus(data) || "upcoming"
  };
}

async function publicEventsForHost(hostId) {
  const snapshots = await Promise.all(
    ["hostUserId", "hostId", "ownerId", "createdByUid"].map((field) =>
      db.collection("tailgateEvents").where(field, "==", hostId).get()
    )
  );
  const unique = new Map();
  snapshots.forEach((result) => result.docs.forEach((doc) => unique.set(doc.id, doc)));
  const now = Date.now();
  return Array.from(unique.values())
    .map(normalizeEvent)
    .filter((event) => event?.startDateTime && Date.parse(event.startDateTime) >= now)
    .sort((a, b) => Date.parse(a.startDateTime) - Date.parse(b.startDateTime));
}

async function resolvePage(slug) {
  const normalized = normalizeSlug(slug);
  if (!normalized || normalized !== slug) return null;
  const claim = await db.doc(`hostSlugClaims/${normalized}`).get();
  if (!claim.exists) return null;
  const hostId = claim.data().hostId;
  const profileDoc = await db.doc(`hostProfiles/${hostId}`).get();
  if (!profileDoc.exists || profileDoc.data().enabled === false) return null;
  const profile = publicProfile(hostId, profileDoc.data());
  return {
    profile,
    canonicalSlug: firstString(claim.data().canonicalSlug) || profile.slug,
    upcomingTailgates: await publicEventsForHost(hostId)
  };
}

exports.getPublicHostPage = onCall({ region: REGION }, async (request) => {
  const slug = normalizeSlug(request.data?.slug);
  const page = await resolvePage(slug);
  if (!page) throw new HttpsError("not-found", "Host page not found.");
  if (page.canonicalSlug !== slug) {
    throw new HttpsError("failed-precondition", `This Host Page moved to /hosts/${page.canonicalSlug}.`);
  }
  const { hostId: _hostId, ...profile } = page.profile;
  const upcomingTailgates = page.upcomingTailgates.map(
    ({ hostUserId: _eventHostId, ...event }) => event
  );
  return { profile, upcomingTailgates };
});

exports.initializeHostProfileOnFirstEvent = onDocumentCreated(
  { document: "tailgateEvents/{eventId}", region: REGION },
  async (event) => {
    const data = event.data?.data() || {};
    const hostId = firstString(data.hostUserId, data.hostId, data.ownerId, data.createdByUid);
    if (!hostId) {
      console.warn("host_profile_initialization_skipped", { eventId: event.params.eventId, reason: "missing_host_id" });
      return;
    }
    await initializeHostProfile(hostId, data);
  }
);

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function normalizedTimeZone(value) {
  if (typeof value !== "string") return undefined;
  try { return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone; }
  catch { return undefined; }
}

function formatDate(value, timeZone) {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
    timeZone: normalizedTimeZone(timeZone), ...(timeZone ? { timeZoneName: "short" } : {})
  }).format(new Date(value));
}

// Hosting aliases and direct function requests must use the same public URLs.
// Never derive cached metadata or redirects from Host or X-Forwarded-Host.
function hostOrigin(projectId = firstString(
  app.options.projectId, process.env.GCLOUD_PROJECT, process.env.GOOGLE_CLOUD_PROJECT
)) {
  return projectId === "tailgatetime-prod" ? "https://tailgate-time.com" : "https://lot-legends.web.app";
}

function hostPageUrl(slug, projectId) {
  return `${hostOrigin(projectId)}/hosts/${encodeURIComponent(slug)}`;
}

function renderHtml(page, projectId) {
  const { profile } = page;
  const upcomingTailgates = page.upcomingTailgates.filter(eventVisibility);
  const canonical = hostPageUrl(profile.slug, projectId);
  const description = (profile.description || `Find upcoming tailgates hosted by ${profile.displayName} on TailgateTime. View events, tickets, locations, and more.`).replace(/\s+/g, " ").slice(0, 160);
  const cover = safeUrl(profile.coverImageUrl);
  const logo = safeUrl(profile.logoUrl);
  const image = new URL(cover || logo || "/images/lot-at-sunset.jpg", canonical).href;
  const gallery = safeUrlArray(profile.galleryImageUrls).map(
    (url, index) => `<img src="${escapeHtml(url)}" alt="${escapeHtml(profile.displayName)} gallery image ${index + 1}" loading="lazy">`
  ).join("");
  const cards = upcomingTailgates.map((event) => {
    const photo = safeUrl(event.coverImageUrl) || cover || "/images/lot-at-sunset.jpg";
    const price = event.visibilityType === "open_free" ? "Free"
      : Number.isFinite(event.ticketPriceCents) && event.ticketPriceCents > 0
        ? `From $${(event.ticketPriceCents / 100).toFixed(2)}` : "Paid";
    return `<a class="event" href="/tailgates/${encodeURIComponent(event.id)}?source=host_page">
      <div class="event-image"><img src="${escapeHtml(photo)}" alt="" loading="lazy"><span>${price}</span></div>
      <div class="event-copy">
        <h3>${escapeHtml(event.name)}</h3>
        <p>${escapeHtml(formatDate(event.startDateTime, event.timeZone))}</p>
        <p>${escapeHtml(event.locationSummary || "Location coming soon")}</p>
        <strong>View tailgate →</strong>
      </div>
    </a>`;
  }).join("");
  const schema = JSON.stringify({ "@context": "https://schema.org", "@type": "Organization", name: profile.displayName, description, url: canonical, logo, image }).replace(/</g, "\\u003c");
  const sharePayload = JSON.stringify({ title: profile.displayName, url: canonical }).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(profile.displayName)} | TailgateTime</title>
  <meta name="description" content="${escapeHtml(description)}">
  <link rel="canonical" href="${escapeHtml(canonical)}">
  <meta property="og:type" content="profile">
  <meta property="og:title" content="${escapeHtml(profile.displayName)} | TailgateTime">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="${escapeHtml(canonical)}">
  <meta property="og:image" content="${escapeHtml(image)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(profile.displayName)} | TailgateTime">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  <meta name="twitter:image" content="${escapeHtml(image)}">
  <script type="application/ld+json">${schema}</script>
  <script src="/appearance.js"></script>
  <link rel="icon" href="/images/pennant.svg">
  <link rel="stylesheet" href="/static-page-shell.css">
  <style>
    main,.site-footer{width:min(1180px,calc(100% - 32px));margin:auto}
    h1,h2,h3,p{margin:0}h1,h2,h3{letter-spacing:-.04em;line-height:1.1}
    h1{font-size:clamp(2.3rem,5vw,4.7rem)}
    h2{font-size:clamp(1.65rem,3vw,2.25rem);margin-bottom:1rem}
    p{margin-top:.55rem;line-height:1.5}
    .hero{position:relative;isolation:isolate;overflow:hidden;margin-top:28px;min-height:390px;padding:clamp(22px,5vw,58px);border-radius:28px;display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:24px;align-items:end;background:var(--gd-deep);color:white}
    .hero-cover,.hero::before{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:-2}
    .hero::before{content:"";z-index:-1;background:linear-gradient(90deg,#09232cf5,#09232cb8 65%,#09232c55)}
    .logo{width:clamp(80px,9vw,116px);aspect-ratio:1;object-fit:cover;background:white;padding:6px;border-radius:24px}
    .hero small,.content small{display:block;font-size:.82rem;font-weight:700;letter-spacing:.05em;margin-bottom:.55rem}
    .hero small{color:var(--gd-gold)}.content small{color:var(--gd-gold-text)}
    .hero-actions{display:grid;gap:10px}
    .hero-actions>*{padding:.8rem 1.1rem;text-align:center;border:0;border-radius:99px;text-decoration:none;background:white;color:var(--gd-deep);min-height:44px;cursor:pointer;font:inherit;font-weight:700}
    .hero-actions .events-cta{background:var(--gd-gold);color:var(--gd-on-gold)}
    .section-nav{display:flex;gap:0 2rem;flex-wrap:wrap;justify-content:center;border-bottom:1px solid var(--gd-line);padding:14px 0}
    .section-nav a{display:flex;align-items:center;gap:8px;color:var(--gd-teal);min-height:44px;font-weight:700;text-decoration:none}
    .section-nav span{border-radius:20px;background:var(--gd-surface);padding:4px 8px;font-size:.85rem}
    .content{display:grid;gap:24px;max-width:1080px;margin:32px auto}
    .content section{min-width:0;padding:clamp(16px,3vw,30px);background:var(--gd-surface);border-radius:24px;box-shadow:var(--gd-shadow);scroll-margin-top:20px}
    .content p{color:var(--gd-muted)}.about p{white-space:pre-line;max-width:72ch}
    .events,.gallery{display:grid;gap:18px;grid-template-columns:repeat(auto-fill,minmax(min(100%,18rem),1fr))}
    .event{overflow:hidden;background:var(--gd-surface);color:var(--gd-ink);border-radius:20px;border:1px solid var(--gd-line);text-decoration:none}
    .event-image{position:relative;aspect-ratio:16/9;background:var(--gd-raised)}
    .event-image img,.gallery img{display:block;width:100%;height:100%;object-fit:cover}
    .event-image span{position:absolute;top:14px;left:14px;background:var(--gd-surface);color:var(--gd-gold-text);border-radius:20px;font-weight:700;padding:6px 12px}
    .event-copy{padding:18px}.event-copy p{font-size:.94rem}.event-copy strong{display:block;margin-top:16px;color:var(--gd-teal)}
    .event:hover,.section-nav a:hover{text-decoration:underline;text-underline-offset:.2em}
    .gallery img{aspect-ratio:4/3;border-radius:16px}
    @media(max-width:54rem){.hero{grid-template-columns:minmax(0,1fr);gap:16px;min-height:0}.hero::before{background:linear-gradient(#09232c55,#09232cff 75%)}}
  </style>
</head>
<body class="static-page">
  <header class="public-nav-shell">
    <div class="public-nav">
      <a class="public-brand" href="/"><img src="/images/pennant.svg" alt=""><strong>TailgateTime</strong></a>
      <nav class="public-nav-links" aria-label="Public site">
        <a href="/">Home</a><a href="/discover">Discover</a><a href="/features">Features</a><a href="/pricing">Pricing</a><a href="/about">About</a>
      </nav>
      <a class="public-auth-btn signup" href="/dashboard">My Dashboard</a>
    </div>
  </header>
  <main>
    <section class="hero">
      <img class="hero-cover" src="${escapeHtml(cover || "/images/lot-at-sunset.jpg")}" alt="">
      <img class="logo" src="${escapeHtml(logo || "/images/pennant.svg")}" alt="">
      <div><small>TailgateTime Host</small><h1>${escapeHtml(profile.displayName)}</h1>${profile.tagline ? `<p>${escapeHtml(profile.tagline)}</p>` : ""}${profile.location ? `<p>${escapeHtml(profile.location)}</p>` : ""}</div>
      <div class="hero-actions"><a class="events-cta" href="#host-events">Explore events ↓</a><button id="share-host-page" class="share" type="button">Share Host Page</button></div>
    </section>
    <nav class="section-nav" aria-label="Host page sections"><a href="#host-events">Events <span>${upcomingTailgates.length}</span></a>${profile.description ? '<a href="#host-about">About</a>' : ""}${gallery ? '<a href="#host-gallery">Photos</a>' : ""}</nav>
    <div class="content">
      <section id="host-events"><small>Join the party</small><h2>Upcoming Tailgates</h2>${cards ? `<div class="events">${cards}</div>` : `<div class="empty"><h3>No upcoming tailgates are currently listed.</h3><p>New dates will appear here. Save this page for your next game day.</p></div>`}</section>
      ${profile.description ? `<section id="host-about" class="about"><small>About the host</small><h2>Meet your host</h2><p>${escapeHtml(profile.description)}</p></section>` : ""}
      ${gallery ? `<section id="host-gallery"><small>The experience</small><h2>Tailgate gallery</h2><div class="gallery">${gallery}</div></section>` : ""}
    </div>
  </main>
  <footer class="site-footer"><div class="site-footer-links"><a href="/">Home</a><a href="/about">About</a><a href="/discover">Discover</a><a href="/contact.html">Contact &amp; Support</a><a href="/privacy-policy.html">Privacy</a><a href="/terms.html">Terms</a></div><p class="site-footer-legal">© TailgateTime</p></footer>
  <script>
    (() => {
      const button = document.getElementById("share-host-page");
      const shareData = ${sharePayload};
      button.addEventListener("click", async () => {
        try {
          if (typeof navigator.share === "function") {
            await navigator.share(shareData);
          } else if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            await navigator.clipboard.writeText(shareData.url);
            button.textContent = "Link copied";
          } else {
            const input = document.createElement("textarea");
            input.value = shareData.url;
            input.style.position = "fixed";
            input.style.opacity = "0";
            document.body.appendChild(input);
            input.select();
            document.execCommand("copy");
            input.remove();
            button.textContent = "Link copied";
          }
        } catch (error) {
          if (!error || error.name !== "AbortError") button.textContent = "Unable to share";
        }
      });
    })();
  </script>
</body>
</html>`;
}

exports.renderHostPage = onRequest({ region: REGION }, async (request, response) => {
  const slug = normalizeSlug(request.path.split("/").filter(Boolean).pop());
  const page = await resolvePage(slug);
  if (!page) {
    response.status(404).set("Cache-Control", "public, max-age=60").send("Host page not found.");
    return;
  }
  if (page.canonicalSlug !== slug) {
    response.redirect(301, hostPageUrl(page.canonicalSlug));
    return;
  }
  response.status(200).set({
    // Host profiles are editable. Browsers must revalidate so a saved/deployed
    // change is not hidden behind an older copy of the page.
    "Cache-Control": "public, max-age=0, s-maxage=60, must-revalidate",
    "Content-Type": "text/html; charset=utf-8",
    "X-Robots-Tag": "index, follow"
  }).send(renderHtml(page));
});

function renderHostSitemapXml(slugs, projectId) {
  const urls = [...new Set(slugs)]
    .filter((slug) => typeof slug === "string" && slug && slug === normalizeSlug(slug))
    .map((slug) => `<url><loc>${escapeHtml(hostPageUrl(slug, projectId))}</loc></url>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`;
}

exports.renderHostSitemap = onRequest({ region: REGION }, async (_request, response) => {
  const profiles = await db.collection("hostProfiles").where("enabled", "==", true).get();
  const slugs = profiles.docs.map((doc) => firstString(doc.data().slug));
  response.status(200).set({
    "Content-Type": "application/xml; charset=utf-8",
    "Cache-Control": "public, max-age=3600, s-maxage=21600"
  }).send(renderHostSitemapXml(slugs));
});

exports.recordPaidTailgateAnalyticsEvent = onCall({ region: REGION }, async (request) => {
  try {
    return await recordPaidTailgateAnalyticsEvent(db, request);
  } catch (error) {
    console.error("paid_tailgate_analytics_record_failed", {
      eventName: request.data?.eventName,
      tailgateId: request.data?.tailgateId,
      code: error?.code || "unknown"
    });
    throw error;
  }
});

exports.getPaidTailgateAnalyticsDashboard = onCall({ region: REGION }, async (request) => {
  try {
    return await getPaidTailgateAnalyticsDashboard(db, request);
  } catch (error) {
    console.error("paid_tailgate_dashboard_failed", {
      uid: request.auth?.uid || null,
      code: error?.code || "unknown"
    });
    throw error;
  }
});

module.exports._test = {
  normalizeSlug,
  publicProfile,
  eventVisibility,
  normalizeEvent,
  eventStart,
  requireAuth,
  hostPageUrl,
  renderHostSitemapXml,
  renderHtml,
  paidTailgateAnalytics: require("./paid-tailgate-analytics")
};

const { defineSecret } = require("firebase-functions/params");
const { validateCoordinates, resolveEventTimeZone } = require("./event-time-zone");
const timeZoneApiKey = defineSecret("GOOGLE_MAPS_TIME_ZONE_API_KEY");

exports.resolveEventTimeZone = onCall(
  { region: REGION, secrets: [timeZoneApiKey], timeoutSeconds: 15, maxInstances: 5 },
  async (request) => {
    if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to look up an event timezone.");
    try {
      validateCoordinates(request.data);
    } catch {
      throw new HttpsError("invalid-argument", "Provide valid event coordinates.");
    }
    try {
      return await resolveEventTimeZone(request.data, timeZoneApiKey.value());
    } catch {
      // Never log the upstream URL: it contains the server API key.
      throw new HttpsError("unavailable", "Timezone lookup is unavailable. Choose the event timezone manually.");
    }
  }
);

Object.assign(exports, require("./event-views").install(db, eventVisibility));

Object.assign(exports, require("./admin-metric-rows").install(db));
