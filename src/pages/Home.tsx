import { responsiveImage } from "../utils/responsiveImage";
import HostFaq from "../components/HostFaq";
import { CustomerStories, ProductScreenshots } from "../components/AuditContent";
import { validTimeZone } from "../utils/eventTimeZone";
import { useEffect, useState } from "react";
import { watchPublicListings } from "../lib/publicListings";
import { Link } from "react-router-dom";
import {
  IconLocation,
  IconCompass,
  IconPayout,
  IconUser
} from "../components/Icons";
import { PublicTopNav } from "../components/PublicTopNav";
import SiteFooter from "../components/SiteFooter";
import { useAuth } from "../hooks/useAuth";
import { functions } from "../lib/firebase";
import {
  formatCurrencyFromCents,
  formatDateTimeRange
} from "../utils/format";
import { publicVisibility } from "../utils/publicVisibility";
import StructuredData from "../components/StructuredData";
import { SITE_ORIGIN } from "../utils/pageMetadata";
import { paidTailgateLink, trackPaidTailgateImpressions } from "../lib/paidTailgateAnalytics";

const IOS_DOWNLOAD_URL =
  "https://apps.apple.com/us/app/tailgatetime/id6748784028";
const ANDROID_DOWNLOAD_URL =
  "https://play.google.com/store/apps/details?id=com.vsventures.TailgateTime";
const BUFFALO_TAILGATES_LISTING_HOST =
  import.meta.env.VITE_FIREBASE_PROJECT_ID === "tailgatetime-prod"
    ? "Buffalo Tailgates"
    : "Vinnie Tranquillo";
const EXPERIENCE_LISTING_HOST = "The Experience Event and Tailgate";
const HOMEPAGE_DISCOVER_EVENT_LIMIT = 8;
const DEFAULT_TAILGATE_LISTING_COVER = "/images/lot-at-sunset.jpg";

type HomepageTailgateListing = {
  id: string;
  name: string;
  hostName?: string;
  visibilityType: "open_free" | "open_paid";
  timeZone?: string;
  startDateTime: Date | null;
  endDateTime: Date | null;
  locationSummary?: string;
  coverImageUrl: string;
  priceLabel: string;
  confirmedCount: number;
};

const buffaloTailgatesImages = [
  {
    src: "/images/bt1.jpg",
    alt: "Buffalo Tailgates fans gathered on game day"
  },
  {
    src: "/images/bt2.jpg",
    alt: "Buffalo Tailgates setup with fans and tents"
  },
  {
    src: "/images/bt3.jpg",
    alt: "Buffalo Tailgates crowd before kickoff"
  },
  {
    src: "/images/bt4.jpg",
    alt: "Buffalo Tailgates community event scene"
  }
];

const experienceTailgateImages = [
  {
    src: "/images/events_experience/img_1.jpeg",
    alt: "The Experience Event & Tailgate community gathered on game day"
  },
  {
    src: "/images/events_experience/img_2.jpeg",
    alt: "Guests playing games at The Experience Event & Tailgate"
  },
  {
    src: "/images/events_experience/img_3.jpeg",
    alt: "The Experience Event & Tailgate hospitality setup"
  }
];

const featuredPartners = [
  {
    id: "buffalo-tailgates",
    name: "Buffalo Tailgates",
    shortName: "Buffalo Tailgates",
    logo: "/images/buffalo_tailgates-logo.png",
    description:
      "Local game-day hosts bringing Bills fans together with easier planning, discovery, and check-in.",
    location: "Buffalo, NY",
    hostQuery: "Buffalo Tailgates",
    images: buffaloTailgatesImages
  },
  {
    id: "the-experience",
    name: "The Experience Event & Tailgate",
    shortName: "The Experience Event & Tailgate",
    logo: "/images/events_experience/logo.png",
    description:
      "Elevated Ohio game-day events bringing fans together with food, entertainment, and memorable tailgate experiences.",
    location: "Columbus, OH",
    hostQuery: EXPERIENCE_LISTING_HOST,
    images: experienceTailgateImages
  }
] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function firstStringFromArray(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  for (const item of value) {
    if (typeof item === "string" && item.trim()) {
      return item.trim();
    }
  }
  return undefined;
}

function coerceNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function normalizeDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const maybeTimestamp = value as { toDate?: () => Date; seconds?: number };
  if (typeof maybeTimestamp.toDate === "function") {
    const parsed = maybeTimestamp.toDate();
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof maybeTimestamp.seconds === "number") {
    const parsed = new Date(maybeTimestamp.seconds * 1000);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  return null;
}

function resolveListingLocation(data: Record<string, unknown>) {
  const location = asRecord(data.location);
  return firstString(
    data.locationSummary,
    data.venueName,
    data.address,
    data.displayAddress,
    data.locationLabel,
    location?.lotName,
    location?.venueName,
    location?.name,
    location?.displayAddress,
    location?.address
  );
}

function resolveListingHostName(data: Record<string, unknown>) {
  const host = asRecord(data.host);
  const hostProfile = asRecord(data.hostProfile);
  return firstString(
    data.hostName,
    data.displayName,
    data.hostDisplayName,
    host?.displayName,
    host?.name,
    hostProfile?.displayName,
    hostProfile?.name
  );
}

function resolveListingCoverImageUrl(data: Record<string, unknown>) {
  const cover = asRecord(data.cover);
  const media = asRecord(data.media);

  return (
    firstString(
      data.coverImageUrl,
      data.coverPhotoUrl,
      data.heroImageUrl,
      data.bannerImageUrl,
      data.imageUrl,
      data.photoURL,
      data.photoUrl,
      cover?.url,
      cover?.imageUrl,
      cover?.downloadUrl,
      cover?.src,
      media?.coverImageUrl,
      media?.imageUrl,
      firstStringFromArray(data.coverImageUrls),
      firstStringFromArray(cover?.imageUrls),
      firstStringFromArray(media?.coverImageUrls),
      firstStringFromArray(media?.imageUrls)
    ) ?? DEFAULT_TAILGATE_LISTING_COVER
  );
}

function toHomepageTailgateListing(
  id: string,
  data: Record<string, unknown>
): HomepageTailgateListing | null {
  const visibilityType = publicVisibility(data);
  if (visibilityType !== "open_free" && visibilityType !== "open_paid") return null;

  const startDateTime =
    normalizeDate(data.dateTime) ??
    normalizeDate(data.startDateTime) ??
    normalizeDate(data.startAt) ??
    normalizeDate(data.eventDateTime) ??
    normalizeDate(data.eventDate) ??
    normalizeDate(data.startsAt);
  const endDateTime =
    normalizeDate(data.endDateTime) ??
    normalizeDate(data.endAt) ??
    normalizeDate(data.eventEndAt) ??
    normalizeDate(data.tailgateEndAt);
  const eventTime = startDateTime?.getTime() ?? 0;
  if (!startDateTime || Number.isNaN(eventTime) || eventTime < Date.now()) return null;

  const ticketPriceCents =
    coerceNumber(data.ticketPriceCents) ??
    coerceNumber(data.priceCents) ??
    coerceNumber(data.ticketPrice);
  const confirmedCount = Math.max(
    0,
    Math.floor(
      coerceNumber(data.confirmedPaidCount) ??
        coerceNumber(data.ticketsSold) ??
        coerceNumber(data.rsvpsConfirmed) ??
        coerceNumber(data.confirmedCount) ??
        0
    )
  );

  return {
    id,
    name: firstString(data.eventName, data.name, data.title) ?? "Untitled Tailgate",
    hostName: resolveListingHostName(data),
    visibilityType,
    startDateTime,
    endDateTime,
    timeZone: validTimeZone(data.timeZone),
    locationSummary: resolveListingLocation(data),
    coverImageUrl: resolveListingCoverImageUrl(data),
    priceLabel:
      visibilityType === "open_paid"
        ? ticketPriceCents
          ? formatCurrencyFromCents(ticketPriceCents)
          : "Paid"
        : "Free",
    confirmedCount
  };
}

function isBuffaloTailgatesPartnerListing(listing: HomepageTailgateListing) {
  return listing.hostName?.toLowerCase() === BUFFALO_TAILGATES_LISTING_HOST.toLowerCase();
}

function isExperiencePartnerListing(listing: HomepageTailgateListing) {
  return listing.hostName?.toLowerCase() === EXPERIENCE_LISTING_HOST.toLowerCase();
}

