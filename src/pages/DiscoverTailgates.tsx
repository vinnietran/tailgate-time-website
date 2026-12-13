import { formatDateTime, formatDateTimeRange } from "../utils/format";
import { validTimeZone } from "../utils/eventTimeZone";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { getBlob, getDownloadURL, ref } from "firebase/storage";
import { Link, useLocation, useNavigate } from "react-router-dom";
import AppShell from "../components/AppShell";
import { publicVisibility } from "../utils/publicVisibility";
import { FavoritesSheet, useFavorites, words, type Favorites } from "../features/discover/Favorites";
import { FilterSheet, defaults, matchesFilters, type Filters } from "../features/discover/Filters";
import { HostProfile, initials } from "../features/discover/HostProfile";
import { FindIcon } from "../features/discover/Sheet";
import { IconCompass, IconLocation, IconSpark } from "../components/Icons";
import { PublicTopNav } from "../components/PublicTopNav";
import SiteFooter from "../components/SiteFooter";
import { mockTailgates } from "../data/mockTailgates";
import {
  getActiveEventTicketTypes,
  summarizeTicketPricing
} from "../features/ticketing/ticketTypes";
import { useAuth } from "../hooks/useAuth";
import { usePlacesAutocomplete } from "../hooks/usePlacesAutocomplete";
import { db, storage as firebaseStorage } from "../lib/firebase";
import { loadGoogleMapsSdk } from "../lib/googleMapsSdk";
import { buildEventSizeSummary, formatTicketPricingLabel } from "../utils/tailgate";
import { resolveLocationLabel } from "../utils/location";
import {
  paidTailgateLink,
  trackPaidTailgateImpressions
} from "../lib/paidTailgateAnalytics";

type ViewMode = "list" | "map";
type MapPanelMode = "results" | "details";
type Scope = "Explore" | "For you" | "Saved";

type LatLng = {
  lat: number;
  lng: number;
};

type DiscoverTailgateRecord = {
  id: string;
  eventName: string;
  hostName?: string;
  hostId?: string;
  teamName?: string;
  stadiumName?: string;
  timeZone?: string;
  startDateTime: Date | null;
  endDateTime?: Date | null;
  visibilityType: "open_free" | "open_paid";
  coverImageUrl: string;
  description?: string;
  locationSummary?: string;
  coords?: LatLng | null;
  priceCents?: number;
  capacity?: number | null;
  ticketSalesCloseAt?: Date | null;
  currency: string;
  confirmedAttendanceCount: number;
  eventSizeSummary: string;
  priceLabel: string;
  isSoldOut: boolean;
};

type DiscoverTailgate = DiscoverTailgateRecord & {
  distanceMiles?: number;
  distanceLabel?: string;
  reason?: string;
};

const DEFAULT_RADIUS_MILES = 50;
const EARTH_RADIUS_MILES = 3958.8;
const DAY_IN_MS = 24 * 60 * 60 * 1000;
const MAPS_API_KEY = !db ? "" : (
  import.meta.env.MAPS_API_KEY ??
  import.meta.env.VITE_MAPS_API_KEY ??
  ""
).trim();
const DEFAULT_TAILGATE_COVER_IMAGE = "/images/discover-community.jpg";
const MAX_DISCOVER_LOCATION_LABEL_LENGTH = 160;
const MAX_DISCOVER_HOST_QUERY_LENGTH = 120;

const MOCK_COORDS: LatLng[] = [
  { lat: 40.4453, lng: -80.0155 },
  { lat: 40.4431, lng: -79.9975 },
  { lat: 40.437, lng: -80.0012 },
  { lat: 40.4512, lng: -79.9872 }
];

type DiscoverUrlLocation = {
  coords: LatLng;
  label: string;
};

function parseDiscoverUrlLocation(search: string): DiscoverUrlLocation | null {
  const params = new URLSearchParams(search);
  if (!params.has("lat") || !params.has("lng")) {
    return null;
  }

  const rawLat = params.get("lat")?.trim() ?? "";
  const rawLng = params.get("lng")?.trim() ?? "";
  if (!rawLat || !rawLng) {
    return null;
  }

  const lat = Number(rawLat);
  const lng = Number(rawLng);

  if (
    !Number.isFinite(lat) ||
    lat < -90 ||
    lat > 90 ||
    !Number.isFinite(lng) ||
    lng < -180 ||
    lng > 180
  ) {
    return null;
  }

  const requestedLabel = (params.get("location") ?? "").trim();
  const label = requestedLabel
    ? requestedLabel.slice(0, MAX_DISCOVER_LOCATION_LABEL_LENGTH)
    : `${lat.toFixed(4)}, ${lng.toFixed(4)}`;

  return {
    coords: { lat, lng },
    label
  };
}

function parseDiscoverUrlHost(search: string) {
  const params = new URLSearchParams(search);
  return (params.get("host") ?? "").trim().slice(0, MAX_DISCOVER_HOST_QUERY_LENGTH);
}

function formatDiscoverCoordinate(value: number) {
  return Number(value.toFixed(6)).toString();
}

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

function countAnonymousPlusGuests(
  attendee: Record<string, unknown> | null
): number {
  if (!attendee) return 0;

  const candidates = [
    attendee.plusGuestsAnonymousCount,
    attendee.additionalGuestCount,
    attendee.plusGuestsNoContactCount,
    attendee.anonymousGuestCount
  ];

  for (const value of candidates) {
    const numeric = coerceNumber(value);
    if (typeof numeric === "number") {
      return Math.max(0, Math.floor(numeric));
    }
  }

  return 0;
}

