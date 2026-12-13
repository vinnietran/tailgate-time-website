import { httpsCallable } from "firebase/functions";
import { publicVisibility } from "../utils/publicVisibility";
import { functions } from "./firebase";

// The callable projects public event fields only. Legacy listing fields are
// normalized by the page adapters, and dates arrive as ISO strings.
type PublicListing = Record<string, unknown> & {
  id: string;
  visibilityType: "open_free" | "open_paid";
  eventName?: string;
  hostName?: string;
  hostId?: string;
  startDateTime?: string;
  endDateTime?: string;
  ticketSalesCloseAt?: string;
  timeZone?: string;
  locationSummary?: string;
  locationCoords?: { lat: number; lng: number };
  teamName?: string;
  stadiumName?: string;
  coverImageUrl?: string;
  description?: string;
  capacity?: number;
  confirmedPaidCount?: number;
  rsvpsConfirmed?: number;
  ticketPriceCents?: number;
  currency?: string;
};

const REFRESH_INTERVAL_MS = 60_000;

export function watchPublicListings(
  onListings: (events: PublicListing[]) => void,
  onError: (error: unknown) => void
) {
  if (!functions) throw new Error("Public listings are unavailable.");
  const list = httpsCallable<Record<string, never>, { events: PublicListing[] }>(
    functions, "listPublicTailgates", { timeout: 30_000 }
  );
  let active = true;
  let loading = false;
  let timer: number | undefined;

  async function refresh() {
    window.clearTimeout(timer);
    if (!active || loading || document.hidden) return;
    loading = true;
    try {
      const { data } = await list({});
      if (!active) return;
      if (!Array.isArray(data?.events)) throw new Error("Invalid public listing response.");
      const events = data.events.filter(event =>
        typeof event?.id === "string" && !!event.id.trim() && !event.id.includes("/") &&
        event.id !== "." && event.id !== ".." && !!publicVisibility(event)
      );
      onListings(events);
    } catch (error) {
      if (active) onError(error);
    } finally {
      loading = false;
      if (active && !document.hidden) timer = window.setTimeout(refresh, REFRESH_INTERVAL_MS);
    }
  }

  // React may immediately mount and unmount an effect in development.
  queueMicrotask(refresh);
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("focus", refresh);
  return () => {
    active = false;
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", refresh);
    window.removeEventListener("focus", refresh);
  };
}