export default function Home() {
  const { user } = useAuth();
  const [activePartnerImage, setActivePartnerImage] = useState(0);
  const [activePartnerIndex, setActivePartnerIndex] = useState(0);
  const [liveListingCount, setLiveListingCount] = useState(0);
  const [upcomingTailgateListings, setUpcomingTailgateListings] = useState<
    HomepageTailgateListing[]
  >([]);
  const [buffaloListings, setBuffaloListings] = useState<HomepageTailgateListing[]>([]);
  const [experienceListings, setExperienceListings] = useState<HomepageTailgateListing[]>([]);
  const [openListingsLoading, setOpenListingsLoading] = useState(true);
  const [openListingsError, setOpenListingsError] = useState<string | null>(null);

  useEffect(() => {
    if (!functions) {
      setUpcomingTailgateListings([]);
      setBuffaloListings([]);
      setExperienceListings([]);
      setOpenListingsLoading(false);
      setOpenListingsError(null);
      return;
    }

    setOpenListingsLoading(true);
    setOpenListingsError(null);

    return watchPublicListings(
      (events) => {
        const listings = events
          .map((event) => toHomepageTailgateListing(event.id, event))
          .filter((item): item is HomepageTailgateListing => Boolean(item))
          .sort((a, b) => {
            const aTime = a.startDateTime?.getTime() ?? Number.POSITIVE_INFINITY;
            const bTime = b.startDateTime?.getTime() ?? Number.POSITIVE_INFINITY;
            return aTime - bTime;
          });

        setLiveListingCount(listings.length);
        setUpcomingTailgateListings(listings.slice(0, HOMEPAGE_DISCOVER_EVENT_LIMIT));
        setBuffaloListings(listings.filter(isBuffaloTailgatesPartnerListing));
        setExperienceListings(listings.filter(isExperiencePartnerListing));
        setOpenListingsLoading(false);
        setOpenListingsError(null);
      },
      (error) => {
        console.error("Failed to load homepage tailgate listings", error);
        setLiveListingCount(0);
        setUpcomingTailgateListings([]);
        setBuffaloListings([]);
        setExperienceListings([]);
        setOpenListingsLoading(false);
        setOpenListingsError("Upcoming tailgates are not available right now.");
      }
    );
  }, []);

  const activePartner = featuredPartners[activePartnerIndex];
  const activePartnerListings = activePartner.id === "buffalo-tailgates" ? buffaloListings : experienceListings;
  const photo = activePartner.images[activePartnerImage];
  const createLink = user ? "/tailgates/new" : "/login?mode=signup";

  useEffect(() => {
    trackPaidTailgateImpressions(upcomingTailgateListings, "discover");
    trackPaidTailgateImpressions(activePartnerListings, "host_page");
  }, [activePartnerListings, upcomingTailgateListings]);

  return (
    <>
      <StructuredData data={{
        "@graph": [
          {
            "@type": "Organization", "@id": SITE_ORIGIN + "/#organization",
            name: "TailgateTime", url: SITE_ORIGIN + "/", logo: SITE_ORIGIN + "/images/pennant.svg"
          },
          {
            "@type": "WebSite", name: "TailgateTime", url: SITE_ORIGIN + "/",
            publisher: { "@id": SITE_ORIGIN + "/#organization" }
          }
        ]
      }} />
      <PublicTopNav />
      <main className="game-home">
        <section className="game-lead">
          <div className="game-intro">
            <h1>Game day <span>starts here.</span></h1>
            <p>Use TailgateTime to invite friends, track RSVPs and sell tailgate tickets. Looking for a spot? Find free and ticketed tailgates near the stadium.</p>
            <div className="lead-actions">
              <Link to={createLink} className="gd-link gold">
                <svg width="19" height="19" viewBox="0 0 20 20" stroke="currentColor" strokeLinecap="round" strokeWidth="2" aria-hidden><path d="M10 3v14M3 10h14"/></svg>
                Plan your tailgate
              </Link>
              <Link to="/discover" className="gd-link soft"><IconCompass />Explore tailgates</Link>
            </div>
            <div className="homepage-cta-row game-stores">
              <a href={IOS_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                <img src="/screenshots/app-store-badge.svg" alt="Download on the App Store" />
              </a>
              <a href={ANDROID_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                <img src="/screenshots/google-play-badge.png" alt="Get it on Google Play" />
              </a>
            </div>
          </div>
          <figure className="game-sample" aria-label="Example of a host’s guest list">
            <img src="/images/lot-at-sunset.jpg" alt="A football and a scarf on a truck bed outside the stadium at sunset" />
            <figcaption>
              <div className="sample-caption">
                <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden><path d="M3 2h1v1c6-4 8 3 14 0v9c-6 3-8-4-13 0v6H3z"/></svg>
                Hosting
              </div>
              <strong>North Lot Cookout</strong>
              <p><IconLocation size={16} /> North Lot · Gate 3</p>
              <dl>{[["Going", 7], ["Maybe", 1], ["No reply", 2]].map(([label, count]) => (
                <div key={label}><dt>{label}</dt><dd>{count}</dd></div>
              ))}</dl>
            </figcaption>
          </figure>
        </section>

        <section className="game-ways">
          <h2>Who’s coming?</h2>
          <div>
            <Link to={createLink}>
              <IconUser /><h3>Invite only</h3>
              <p>Share a private link with friends and see who’s bringing a plus-one.</p>
            </Link>
            <Link to="/discover">
              <IconCompass /><h3>Open &amp; free</h3>
              <p>Welcome new fans to your lot or find a free tailgate near the game.</p>
            </Link>
            <Link to="/pricing">
              <IconPayout /><h3>Ticketed</h3>
              <p>Set your price, check guests in, and track payouts. See how fees work.</p>
            </Link>
          </div>
        </section>

        {upcomingTailgateListings.length > 0 && (
          <section className="game-upcoming">
            <h2>Coming up</h2>
            <div>{upcomingTailgateListings.map(listing => (
              <Link key={listing.id} to={paidTailgateLink(listing.id, "discover")}>
                <img src={listing.coverImageUrl} {...responsiveImage(listing.coverImageUrl)} alt="" loading="lazy" />
                <strong>{listing.name}</strong>
                <span>{formatDateTimeRange(listing.startDateTime, listing.endDateTime, listing.timeZone)}</span>
                <span>{listing.locationSummary ?? "Location coming soon"}</span>
                <b>{listing.priceLabel}</b>
              </Link>
            ))}</div>
            <Link to="/discover">See {liveListingCount} upcoming {liveListingCount === 1 ? "tailgate" : "tailgates"} →</Link>
          </section>
        )}

        <section className="game-communities">
          <h2>Meet the hosts</h2>
          {import.meta.env.SSR ? (
            <p><Link to="/customers">Meet Buffalo Tailgates and The Experience Event &amp; Tailgate</Link></p>
          ) : <div className="community-options" role="group" aria-label="Featured communities">
            {featuredPartners.map((partner, index) => (
              <button key={partner.id} type="button" aria-pressed={activePartnerIndex === index}
                onClick={() => { setActivePartnerIndex(index); setActivePartnerImage(0); }}>
                <img src={partner.logo} alt="" loading="lazy" />{partner.shortName}
              </button>
            ))}
          </div>}
          <article>
            <div className="community-gallery">
              <img src={photo.src} {...responsiveImage(photo.src)} alt={photo.alt} loading="lazy" />
              {!import.meta.env.SSR && <div>
                <button type="button" aria-label="Previous photo" onClick={() => setActivePartnerImage((activePartnerImage + activePartner.images.length - 1) % activePartner.images.length)}>‹</button>
                <span aria-live="polite">{activePartnerImage + 1} / {activePartner.images.length}</span>
                <button type="button" aria-label="Next photo" onClick={() => setActivePartnerImage((activePartnerImage + 1) % activePartner.images.length)}>›</button>
              </div>}
            </div>
            <div className="community-description">
              <b>{activePartner.location}</b>
              <h3>{activePartner.name}</h3>
              <p>{activePartner.description}</p>
              {openListingsLoading ? null : openListingsError ? <p>{openListingsError}</p> :
                activePartnerListings.map(listing => (
                  <Link key={listing.id} to={paidTailgateLink(listing.id, "host_page")}>
                    {listing.name} · {listing.priceLabel}
                    <small>{formatDateTimeRange(listing.startDateTime, listing.endDateTime, listing.timeZone)} · {listing.confirmedCount} going</small>
                  </Link>
                ))}
              <Link className="gd-link soft" to={`/discover?host=${encodeURIComponent(activePartner.hostQuery)}`}>Find their tailgates →</Link>
            </div>
          </article>
        </section>
        <ProductScreenshots />
        <CustomerStories />
        <HostFaq />
      </main>
      <SiteFooter />
    </>
  );
}