function normalizeDiscoverAttendeeStatus(value: unknown) {
  const normalized = (firstString(value) ?? "").trim().toLowerCase();

  if (
    normalized === "attending" ||
    normalized === "going" ||
    normalized === "accepted" ||
    normalized === "confirmed"
  ) {
    return "Attending";
  }

  if (
    normalized === "not attending" ||
    normalized === "declined" ||
    normalized === "not going"
  ) {
    return "Not Attending";
  }

  if (normalized === "host") {
    return "Host";
  }

  return "Pending";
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

function resolveLocationSummary(data: Record<string, unknown>) {
  const combined = resolveLocationLabel(data.location);
  if (combined) return combined;

  const direct = firstString(
    data.locationSummary,
    data.location,
    data.venueName,
    data.address,
    data.displayAddress,
    data.locationLabel
  );
  if (direct) return direct;

  const location = asRecord(data.location);
  if (!location) return undefined;

  return firstString(
    location.label,
    location.displayAddress,
    location.address,
    location.formattedAddress,
    location.formatted,
    location.description,
    location.text,
    location.name,
    location.mainText,
    location.shortAddress,
    location.secondaryText,
    location.lotName,
    location.venueName
  );
}

function resolveHostName(data: Record<string, unknown>) {
  const host = asRecord(data.host);
  const hostProfile = asRecord(data.hostProfile);
  return firstString(
    data.hostName,
    data.hostDisplayName,
    data.displayName,
    data.hostDisplayNameSnapshot,
    host?.displayName,
    host?.name,
    hostProfile?.displayName,
    hostProfile?.name
  );
}

function resolveDescription(data: Record<string, unknown>) {
  return firstString(
    data.description,
    data.eventDescription,
    data.summary,
    data.details,
    data.about
  );
}

function resolveCoverImageUrl(data: Record<string, unknown>) {
  const cover = asRecord(data.cover);
  const media = asRecord(data.media);

  return firstString(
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
  );
}

function isHttpUrl(value: string) {
  return /^https?:\/\//i.test(value);
}

function inferMimeTypeFromValue(value: string) {
  const lower = value.toLowerCase();
  if (lower.includes(".png")) return "image/png";
  if (lower.includes(".webp")) return "image/webp";
  if (lower.includes(".gif")) return "image/gif";
  if (lower.includes(".heic")) return "image/heic";
  return "image/jpeg";
}

function toInlineImageUrl(urlValue: string) {
  if (!isHttpUrl(urlValue)) return urlValue;

  try {
    const parsed = new URL(urlValue);
    const isFirebaseStorageHost =
      parsed.hostname === "firebasestorage.googleapis.com" ||
      parsed.hostname === "storage.googleapis.com";
    if (!isFirebaseStorageHost) return urlValue;

    if (!parsed.searchParams.has("alt")) {
      parsed.searchParams.set("alt", "media");
    }
    if (!parsed.searchParams.has("response-content-disposition")) {
      parsed.searchParams.set("response-content-disposition", "inline");
    }
    if (!parsed.searchParams.has("response-content-type")) {
      parsed.searchParams.set("response-content-type", inferMimeTypeFromValue(urlValue));
    }

    return parsed.toString();
  } catch {
    return urlValue;
  }
}

function extractStoragePathFromValue(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (!isHttpUrl(trimmed)) {
    return trimmed.replace(/^\/+/, "");
  }

  try {
    const parsed = new URL(trimmed);
    const oSegmentMatch = parsed.pathname.match(/\/o\/(.+)$/);
    if (oSegmentMatch?.[1]) {
      return decodeURIComponent(oSegmentMatch[1]);
    }

    if (parsed.hostname === "storage.googleapis.com") {
      const segments = parsed.pathname.split("/").filter(Boolean);
      if (segments.length >= 2) {
        return decodeURIComponent(segments.slice(1).join("/"));
      }
    }
  } catch {
    return null;
  }

  return null;
}

function resolveLocationCoords(
  locationRaw: unknown,
  locationCoordsRaw: unknown
): { lat: number; lng: number } | null {
  const location = asRecord(locationRaw);
  const locationCoords = asRecord(locationCoordsRaw);
  const pin = asRecord(location?.pin);

  const lat =
    coerceNumber(pin?.lat) ??
    coerceNumber(location?.lat) ??
    coerceNumber(locationCoords?.lat);
  const lng =
    coerceNumber(pin?.lng) ??
    coerceNumber(location?.lng) ??
    coerceNumber(locationCoords?.lng);

  if (typeof lat === "number" && typeof lng === "number") {
    return { lat, lng };
  }

  return null;
}

function resolveTicketSalesCloseAt(
  data: Record<string, unknown>,
  startDateTime: Date | null
): Date | null {
  const daysBefore =
    coerceNumber(data.ticketSalesCloseDaysBefore) ?? coerceNumber(data.ticketSalesCutoffDays);
  if (typeof daysBefore === "number" && startDateTime) {
    return new Date(startDateTime.getTime() - Math.max(0, daysBefore) * DAY_IN_MS);
  }

  const direct =
    normalizeDate(data.ticketSalesCloseAt) ??
    normalizeDate(data.ticketSalesCutoffAt) ??
    normalizeDate(data.salesCloseAt);
  if (direct) return direct;
  return null;
}

function countConfirmedDiscoverAttendees(
  data: Record<string, unknown>,
  hostId: string
) {
  const attendees = Array.isArray(data.attendees) ? data.attendees : [];
  const seen = new Set<string>();

  return attendees.reduce((sum, entry, index) => {
    const attendee = asRecord(entry);
    if (!attendee) return sum;

    const attendeeId =
      firstString(attendee.id, attendee.token) ??
      `${firstString(attendee.userId, attendee.uid) ?? "guest"}-${index}`;
    if (seen.has(attendeeId)) {
      return sum;
    }
    seen.add(attendeeId);

    const isAdditionalGuestInvite = attendee.isAdditionalGuestInvite === true;
    const userId = firstString(attendee.userId, attendee.uid, attendee.id);
    const hasContactInfo =
      (firstString(attendee.displayName, attendee.name, attendee.phone, attendee.email)?.length ??
        0) > 0;

    let status = normalizeDiscoverAttendeeStatus(attendee.status);
    if (isAdditionalGuestInvite && hasContactInfo && status !== "Not Attending") {
      status = "Attending";
    }
    if (userId && userId === hostId && !isAdditionalGuestInvite) {
      status = "Host";
    }
    if (status !== "Attending") {
      return sum;
    }

    return sum + 1 + countAnonymousPlusGuests(attendee);
  }, 0);
}

function resolveConfirmedAttendanceCount(
  data: Record<string, unknown>,
  visibilityType: "open_free" | "open_paid"
) {
  if (visibilityType === "open_paid") {
    return Math.max(
      0,
      Math.floor(
        coerceNumber(data.confirmedPaidCount) ??
          coerceNumber(data.ticketsSold) ??
          coerceNumber(data.rsvpsConfirmed) ??
          0
      )
    );
  }

  const attendeeHeadcount = countConfirmedDiscoverAttendees(
    data,
    firstString(data.hostId, data.hostUserId, data.ownerId) ?? ""
  );
  if (attendeeHeadcount > 0) {
    return attendeeHeadcount;
  }

  return Math.max(
    0,
    Math.floor(
      coerceNumber(data.rsvpsConfirmed) ??
        coerceNumber(data.confirmedCount) ??
        coerceNumber(data.rsvpConfirmedCount) ??
        coerceNumber(data.attendeeCount) ??
        0
    )
  );
}

function resolveCapacity(value: unknown): number | null {
  const capacity = coerceNumber(value);
  if (typeof capacity !== "number" || capacity <= 0) {
    return null;
  }

  return Math.floor(capacity);
}

function toDiscoverTailgateRecord(
  id: string,
  data: Record<string, unknown>
): DiscoverTailgateRecord | null {
  const visibilityType = publicVisibility(data);
  if (!visibilityType) return null;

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

  const priceCents =
    coerceNumber(data.ticketPriceCents) ??
    coerceNumber(data.priceCents) ??
    coerceNumber(data.ticketPrice);
  const ticketTypes = getActiveEventTicketTypes({
    visibilityType,
    eventId: id,
    priceCents,
    currency: firstString(data.currency, data.ticketCurrency) ?? "USD",
    capacity: data.capacity,
    ticketTypes: data.ticketTypes
  });
  const pricingSummary = summarizeTicketPricing(ticketTypes, priceCents);
  const priceLabel =
    visibilityType === "open_paid"
      ? formatTicketPricingLabel(pricingSummary, ticketTypes.length > 1 ? "from" : "single") ??
        "Paid"
      : "Free";
  const ticketSalesCloseAt = resolveTicketSalesCloseAt(data, startDateTime);
  const confirmedAttendanceCount = resolveConfirmedAttendanceCount(data, visibilityType);
  const capacity = resolveCapacity(data.capacity);
  const isSoldOut = capacity !== null && confirmedAttendanceCount >= capacity;

  return {
    id,
    eventName: firstString(data.eventName, data.name, data.title) ?? "Untitled Tailgate",
    hostName: resolveHostName(data),
    hostId: firstString(data.hostId, data.hostUserId, data.createdByUid, data.ownerId),
    teamName: data.teamName !== undefined ? firstString(data.teamName) :
      firstString(data.team, firstStringFromArray(data.teams), firstStringFromArray(data.teamNames),
        data.teamLabel, data.teamsLabel, data.matchup, data.matchUp, data.homeTeam, data.awayTeam),
    stadiumName: data.stadiumName !== undefined ? firstString(data.stadiumName) :
      firstString(data.stadium, data.venueName, data.venue),
    startDateTime,
    endDateTime,
    timeZone: validTimeZone(data.timeZone),
    visibilityType,
    coverImageUrl: resolveCoverImageUrl(data) ?? DEFAULT_TAILGATE_COVER_IMAGE,
    description: resolveDescription(data),
    locationSummary: resolveLocationSummary(data),
    coords: resolveLocationCoords(data.location, data.locationCoords),
    priceCents,
    capacity,
    ticketSalesCloseAt,
    currency: firstString(data.currency, data.ticketCurrency) ?? "USD",
    confirmedAttendanceCount,
    priceLabel,
    isSoldOut,
    eventSizeSummary: buildEventSizeSummary({
      visibilityType,
      confirmedCount: confirmedAttendanceCount,
      capacity,
      ticketPriceCents: priceCents,
      ticketTypes
    })
  };
}

function fromMockTailgates(): DiscoverTailgateRecord[] {
  const nowTime = Date.now();

  return mockTailgates
    .filter((item) => {
      if (item.visibilityType !== "open_free" && item.visibilityType !== "open_paid") {
        return false;
      }
      const status = (item.status ?? "").toLowerCase();
      if (status === "cancelled" || status === "canceled") {
        return false;
      }
      return item.startDateTime.getTime() >= nowTime;
    })
    .map((item, index): DiscoverTailgateRecord => {
      const mockData = asRecord(item) ?? {};
      const visibilityType: DiscoverTailgateRecord["visibilityType"] =
        item.visibilityType === "open_paid" ? "open_paid" : "open_free";
      const confirmedAttendanceCount =
        item.visibilityType === "open_paid"
          ? item.ticketsSold ?? item.rsvpsConfirmed ?? 0
          : item.rsvpsConfirmed ?? 0;
      const ticketTypes = getActiveEventTicketTypes({
        visibilityType,
        eventId: item.id,
        priceCents: item.ticketPriceCents,
        currency: item.currency ?? "USD",
        capacity: item.capacity,
        ticketTypes: item.ticketTypes
      });
      const pricingSummary = summarizeTicketPricing(ticketTypes, item.ticketPriceCents);
      const priceLabel =
        visibilityType === "open_paid"
          ? formatTicketPricingLabel(pricingSummary, ticketTypes.length > 1 ? "from" : "single") ??
            "Paid"
          : "Free";
      const capacity = resolveCapacity(item.capacity);
      const isSoldOut = capacity !== null && confirmedAttendanceCount >= capacity;
      return {
        id: item.id,
        eventName: item.name,
        hostName: resolveHostName(mockData) ?? "Demo Host",
        hostId: item.hostUserId,
        teamName: item.id === "tg-002" ? "Panthers" : "Steelers",
        stadiumName: "Acrisure Stadium",
        timeZone: item.timeZone,
        startDateTime: item.startDateTime,
        visibilityType,
        coverImageUrl: item.coverImageUrl ?? (item.id === "tg-001"
          ? "/images/events_experience/img_3-960.jpeg"
          : item.id === "tg-004" ? "/images/lot-at-sunset.jpg" : DEFAULT_TAILGATE_COVER_IMAGE),
        locationSummary: item.locationSummary,
        coords: MOCK_COORDS[index % MOCK_COORDS.length],
        priceCents: item.ticketPriceCents,
        capacity,
        currency: "USD",
        confirmedAttendanceCount,
        priceLabel,
        isSoldOut,
        eventSizeSummary: buildEventSizeSummary({
          visibilityType,
          confirmedCount: confirmedAttendanceCount,
          capacity,
          ticketPriceCents: item.ticketPriceCents,
          ticketTypes
        })
      };
    });
}

function toRadians(value: number) {
  return (value * Math.PI) / 180;
}

function haversineMiles(a: LatLng, b: LatLng) {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLng = Math.sin(dLng / 2);

  const h =
    sinHalfLat * sinHalfLat +
    Math.cos(lat1) * Math.cos(lat2) * sinHalfLng * sinHalfLng;

  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.sqrt(h));
}

