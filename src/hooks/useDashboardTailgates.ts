import { getEventStatus } from "../utils/tailgate";
import { validTimeZone } from "../utils/eventTimeZone";
import { useEffect, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { auth, db, functions } from "../lib/firebase";
import { fetchMyTailgateViews } from "../lib/eventViews";
import { TailgateEvent } from "../types";
import { mockTailgates } from "../data/mockTailgates";
import { localPreview } from "../data/mockUser";
import { debugAuthLog } from "../utils/debug";
import { resolveLocationLabel } from "../utils/location";

export type DashboardRelationship = "hosting" | "co_hosting" | "attending";

export type DashboardTailgate = TailgateEvent & {
  relationship: DashboardRelationship;
};

function coerceNumber(value: unknown) {
  if (typeof value === "number" && !Number.isNaN(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return undefined;
}

function firstString(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function coerceCount(value: unknown): number | null {
  const parsed = coerceNumber(value);
  if (typeof parsed !== "number") return null;
  return Math.max(0, Math.round(parsed));
}

function normalizeDate(value: unknown) {
  if (!value) return new Date(0);
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }

  const maybeTimestamp = value as { toDate?: () => Date };
  if (maybeTimestamp?.toDate) {
    return maybeTimestamp.toDate();
  }

  return new Date(0);
}

function pickDate(data: Record<string, unknown>) {
  const candidates: unknown[] = [
    data.dateTime,
    data.startDateTime,
    data.startTime,
    data.startAt,
    data.startsAt,
    data.eventStartAt,
    data.eventDateTime,
    data.tailgateStartAt,
    data.kickoffAt,
    data.kickoffTime,
    data.eventDate,
    data.date,
    data.createdAt
  ];

  for (const candidate of candidates) {
    const normalized = normalizeDate(candidate);
    if (normalized.getTime() > 0) return normalized;
  }

  return new Date(0);
}

function pickEndDate(data: Record<string, unknown>) {
  const candidates: unknown[] = [
    data.endDateTime,
    data.endAt,
    data.eventEndAt,
    data.tailgateEndAt
  ];

  for (const candidate of candidates) {
    const normalized = normalizeDate(candidate);
    if (normalized.getTime() > 0) return normalized;
  }

  return undefined;
}

function deriveVisibilityType(data: Record<string, unknown>): TailgateEvent["visibilityType"] {
  const raw = String(data.visibilityType ?? "").toLowerCase();
  if (raw === "private" || raw === "open_free" || raw === "open_paid") {
    return raw;
  }

  if (data.isPrivate === true || String(data.accessType ?? "").toLowerCase() === "invite_only") {
    return "private";
  }

  const price =
    coerceNumber(data.ticketPriceCents) ??
    coerceNumber(data.priceCents) ??
    coerceNumber(data.ticketPrice);

  if ((price ?? 0) > 0) return "open_paid";
  return "open_free";
}

function deriveLocationSummary(data: Record<string, unknown>) {
  const combined = firstString(data.locationSummary) ?? resolveLocationLabel(data.location);
  if (combined) return combined;

  const direct = firstString(
    data.location,
    data.venueName,
    data.address,
    data.displayAddress,
    data.locationLabel
  );
  if (direct) return direct;

  const location = data.location as Record<string, unknown> | undefined;
  if (!location || typeof location !== "object") return undefined;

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

function deriveStatus(data: Record<string, unknown>) {
  const raw = String(data.status ?? data.eventStatus ?? "").toLowerCase();
  if (!raw) return undefined;
  if (raw === "cancelled" || raw === "canceled" || raw.startsWith("cancel")) {
    return "cancelled";
  }
  if (raw === "completed") return "past";
  if (raw === "paid") return "past";
  return raw;
}

const PAYOUT_SENT_STATUSES = new Set([
  "sent",
  "paid",
  "completed",
  "succeeded",
  "success"
]);

const NON_ATTENDING_EVENT_STATUSES = new Set([
  "not_attending",
  "not attending",
  "not_going",
  "not going",
  "declined",
  "removed"
]);

function isTrueFlag(value: unknown) {
  if (value === true) return true;
  if (value === 1) return true;
  if (typeof value !== "string") return false;
  const raw = value.trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

function normalizeToken(value: unknown) {
  return firstString(value)?.toLowerCase() ?? "";
}

function hasValidDate(value: unknown) {
  return normalizeDate(value).getTime() > 0;
}

function derivePayoutStatus(data: Record<string, unknown>): TailgateEvent["payoutStatus"] {
  const payouts = asRecord(data.payouts);
  const payout = asRecord(data.payout);
  const statusCandidates = [
    firstString(data.payoutStatus),
    firstString(data.stripePayoutStatus),
    firstString(data.transferStatus),
    firstString(payouts?.status),
    firstString(payout?.status)
  ];

  for (const status of statusCandidates) {
    if (status && PAYOUT_SENT_STATUSES.has(status.toLowerCase())) {
      return "sent";
    }
  }

  const dateCandidates = [
    data.payoutSentAt,
    data.lastPayoutAt,
    data.paidOutAt,
    data.payoutCompletedAt,
    data.payoutDate,
    payouts?.sentAt,
    payouts?.paidAt,
    payout?.sentAt,
    payout?.paidAt
  ];
  if (dateCandidates.some(hasValidDate)) {
    return "sent";
  }

  const flagCandidates = [
    data.payoutSent,
    data.isPaidOut,
    payouts?.sent,
    payouts?.paid,
    payout?.sent,
    payout?.paid
  ];
  if (flagCandidates.some(isTrueFlag)) {
    return "sent";
  }

  return "pending";
}

function normalizeTailgate(id: string, data: Record<string, unknown>): TailgateEvent {
  const hostUserId = firstString(data.hostId) ?? "";
  // The viewer row may represent a ticket. Only aggregate counts describe attendance.
  const explicitConfirmedCount =
    coerceCount(data.rsvpsConfirmed) ??
    coerceCount(data.confirmedCount) ??
    coerceCount(data.rsvpConfirmedCount) ??
    coerceCount(data.attendeeCount);
  const explicitPendingCount =
    coerceCount(data.rsvpsPending) ??
    coerceCount(data.pendingCount) ??
    coerceCount(data.rsvpPendingCount);

  const rsvpsConfirmed = explicitConfirmedCount ?? 0;
  const rsvpsPending = explicitPendingCount ?? 0;
  const capacity =
    coerceNumber(data.capacity) ??
    coerceNumber(data.maxGuests) ??
    coerceNumber(data.ticketCapacity);
  const ticketsSold =
    coerceNumber(data.confirmedPaidCount) ??
    coerceNumber(data.ticketsSold) ??
    coerceNumber(data.soldCount) ??
    coerceNumber(data.ticketsPurchased) ??
    coerceNumber(data.paidAttendees) ??
    rsvpsConfirmed;

  return {
    id,
    hostUserId,
    name: firstString(data.name, data.eventName, data.title) ?? "Untitled Tailgate",
    visibilityType: deriveVisibilityType(data),
    coverImageUrl: firstString(data.coverImageUrl, data.coverPhotoUrl, data.heroImageUrl,
      data.bannerImageUrl, data.imageUrl, asRecord(data.cover)?.url, asRecord(data.media)?.coverImageUrl),
    timeZone: validTimeZone(data.timeZone),
    startDateTime: pickDate(data),
    endDateTime: pickEndDate(data),
    locationSummary: deriveLocationSummary(data),
    capacity,
    ticketPriceCents:
      coerceNumber(data.ticketPriceCents) ??
      coerceNumber(data.priceCents) ??
      coerceNumber(data.ticketPrice),
    ticketsSold,
    grossRevenueCents: coerceCount(data.grossRevenueCents) ?? undefined,
    platformFeeRevenueCents: coerceCount(data.platformFeeRevenueCents) ?? undefined,
    purchaseCount: coerceCount(data.purchaseCount) ?? coerceCount(data.confirmedPurchaseCount) ?? undefined,
    rsvpsConfirmed,
    rsvpsPending,
    ticketTypes: data.ticketTypes,
    status: deriveStatus(data),
    payoutStatus: derivePayoutStatus(data)
  };
}

function resolveRelationship(
  data: Record<string, unknown>,
  userId: string
): DashboardRelationship | null {
  if (data.hostId === userId) return "hosting";
  if (Array.isArray(data.coHostIds) && data.coHostIds.includes(userId)) return "co_hosting";
  const attending = Array.isArray(data.attendees) && data.attendees.some((entry) => {
    const attendee = asRecord(entry);
    return attendee?.userId === userId && !NON_ATTENDING_EVENT_STATUSES.has(normalizeToken(attendee.status));
  });
  return attending ? "attending" : null;
}

function sortTailgates(items: DashboardTailgate[]) {
  return [...items].sort((a, b) => b.startDateTime.getTime() - a.startDateTime.getTime());
}

function isCancelledStatus(status: unknown) {
  const raw = firstString(status)?.toLowerCase() ?? "";
  return raw === "cancelled" || raw === "canceled" || raw.startsWith("cancel");
}

function sortDashboardUpcoming(items: DashboardTailgate[]) {
  return [...items].sort((a, b) => {
    const aCancelled = isCancelledStatus(a.status);
    const bCancelled = isCancelledStatus(b.status);
    if (aCancelled !== bCancelled) return aCancelled ? 1 : -1;
    return a.startDateTime.getTime() - b.startDateTime.getTime();
  });
}

function sortDashboardPast(items: DashboardTailgate[]) {
  return [...items].sort((a, b) => {
    const aCancelled = isCancelledStatus(a.status);
    const bCancelled = isCancelledStatus(b.status);
    if (aCancelled !== bCancelled) return aCancelled ? 1 : -1;
    return b.startDateTime.getTime() - a.startDateTime.getTime();
  });
}

type DashboardState = {
  userId: string;
  tailgates: DashboardTailgate[];
  error: string | null;
};

export function useDashboardTailgates(userId?: string) {
  const [state, setState] = useState<DashboardState | null>(null);
  // Do not expose the previous account's cards while auth or a request changes.
  const current = state?.userId === userId ? state : null;
  const tailgates = current?.tailgates ?? [];
  const loading = !!userId && !current;
  const error = current?.error ?? null;

  useEffect(() => {
    setState(null);
    if (!userId) return;
    if (!functions) {
      const rows = localPreview ? mockTailgates.filter(event => event.hostUserId === userId) : [];
      setState({
        userId,
        tailgates: rows.map(event => ({ ...event, relationship: "hosting" })),
        error: localPreview ? null : "Failed to load tailgates."
      });
      return;
    }

    let active = true;
    let loadingViews = false;
    let dirty = false;
    let timer: number | undefined;
    let lastCompleted = 0;
    const currentUser = () => active && auth?.currentUser?.uid === userId;

    // The service supports historical membership formats that require a scan.
    // Recheck on tab return and manager changes, without polling the entire history.
    const refresh = async () => {
      window.clearTimeout(timer);
      if (!currentUser() || loadingViews || document.hidden) return;
      if (!dirty && Date.now() - lastCompleted < 1_000) return;
      loadingViews = true;
      dirty = false;
      try {
        const events = await fetchMyTailgateViews();
        if (!currentUser()) return;
        const rows: DashboardTailgate[] = [];
        for (const event of events) {
          const relationship = resolveRelationship(event, userId);
          if (relationship) rows.push({ ...normalizeTailgate(event.id, event), relationship });
        }
        setState({ userId, tailgates: sortTailgates(rows), error: null });
      } catch {
        if (currentUser()) setState({ userId, tailgates: [], error: "Failed to load tailgates." });
      } finally {
        loadingViews = false;
        lastCompleted = Date.now();
        if (dirty && currentUser() && !document.hidden) timer = window.setTimeout(refresh, 1_000);
      }
    };

    // Scoped manager listeners signal changes only. Re-fetch the authorized
    // summaries so relationship changes and aggregate counts use one source.
    const watchChanges = (field: "hostId" | "coHostIds") => {
      if (!db || !currentUser()) return;
      let ready = false;
      const managedEvents = query(
        collection(db, "tailgateEvents"),
        where(field, field === "hostId" ? "==" : "array-contains", userId)
      );
      return onSnapshot(managedEvents, () => {
        if (ready && currentUser()) {
          dirty = true;
          window.clearTimeout(timer);
          if (!loadingViews && !document.hidden) timer = window.setTimeout(refresh, 1_000);
        }
        ready = true;
      }, () => {
        // Initial and focus-based reads still work without a live listener.
        debugAuthLog("dashboard:live-updates-unavailable", { field });
      });
    };

    const stopHosting = watchChanges("hostId");
    const stopCoHosting = watchChanges("coHostIds");
    queueMicrotask(refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearTimeout(timer);
      stopHosting?.();
      stopCoHosting?.();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [userId]);

  const now = new Date();
  const upcomingTailgates = sortDashboardUpcoming(
    tailgates.filter(
      (tailgate) => ["upcoming", "live"].includes(getEventStatus(tailgate, now))
    )
  );
  const pastTailgates = sortDashboardPast(
    tailgates.filter(
      (tailgate) => ["past", "cancelled"].includes(getEventStatus(tailgate, now))
    )
  );
  const hostingCount = tailgates.filter((tailgate) => tailgate.relationship === "hosting").length;
  const attendingCount = tailgates.filter(
    (tailgate) => tailgate.relationship === "attending"
  ).length;
  const paidOutCount = tailgates.filter(
    (tailgate) =>
      tailgate.relationship === "hosting" &&
      tailgate.visibilityType === "open_paid" &&
      tailgate.payoutStatus === "sent"
  ).length;

  return {
    tailgates,
    upcomingTailgates,
    pastTailgates,
    loading,
    error,
    counts: {
      upcoming: upcomingTailgates.length,
      past: pastTailgates.length,
      total: tailgates.length,
      hosting: hostingCount,
      attending: attendingCount,
      paidOut: paidOutCount
    }
  };
}