function formatDistance(miles: number) {
  if (miles < 1) return "<1 mi";
  if (miles < 10) return `${miles.toFixed(1)} mi`;
  return `${Math.round(miles)} mi`;
}

function formatTicketSalesCountdown(item: DiscoverTailgate): string | null {
  if (item.visibilityType !== "open_paid" || !item.ticketSalesCloseAt) return null;

  const cutoffTime = item.ticketSalesCloseAt.getTime();
  if (Number.isNaN(cutoffTime)) return null;

  const msLeft = cutoffTime - Date.now();
  if (msLeft <= 0) return "SALES CLOSED";

  const daysLeft = Math.ceil(msLeft / DAY_IN_MS);
  return `${daysLeft} ${daysLeft === 1 ? "day" : "days"} left to buy`;
}

function availability(item: DiscoverTailgateRecord) {
  if (item.isSoldOut) return "Sold out";
  if (item.visibilityType === "open_free") return "Open RSVP";
  return item.capacity == null ? "Tickets" : (item.capacity - item.confirmedAttendanceCount) + " left";
}

function markerImage(item: DiscoverTailgateRecord, selected: boolean) {
  const fill = selected ? "#ffcc62" : item.isSoldOut ? "#ffffff" :
    item.visibilityType === "open_free" ? "#006b60" : "#0b2b3d";
  const ink = selected ? "#0b2b3d" : item.isSoldOut ? "#a11f31" : "#ffffff";
  const price = item.priceLabel.replace(" per person", "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="106" height="60">
    <path fill="${fill}" stroke="white" stroke-width="2" d="M14 2h78q12 0 12 12v23q0 12-12 12H61l-8 8-8-8H14Q2 49 2 37V14Q2 2 14 2Z"/>
    <g font-family="sans-serif" fill="${ink}" text-anchor="middle">
      <text x="53" y="23" font-weight="bold" font-size="14">${price}</text>
      <text x="53" y="39" font-size="12">${availability(item)}</text>
    </g></svg>`;
  return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
}

function preferenceMatch(item: DiscoverTailgateRecord, favorites: Favorites) {
  const contains = (value: string, name: string) => (" " + value + " ").includes(" " + words(name) + " ");
  const locations = [item.stadiumName, item.locationSummary].map(words);
  const fields = [words(item.teamName), words(item.eventName), words(item.description), ...locations];
  const team = favorites.teams.find(name => fields.some(field => contains(field, name)));
  if (team) return team;
  const {coords} = item;
  return favorites.places.find(place => coords
    ? haversineMiles(coords, place) <= 25
    : locations.some(field => contains(field, place.label.split(",")[0])))?.label;
}

function isDefaultTailgateCoverImage(url: string) {
  return url === DEFAULT_TAILGATE_COVER_IMAGE;
}

function DiscoverGoogleMap({
  mapsApiKey,
  center,
  pins,
  selectedId,
  onSelect
}: {
  mapsApiKey: string;
  center: LatLng | null;
  pins: Array<DiscoverTailgate & { coords: LatLng }>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const mapsRef = useRef<any>(null);
  const markersRef = useRef<Array<any>>([]);
  const [mapState, setMapState] = useState<"loading" | "ready" | "error">(
    "loading"
  );

  useEffect(() => {
    let active = true;

    setMapState("loading");
    loadGoogleMapsSdk(mapsApiKey)
      .then((mapsSdk) => {
        if (!active) return;
        mapsRef.current = mapsSdk;
        setMapState("ready");
      })
      .catch((err) => {
        console.error("Failed to initialize Google Maps", err);
        if (!active) return;
        setMapState("error");
      });

    return () => {
      active = false;
    };
  }, [mapsApiKey]);

  useEffect(() => {
    if (mapState !== "ready" || !mapContainerRef.current) return;
    if (mapRef.current) return;

    const maps = mapsRef.current;
    if (!maps) return;

    const startCenter = center ?? pins[0]?.coords ?? { lat: 40.4453, lng: -80.0155 };

    mapRef.current = new maps.Map(mapContainerRef.current, {
      center: startCenter,
      zoom: 12,
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: false,
      clickableIcons: false
    });

    mapRef.current.addListener("click", () => {
      onSelect(null);
    });
  }, [center, mapState, onSelect, pins]);

  useEffect(() => {
    if (mapState !== "ready" || !mapRef.current) return;
    const maps = mapsRef.current;
    if (!maps) return;

    markersRef.current.forEach((marker) => marker.setMap(null));
    markersRef.current = [];

    pins.forEach((item) => {
      const selected = item.id === selectedId;
      const marker = new maps.Marker({
        map: mapRef.current,
        position: item.coords,
        title: [item.eventName, item.priceLabel, availability(item)].join(" · "),
        zIndex: selected ? 100 : 10,
        icon: {
          url: markerImage(item, selected),
          anchor: new maps.Point(53, 57)
        }
      });

      marker.addListener("click", () => onSelect(item.id));
      markersRef.current.push(marker);
    });

    if (pins.length === 0) {
      if (center) {
        mapRef.current.setCenter(center);
        mapRef.current.setZoom(11);
      }
      return;
    }

    const selected = pins.find((item) => item.id === selectedId);
    if (selected) {
      mapRef.current.panTo(selected.coords);
      if ((mapRef.current.getZoom() ?? 0) < 14) {
        mapRef.current.setZoom(17);
      }
      return;
    }

    const bounds = new maps.LatLngBounds();
    pins.forEach((item) => bounds.extend(item.coords));
    if (center) bounds.extend(center);

    mapRef.current.fitBounds(bounds);
    maps.event.addListenerOnce(mapRef.current, "idle", () => {
      if ((mapRef.current?.getZoom?.() ?? 0) > 13) {
        mapRef.current.setZoom(13);
      }
    });
  }, [center, mapState, onSelect, pins, selectedId]);

  useEffect(() => {
    return () => {
      markersRef.current.forEach((marker) => marker.setMap(null));
      markersRef.current = [];
    };
  }, []);

  if (mapState === "error") {
    return (
      <div className="discover-map-empty-overlay">
        <div className="discover-empty-state">
          <p className="discover-empty-title">Map could not load.</p>
          <p className="discover-empty-subtitle">
            Switch to List to browse all tailgates.
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="discover-google-map" ref={mapContainerRef} />
      {mapState === "loading" ? (
        <div className="discover-map-loading">Loading map…</div>
      ) : null}
    </>
  );
}

async function geocodeLocationQuery(
  query: string,
  mapsApiKey?: string
): Promise<{ lat: number; lng: number; label: string } | null> {
  if (!db && /^(pittsburgh(,? pa)?|152\d\d)$/i.test(query)) {
    return { ...MOCK_COORDS[0], label: "Pittsburgh, PA" };
  }
  const key = (mapsApiKey ?? "").trim();
  if (!key) return null;
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("address", query);
  url.searchParams.set("key", key);

  const response = await fetch(url.toString(), {
    headers: {
      Accept: "application/json"
    }
  });

  if (!response.ok) return null;

  const payload = (await response.json()) as {
    status?: string;
    results?: Array<{
      formatted_address?: string;
      geometry?: { location?: { lat?: number; lng?: number } };
    }>;
  };

  if (payload.status !== "OK") return null;
  const first = payload.results?.[0];
  const lat = first?.geometry?.location?.lat;
  const lng = first?.geometry?.location?.lng;
  if (
    typeof lat !== "number" ||
    !Number.isFinite(lat) ||
    typeof lng !== "number" ||
    !Number.isFinite(lng)
  ) {
    return null;
  }

  return {
    lat,
    lng,
    label: first?.formatted_address ?? query
  };
}

function requestBrowserLocation(): Promise<LatLng | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve(null);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        resolve({
          lat: position.coords.latitude,
          lng: position.coords.longitude
        });
      },
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });
}

export default function DiscoverTailgates() {
  const { user } = useAuth();
  const storageKey = "tailgatetime.discover.v1." + (user ? "user." + user.uid : "guest");
  return <Discover key={storageKey} storageKey={storageKey} />;
}

function Discover({storageKey}: {storageKey: string}) {
  const { user } = useAuth();
  const {favorites, save, toggleSaved, storageError} = useFavorites(storageKey);
  const [scope, setScope] = useState<Scope>("Explore");
  const [sheet, setSheet] = useState<"favorites" | "filters" | {id: string; name: string} | null>(null);
  const close = () => setSheet(null);
  const [keyword, setKeyword] = useState("");
  const locationInput = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const routerLocation = useLocation();
  const urlLocation = useMemo(
    () => parseDiscoverUrlLocation(routerLocation.search),
    [routerLocation.search]
  );
  const urlHost = useMemo(
    () => parseDiscoverUrlHost(routerLocation.search),
    [routerLocation.search]
  );

  const [sourceTailgates, setSourceTailgates] = useState<DiscoverTailgateRecord[]>([]);
  const [loadingState, setLoadingState] = useState<"initial" | "idle">("initial");
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [center, setCenter] = useState<LatLng | null>(() => urlLocation?.coords ?? null);
  const [centerLabel, setCenterLabel] = useState<string | null>(() => urlLocation?.label ?? null);
  const [centerSource, setCenterSource] = useState<"gps" | "manual" | null>(() =>
    urlLocation ? "manual" : null
  );
  const [placeError, setPlaceError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [searchText, setSearchText] = useState(() => urlLocation?.label ?? "");
  const [filters, setFilters] = useState<Filters>(() => ({...defaults, host: urlHost}));
  const [showHostInput, setShowHostInput] = useState(!!urlHost);
  const [searchInputFocused, setSearchInputFocused] = useState(false);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mapPanelMode, setMapPanelMode] = useState<MapPanelMode>("results");
  const attemptedCoverImageResolutionRef = useRef<Set<string>>(new Set());
  const attemptedCoverBlobFallbackRef = useRef<Set<string>>(new Set());
  const createdCoverBlobUrlsRef = useRef<string[]>([]);
  const [resolvedCoverImageUrlsByRaw, setResolvedCoverImageUrlsByRaw] = useState<
    Record<string, string>
  >({});
  const [blobCoverImageUrlsByRaw, setBlobCoverImageUrlsByRaw] = useState<
    Record<string, string>
  >({});
  const [coverImageLoadErrorsByRaw, setCoverImageLoadErrorsByRaw] = useState<
    Record<string, string>
  >({});
  useEffect(() => {
    if (!urlLocation) return;

    setCenter(urlLocation.coords);
    setCenterLabel(urlLocation.label);
    setCenterSource("manual");
    setSearchText(urlLocation.label);
    setSelectedId(null);
    setMapPanelMode("results");
    setPlaceError(null);
  }, [urlLocation]);

  useEffect(() => {
    setFilters(previous => ({...previous, host: urlHost}));
    if (urlHost) setShowHostInput(true);
    setSelectedId(null);
    setMapPanelMode("results");
  }, [urlHost]);

  const clearCreatedCoverBlobUrls = () => {
    createdCoverBlobUrlsRef.current.forEach((blobUrl) => URL.revokeObjectURL(blobUrl));
    createdCoverBlobUrlsRef.current = [];
  };

  const getDisplayCoverImageUrl = (rawUrl: string) => {
    const normalized = rawUrl.trim();
    const resolved =
      blobCoverImageUrlsByRaw[rawUrl] ??
      blobCoverImageUrlsByRaw[normalized] ??
      resolvedCoverImageUrlsByRaw[rawUrl] ??
      resolvedCoverImageUrlsByRaw[normalized] ??
      normalized;
    return toInlineImageUrl(resolved);
  };

  const canBrowserDecodeBlob = async (blob: Blob) =>
    await new Promise<boolean>((resolve) => {
      const objectUrl = URL.createObjectURL(blob);
      const image = new Image();
      image.onload = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(true);
      };
      image.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        resolve(false);
      };
      image.src = objectUrl;
    });

  const blobLooksLikeHeif = async (blob: Blob) => {
    try {
      const buffer = await blob.slice(0, 128).arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (bytes.length < 12) return false;

      const toAscii = (start: number, length: number) =>
        Array.from(bytes.slice(start, start + length))
          .map((byte) => String.fromCharCode(byte))
          .join("");

      const fileTypeBox = toAscii(4, 4).toLowerCase();
      if (fileTypeBox !== "ftyp") return false;

      const header = toAscii(8, Math.max(0, bytes.length - 8)).toLowerCase();
      return /(heic|heix|hevc|heim|heis|mif1|msf1)/.test(header);
    } catch {
      return false;
    }
  };

  const convertHeifBlobWithHeicTo = async (blob: Blob) => {
    try {
      const converterModule = await import("heic-to");
      const convertHeic = converterModule.heicTo as (args: {
        blob: Blob;
        type: string;
        quality?: number;
      }) => Promise<Blob>;
      const convertedBlob = await convertHeic({
        blob,
        type: "image/jpeg",
        quality: 0.92
      });
      if (!(convertedBlob instanceof Blob)) return null;
      const convertedDecodable = await canBrowserDecodeBlob(convertedBlob);
      return convertedDecodable ? convertedBlob : null;
    } catch {
      return null;
    }
  };

  const convertHeifBlobWithHeic2Any = async (blob: Blob) => {
    try {
      const converterModule = await import("heic2any");
      const convertHeicToAny = converterModule.default as (
        options: Record<string, unknown>
      ) => Promise<Blob | Blob[]>;
      const converted = await convertHeicToAny({
        blob,
        toType: "image/jpeg",
        quality: 0.92
      });
      const convertedBlob = Array.isArray(converted) ? converted[0] : converted;
      if (!(convertedBlob instanceof Blob)) return null;
      const convertedDecodable = await canBrowserDecodeBlob(convertedBlob);
      return convertedDecodable ? convertedBlob : null;
    } catch {
      return null;
    }
  };

  const convertBlobToJpegIfNeeded = async (blob: Blob) => {
    const alreadyDecodable = await canBrowserDecodeBlob(blob);
    if (alreadyDecodable) return blob;
    const looksLikeHeif = await blobLooksLikeHeif(blob);
    if (!looksLikeHeif) return null;

    const convertedWithHeicTo = await convertHeifBlobWithHeicTo(blob);
    if (convertedWithHeicTo) return convertedWithHeicTo;

    return await convertHeifBlobWithHeic2Any(blob);
  };

  const createCoverBlobFallback = async (rawUrl: string) => {
    if (!firebaseStorage) return false;
    const candidate = getDisplayCoverImageUrl(rawUrl);
    const normalizedCandidate = candidate.trim();
    if (!normalizedCandidate) return false;
    if (normalizedCandidate.startsWith("blob:") || normalizedCandidate.startsWith("data:")) {
      return false;
    }
    if (attemptedCoverBlobFallbackRef.current.has(normalizedCandidate)) return false;
    attemptedCoverBlobFallbackRef.current.add(normalizedCandidate);

    try {
      const candidateStoragePath =
        extractStoragePathFromValue(rawUrl) ?? extractStoragePathFromValue(normalizedCandidate);
      let blob: Blob | null = null;

      if (candidateStoragePath) {
        try {
          blob = await getBlob(ref(firebaseStorage, candidateStoragePath));
        } catch {
          blob = null;
        }
      }

      if (!blob) {
        const response = await fetch(normalizedCandidate);
        if (!response.ok) return false;
        blob = await response.blob();
      }

      if (blob.size <= 0) return false;
      if (
        blob.type.startsWith("text/") ||
        blob.type.includes("json") ||
        blob.type.includes("xml")
      ) {
        return false;
      }

      const typedBlob =
        blob.type && blob.type.startsWith("image/")
          ? blob
          : new Blob([blob], { type: inferMimeTypeFromValue(normalizedCandidate) });
      const renderableBlob = await convertBlobToJpegIfNeeded(typedBlob);
      if (!(renderableBlob instanceof Blob)) return false;
      const blobUrl = URL.createObjectURL(renderableBlob);
      createdCoverBlobUrlsRef.current.push(blobUrl);

      const normalizedRaw = rawUrl.trim();
      setBlobCoverImageUrlsByRaw((previous) => ({
        ...previous,
        [rawUrl]: blobUrl,
        [normalizedRaw]: blobUrl,
        [normalizedCandidate]: blobUrl
      }));
      return true;
    } catch {
      return false;
    }
  };

  useEffect(() => {
    if (!db) {
      const showDemo = import.meta.env.VITE_E2E_MOCK_FIREBASE === "true";
      setSourceTailgates(showDemo ? fromMockTailgates() : []);
      setLoadingState("idle");
      setError(showDemo ? null : "We couldn’t load open tailgates right now.");
      return;
    }

    setLoadingState("initial");
    setError(null);

    const unsubscribe = onSnapshot(
      query(collection(db, "tailgateEvents"), where("visibilityType", "in", ["open_free", "open_paid"])),
      (snapshot) => {
        const items = snapshot.docs
          .map((doc) => toDiscoverTailgateRecord(doc.id, doc.data() as Record<string, unknown>))
          .filter((item): item is DiscoverTailgateRecord => Boolean(item));

        setSourceTailgates(items);
        setLoadingState("idle");
        setError(null);
      },
      (err) => {
        console.error("Failed to load discover tailgates", err);
        setError("We couldn't load open tailgates right now.");
        setLoadingState("idle");
      }
    );

    return () => unsubscribe();
  }, [reloadKey]);

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const upcoming = useMemo(() => {
    const nowTime = now.getTime();

    return sourceTailgates
      .filter((item) => {
        if (item.visibilityType !== "open_free" && item.visibilityType !== "open_paid") {
          return false;
        }
        if (!item.startDateTime || !Number.isFinite(item.startDateTime.getTime())) return false;
        if (item.startDateTime.getTime() < nowTime) return false;
        if (
          item.visibilityType === "open_paid" &&
          item.ticketSalesCloseAt instanceof Date &&
          item.ticketSalesCloseAt.getTime() <= nowTime
        ) {
          return false;
        }
        return true;
      })
      .map((item) => {
        const distanceMiles =
          center && item.coords ? haversineMiles(center, item.coords) : undefined;

        return {
          ...item,
          distanceMiles,
          distanceLabel:
            typeof distanceMiles === "number" ? formatDistance(distanceMiles) : undefined
        };
      });

  }, [sourceTailgates, center, now]);

  const nearby = useMemo(() => upcoming.filter(item =>
    !center || (item.distanceMiles != null && item.distanceMiles <= DEFAULT_RADIUS_MILES)
  ), [upcoming, center]);

  const listings = useMemo(() => {
    const items: DiscoverTailgate[] = [];
    const terms = words(keyword).split(" ").filter(Boolean);
    for (const item of scope === "Explore" ? nearby : upcoming) {
      if (scope === "Saved" && !favorites.savedIds.includes(item.id)) continue;
      if (terms.length) {
        const text = words([item.eventName, item.hostName, item.stadiumName, item.teamName,
          item.description, item.locationSummary].join(" "));
        if (!terms.every(term => text.includes(term))) continue;
      }
      if (scope === "For you") {
        if (item.isSoldOut || (user && item.hostId === user.uid)) continue;
        const reason = preferenceMatch(item, favorites);
        if (!reason) continue;
        items.push({...item, reason});
      } else items.push(item);
    }
    return items;
  }, [favorites, keyword, nearby, scope, upcoming, user]);

  const tailgates = useMemo(() => {
    const filtered = listings.filter(item => matchesFilters(item, filters, now));
    return filtered.sort((a, b) => {
      if (center && scope === "Explore") {
        const aDistance = a.distanceMiles ?? Number.POSITIVE_INFINITY;
        const bDistance = b.distanceMiles ?? Number.POSITIVE_INFINITY;
        if (aDistance !== bDistance) return aDistance - bDistance;
      }

      const aDate = a.startDateTime?.getTime() ?? Number.POSITIVE_INFINITY;
      const bDate = b.startDateTime?.getTime() ?? Number.POSITIVE_INFINITY;
      return aDate - bDate;
    });
  }, [center, filters, listings, now, scope]);

  useEffect(
    () => () => {
      clearCreatedCoverBlobUrls();
    },
    []
  );

  useEffect(() => {
    const storageService = firebaseStorage;
    if (!storageService || tailgates.length === 0) return;
    let isCancelled = false;

    const rawCoverImageUrls = Array.from(
      new Set(
        tailgates
          .map((item) => item.coverImageUrl.trim())
          .filter((url) => url.length > 0)
      )
    );

    const urlsToResolve = rawCoverImageUrls.filter((rawUrl) => {
      if (rawUrl === DEFAULT_TAILGATE_COVER_IMAGE) return false;
      if (resolvedCoverImageUrlsByRaw[rawUrl]) return false;
      if (attemptedCoverImageResolutionRef.current.has(rawUrl)) return false;
      if (!isHttpUrl(rawUrl)) return true;
      return (
        rawUrl.includes("firebasestorage.googleapis.com") ||
        rawUrl.includes("storage.googleapis.com")
      );
    });
    if (urlsToResolve.length === 0) return;

    const resolveUrlFromStorage = async (rawUrl: string) => {
      const normalized = rawUrl.replace(/^\/+/, "");
      try {
        if (!isHttpUrl(normalized)) {
          return await getDownloadURL(ref(storageService, normalized));
        }
        if (
          normalized.includes("firebasestorage.googleapis.com") ||
          normalized.includes("storage.googleapis.com")
        ) {
          return await getDownloadURL(ref(storageService, normalized));
        }
        return normalized;
      } catch {
        return rawUrl;
      }
    };

    const resolveUrls = async () => {
      const mappedEntries = await Promise.all(
        urlsToResolve.map(async (rawUrl) => {
          attemptedCoverImageResolutionRef.current.add(rawUrl);
          const resolvedUrl = await resolveUrlFromStorage(rawUrl);
          return [rawUrl, resolvedUrl] as const;
        })
      );

      if (isCancelled) return;
      const nextMap: Record<string, string> = {};
      mappedEntries.forEach(([rawUrl, resolvedUrl]) => {
        if (!resolvedUrl) return;
        const normalizedRaw = rawUrl.trim();
        nextMap[rawUrl] = resolvedUrl;
        nextMap[normalizedRaw] = resolvedUrl;
      });

      if (Object.keys(nextMap).length > 0) {
        setResolvedCoverImageUrlsByRaw((previous) => ({ ...previous, ...nextMap }));
      }
    };

    void resolveUrls();

    return () => {
      isCancelled = true;
    };
  }, [tailgates, resolvedCoverImageUrlsByRaw]);

  useEffect(() => {
    if (!selectedId) return;
    if (!tailgates.some((item) => item.id === selectedId)) {
      setSelectedId(null);
      setMapPanelMode("results");
    }
  }, [selectedId, tailgates]);

  useEffect(() => {
    if (viewMode === "list") {
      setSelectedId(null);
      setMapPanelMode("results");
    }
  }, [viewMode]);

  const activeFilterCount = [
    filters.date !== "all", filters.price !== "all", filters.host.trim(), filters.available, filters.radius
  ].filter(Boolean).length;
  const hasFilters = activeFilterCount > 0 || !!keyword.trim();

  const updateHostFilterUrl = useCallback(
    (value: string) => {
      const params = new URLSearchParams(routerLocation.search);
      const normalized = value.trim().slice(0, MAX_DISCOVER_HOST_QUERY_LENGTH);

      if (normalized) {
        params.set("host", normalized);
      } else {
        params.delete("host");
      }

      const nextSearch = params.toString();
      navigate(
        {
          pathname: routerLocation.pathname,
          search: nextSearch ? `?${nextSearch}` : ""
        },
        { replace: true }
      );
    },
    [navigate, routerLocation.pathname, routerLocation.search]
  );

  function applyFilters(next: Filters) {
    setFilters(next);
    if (next.host !== filters.host) updateHostFilterUrl(next.host);
    close();
  }

  function resetSearch() {
    setKeyword("");
    setShowHostInput(false);
    applyFilters(defaults);
  }

  const hasGoogleMapsKey = MAPS_API_KEY.length > 0;
  const {
    suggestions: locationSuggestions,
    loading: locationSuggestionsLoading,
    resolveSuggestion: resolveLocationSuggestion,
    clearSuggestions: clearLocationSuggestions
  } = usePlacesAutocomplete({
    mapsApiKey: MAPS_API_KEY,
    value: searchText,
    enabled: hasGoogleMapsKey
  });
  const mapPins = useMemo(
    () => tailgates.filter((item): item is DiscoverTailgate & { coords: LatLng } => Boolean(item.coords)),
    [tailgates]
  );
  const selectedMapTailgate = useMemo(
    () => mapPins.find((item) => item.id === selectedId) ?? null,
    [mapPins, selectedId]
  );
  const selectedMapDetailsHref = selectedMapTailgate
    ? `${paidTailgateLink(selectedMapTailgate.id, "map")}&embed=discover-map`
    : null;

  const source = viewMode === "map" ? "map" :
    searchText.trim() || keyword.trim() || filters.host ? "search" : "discover";
  useEffect(() => {
    trackPaidTailgateImpressions(tailgates, source);
  }, [source, tailgates]);

  const updateManualLocationUrl = useCallback(
    (coords: LatLng, label: string) => {
      const params = new URLSearchParams(routerLocation.search);
      params.set("lat", formatDiscoverCoordinate(coords.lat));
      params.set("lng", formatDiscoverCoordinate(coords.lng));
      params.set("location", label.slice(0, MAX_DISCOVER_LOCATION_LABEL_LENGTH));

      navigate(
        {
          pathname: routerLocation.pathname,
          search: `?${params.toString()}`
        },
        { replace: true }
      );
    },
    [navigate, routerLocation.pathname, routerLocation.search]
  );

  const handleMapSelection = useCallback((id: string | null) => {
    setSelectedId(id);
    setMapPanelMode(id ? "details" : "results");
  }, []);

  const handlePlaceSuggestionSelect = useCallback(
    async (place: { placeId: string; description: string }) => {
      const resolved = await resolveLocationSuggestion(place);
      if (!resolved) {
        setPlaceError("Could not find that location. Try another ZIP or city.");
        return;
      }

      setSearchText(resolved.label);
      setCenter({ lat: resolved.lat, lng: resolved.lng });
      setCenterLabel(resolved.label);
      setCenterSource("manual");
      updateManualLocationUrl({ lat: resolved.lat, lng: resolved.lng }, resolved.label);
      handleMapSelection(null);
      setPlaceError(null);
      clearLocationSuggestions();
      setSearchInputFocused(false);
    },
    [
      clearLocationSuggestions,
      handleMapSelection,
      resolveLocationSuggestion,
      updateManualLocationUrl
    ]
  );

  const handleSearchSubmit = useCallback(async () => {
    const query = searchText.trim();
    if (!query) return;
    setSearching(true);
    try {
      const result = await geocodeLocationQuery(query, MAPS_API_KEY);
      if (!result) {
        setPlaceError("Could not find that location. Try another ZIP or city.");
        return;
      }

      setCenter({ lat: result.lat, lng: result.lng });
      setCenterLabel(result.label);
      setCenterSource("manual");
      updateManualLocationUrl({ lat: result.lat, lng: result.lng }, result.label);
      handleMapSelection(null);
      setPlaceError(null);
      clearLocationSuggestions();
      setSearchInputFocused(false);
    } catch (err) {
      console.error("Discover geocode failed", err);
      setPlaceError("Could not search that location right now.");
    } finally {
      setSearching(false);
    }
  }, [
    clearLocationSuggestions,
    handleMapSelection,
    searchText,
    updateManualLocationUrl
  ]);

  const removeLocationQuery = useCallback(() => {
    const params = new URLSearchParams(routerLocation.search);
    for (const key of ["lat", "lng", "location"]) params.delete(key);
    navigate({pathname: routerLocation.pathname, search: params.toString()}, {replace: true});
  }, [navigate, routerLocation]);

  function clearLocation() {
    removeLocationQuery();
    setCenter(null);
    setCenterSource(null);
    setCenterLabel(null);
    setPlaceError(null);
    setSearchText("");
    setFilters({...filters, radius: null});
    handleMapSelection(null);
  }

  const handleUseMyLocation = useCallback(async () => {
    if (!navigator.geolocation) {
      setPlaceError("Location is not supported in this browser.");
      return;
    }

    setLocating(true);
    const coords = await requestBrowserLocation();
    setLocating(false);

    if (!coords) {
      setPlaceError("Location permission is off. Search by ZIP or city instead.");
      return;
    }

    setCenter(coords);
    setCenterLabel("Your location");
    setCenterSource("gps");
    removeLocationQuery();
    setSearchText("");
    setPlaceError(null);
    handleMapSelection(null);
    clearLocationSuggestions();
    setSearchInputFocused(false);
  }, [clearLocationSuggestions, handleMapSelection, removeLocationQuery]);

  const handleRetry = useCallback(() => {
    setReloadKey((value) => value + 1);
  }, []);

  const handleHostTailgate = useCallback(() => {
    navigate("/tailgates/new");
  }, [navigate]);

  const handleDiscoverCoverImageError = (rawUrl: string, renderedUrl: string) => {
    const normalizedRaw = rawUrl.trim();
    void (async () => {
      const recovered = await createCoverBlobFallback(rawUrl);
      if (recovered) {
        setCoverImageLoadErrorsByRaw((previous) => {
          const next = { ...previous };
          delete next[rawUrl];
          delete next[normalizedRaw];
          return next;
        });
        return;
      }

      setCoverImageLoadErrorsByRaw((previous) => ({
        ...previous,
        [rawUrl]: renderedUrl,
        [normalizedRaw]: renderedUrl
      }));
    })();
  };

  const locationPillText = !center
    ? "Set a location"
    : centerSource === "gps" || centerLabel === "Your location"
    ? "Near you"
    : `Near ${centerLabel ?? "this area"}`;
  const resultCountLabel =
    loadingState === "initial"
      ? "Loading..."
      : `${tailgates.length} tailgate${tailgates.length === 1 ? "" : "s"}`;

  const onboarding = scope === "For you" && !favorites.places.length && !favorites.teams.length;
  const visibleMap = viewMode === "map" && hasGoogleMapsKey && mapPins.length > 0;
  const explore = () => { resetSearch(); setScope("Explore"); };

  const empty = () => {
    if (error) return <><h2>{error}</h2><button className="find-primary" onClick={handleRetry}>Retry</button></>;
    if (onboarding) return <>
      <img src="/images/discover-community.jpg" alt="" />
      <h2>Make game day yours</h2>
      <p>Pick your favorite teams and cities to see tailgates that match.</p>
      <button className="find-primary" onClick={() => setSheet("favorites")}>Choose favorites</button>
    </>;
    if (hasFilters) return <>
      <h2>No tailgates match these filters</h2>
      <p>Try another search or widen your date range.</p>
      <button className="find-primary" onClick={resetSearch}>Clear filters</button>
    </>;
    if (scope === "For you") return <>
      <h2>No matches for your favorites yet</h2>
      <p>Try another team or add a favorite city.</p>
      <button className="find-primary" onClick={explore}>Explore tailgates</button>
    </>;
    if (scope === "Saved") return <>
      <FindIcon name="save" />
      <h2>No saved tailgates here yet</h2>
      <p>Bookmark an upcoming tailgate to find it here on this device.</p>
      <button className="find-primary" onClick={explore}>Explore tailgates</button>
    </>;
    return <>
      <h2>No open tailgates found here yet</h2>
      <p>Try another city or host a tailgate of your own.</p>
      {center && <button className="find-link" onClick={clearLocation}>Show all areas</button>}
      <button className="find-primary" onClick={handleHostTailgate}>Host a tailgate</button>
    </>;
  };

  const discoverContent = (
    <section className="gd-find">
      <div className="find-heading">
        {!user && <h1>Discover</h1>}
        <button className="find-area" onClick={() => locationInput.current?.focus()}>
          <IconLocation size={21} /><span>{locationPillText}</span>
        </button>
        <div role="group" aria-label="View" className="find-mode">
          <button aria-pressed={viewMode === "list"} onClick={() => setViewMode("list")}>List</button>
          <button aria-pressed={viewMode === "map"} onClick={() => setViewMode("map")}>Map</button>
        </div>
      </div>

      <div className="find-search" role="search">
        <div className="find-input find-location"
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setSearchInputFocused(false); }}>
          <button className="find-round" aria-label="Use my location" title="Use my location"
            onClick={handleUseMyLocation} disabled={locating || searching}>
            <FindIcon name="locate" />
          </button>
          <input
            ref={locationInput}
            aria-label="Search by ZIP, city, or address"
            placeholder="Search by ZIP, city, or address"
            value={searchText}
            onChange={event => {setPlaceError(null); setSearchText(event.target.value);}}
            onFocus={() => setSearchInputFocused(true)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                const firstSuggestion = locationSuggestions[0];
                if (firstSuggestion) {
                  void handlePlaceSuggestionSelect(firstSuggestion);
                  return;
                }
                void handleSearchSubmit();
              }
            }}
          />
          {searchInputFocused && searchText.trim() && hasGoogleMapsKey ? (
            <div className="find-suggestions">
              {locationSuggestionsLoading ? (
                <p className="find-suggestion-state">Searching places...</p>
              ) : locationSuggestions.length > 0 ? (
                locationSuggestions.map((place) => (
                  <button
                    key={place.placeId}
                    type="button"
                    className="find-suggestion-button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      void handlePlaceSuggestionSelect(place);
                    }}
                  >
                    <span className="find-suggestion-primary">{place.primaryText}</span>
                    {place.secondaryText ? (
                      <span className="find-suggestion-secondary">{place.secondaryText}</span>
                    ) : null}
                  </button>
                ))
              ) : (
                <p className="find-suggestion-state">No place matches found.</p>
              )}
            </div>
          ) : null}
          {center && <button className="find-round" aria-label="Clear location" onClick={clearLocation}>×</button>}
          <button className="find-round" aria-label="Search location" title="Search location"
            onClick={() => void handleSearchSubmit()} disabled={!searchText.trim() || searching || locating}>→</button>
        </div>
        <label className="find-input find-keyword">
          <FindIcon name="search" />
          <input type="search" aria-label="Search by team, stadium, event or host" placeholder="Team, venue, event, host"
            value={keyword} onChange={event => setKeyword(event.target.value)} />
        </label>
        <button className="find-filter" aria-label="Filters" aria-haspopup="dialog" onClick={() => setSheet("filters")}>
          <FindIcon name="filters" /><span>Filters</span>{activeFilterCount > 0 && <b>{activeFilterCount}</b>}
        </button>
      </div>
      {placeError && <p role="alert">{placeError}</p>}
      {(searching || locating) && <p role="status">Finding location…</p>}
      {storageError && <p role="alert">Browser storage is unavailable. Your changes will last until you reload.</p>}

      <div className="find-tabs-row">
        <div role="group" aria-label="Discover sections" className="find-tabs">
          {(["Explore", "For you", "Saved"] as const).map(label => (
            <button key={label} aria-pressed={scope === label} onClick={() => setScope(label)}>
              {label === "Explore" ? <IconCompass/> : label === "For you" ? <IconSpark/> : <FindIcon name="save" />}
              {label}
            </button>
          ))}
        </div>
        {!onboarding && <span role="status">{resultCountLabel}</span>}
      </div>
      {(showHostInput || (hasFilters && !!tailgates.length) || (scope === "For you" && !onboarding)) &&
        <div className="find-tools">
          {showHostInput && <label className="find-input">Host
            <input type="search" aria-label="Host name" placeholder="Search host name" maxLength={MAX_DISCOVER_HOST_QUERY_LENGTH}
              value={filters.host} onBlur={() => { if (!filters.host.trim()) setShowHostInput(false); }}
              onChange={event => applyFilters({...filters, host: event.target.value})} />
          </label>}
          {hasFilters && !!tailgates.length && <button className="find-link" onClick={resetSearch}>Clear filters</button>}
          {scope === "For you" && !onboarding &&
            <button className="find-link" onClick={() => setSheet("favorites")}>Edit favorites</button>}
        </div>}
      {viewMode === "map" && !visibleMap && tailgates.length > 0 &&
        <p role="status">Map unavailable. Showing tailgates in a list.</p>}

      {loadingState === "initial" ? (
        <p role="status">Finding open tailgates…</p>
      ) : error || !tailgates.length ? (
        <div className="find-empty">{empty()}</div>
      ) : visibleMap ? (
        <div className="find-map">
          <div className="find-map-canvas">
            <DiscoverGoogleMap mapsApiKey={MAPS_API_KEY} center={center} pins={mapPins}
              selectedId={selectedId} onSelect={handleMapSelection} />
          </div>
          {mapPanelMode === "details" && selectedMapTailgate && selectedMapDetailsHref ? (
            <aside className="find-map-detail">
              <button className="find-link" onClick={() => handleMapSelection(null)}>‹ Back to list</button>
              <iframe src={selectedMapDetailsHref} title={`${selectedMapTailgate.eventName} details`} />
            </aside>
          ) : (
            <aside className="find-map-list">
              <h2>Tailgates in this area</h2>
              {mapPins.map(item => (
                <button key={item.id} onClick={() => handleMapSelection(item.id)}>
                  <strong>{item.eventName}</strong>
                  <span>{formatDateTimeRange(item.startDateTime, item.endDateTime, item.timeZone)}</span>
                  {item.hostName && <span>Hosted by {item.hostName}</span>}
                  <b>{item.priceLabel} · {availability(item)}</b>
                </button>
              ))}
            </aside>
          )}
        </div>
      ) : (
        <div className="find-grid">
          {tailgates.map((item, index) => {
            const cutoff = formatTicketSalesCountdown(item);
            const raw = item.coverImageUrl;
            const rendered = getDisplayCoverImageUrl(raw);
            const fallback = !rendered || isDefaultTailgateCoverImage(rendered) ||
              coverImageLoadErrorsByRaw[raw] === rendered;
            const saved = favorites.savedIds.includes(item.id);
            const host = item.hostName || "Tailgate host";
            const hostId = item.hostId;
            const hostLabel = <>
              <span className="find-initials">{initials(host)}</span>
              <span>Hosted by {host}</span>
            </>;
            return (
              <article key={item.id} className="find-card">
                <div className="find-photo">
                  <img alt="" loading={index < 3 ? "eager" : "lazy"}
                    src={fallback ? DEFAULT_TAILGATE_COVER_IMAGE : rendered}
                    onError={fallback ? undefined : () => handleDiscoverCoverImageError(raw, rendered)} />
                  {item.reason ? <span><IconSpark size={16}/>{item.reason}</span> :
                    index === 0 && !item.isSoldOut && scope === "Explore" &&
                      <span><FindIcon name="star" filled />Featured</span>}
                  <button className="find-round find-save" aria-pressed={saved}
                    aria-label={`${saved ? "Unsave" : "Save"} ${item.eventName}`}
                    onClick={() => toggleSaved(item.id)}>
                    <FindIcon name="save" filled={saved} />
                  </button>
                </div>
                <div className="find-card-main">
                  <div className="find-when" title={item.eventSizeSummary}>
                    <strong>{item.startDateTime && formatDateTime(item.startDateTime, item.timeZone)}</strong>
                    <span className={item.isSoldOut ? "find-sold" : undefined}>{availability(item)}</span>
                  </div>
                  <h2><Link to={paidTailgateLink(item.id, source)}>{item.eventName}</Link></h2>
                  <p><IconLocation size={18} /><span>{item.locationSummary ?? "Location coming soon"}{item.distanceLabel && ` · ${item.distanceLabel} away`}</span></p>
                  {item.stadiumName && <p><FindIcon name="stadium"/>{item.stadiumName}</p>}
                  {item.teamName && <p><FindIcon name="flag"/>{item.teamName}</p>}
                  {cutoff && !item.isSoldOut && <p>{cutoff}</p>}
                </div>
                <div className="find-byline">
                  {hostId ? <button onClick={() => setSheet({id: hostId, name: host})} aria-haspopup="dialog">
                    {hostLabel}<span aria-hidden="true">›</span>
                  </button> : <span>{hostLabel}</span>}
                  <strong>{item.priceLabel}</strong>
                </div>
              </article>
            );
          })}
        </div>
      )}
      {sheet === "filters" && <FilterSheet initial={filters} hasCenter={!!center} close={close}
        apply={applyFilters} count={draft => listings.filter(item => matchesFilters(item, draft, now)).length} />}
      {sheet === "favorites" && <FavoritesSheet favorites={favorites} close={close}
        suggestions={nearby.flatMap(item => item.teamName ? [item.teamName] : [])}
        currentArea={center && centerLabel && centerSource === "manual" ? {...center, label: centerLabel} : null}
        search={query => geocodeLocationQuery(query, MAPS_API_KEY)}
        save={next => {save(next); close();}} />}
      {sheet && typeof sheet === "object" && <HostProfile {...sheet} signedIn={!!user} close={close}
        upcoming={upcoming.filter(item => item.hostId === sheet.id)} />}
    </section>
  );

  if (user) {
    return <AppShell header={<h1 className="find-title">Discover</h1>}>{discoverContent}</AppShell>;
  }

  return (
    <div className="public-page">
      <PublicTopNav />
      <main className="discover-public-shell">{discoverContent}</main>
      <SiteFooter />
    </div>
  );
}
