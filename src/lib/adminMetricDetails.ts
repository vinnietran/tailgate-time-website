import { collection, doc, documentId, getDoc, getDocs, limit, orderBy, query, startAfter, where, type QueryConstraint } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { normalizeTailgate, type AdminMetricsTailgate } from "../hooks/useAdminMetricsDashboard";
import { db, functions } from "./firebase";
import type { Metric } from "../utils/metricLinks";

export type MetricRow = {
  id: string;
  eventId?: string;
  userId?: string;
  name: string;
  date: string | null;
  visibility?: string;
  hostName?: string;
  grossCents?: number;
  feeCents?: number;
  quantity?: number;
  refundCents?: number;
  snapshot?: AdminMetricsTailgate;
};

type Page = { rows: MetricRow[]; cursor: string | null };
type Request = { kind: "users" | "stripe" | "sales" | "refunds" | "created"; days?: 7 | 30; cursor?: string };
export type MetricQuery = { metric: Metric; days?: 7 | 30; host?: string };

function validId(value: string) {
  return !!value.trim() && value !== "." && value !== ".." && !value.includes("/") && value.length <= 512;
}

function aggregateQuery(metric: Metric, host?: string): QueryConstraint[] {
  switch (metric) {
    case "private": case "open_paid": case "open_free": return [where("visibilityType", "==", metric)];
    case "host":
      if (!host || !validId(host)) throw new Error("Invalid host");
      return [where("hostUserId", "==", host)];
    case "upcoming": case "quiet": return [where("isUpcoming", "==", true)];
    case "pending": return [where("payoutStatus", "in", ["pending", "processing", "paused"])];
    case "failed": return [where("payoutStatus", "==", "failed")];
    default: return [];
  }
}

export function matchesMetric(event: AdminMetricsTailgate, metric: Metric, now: number) {
  switch (metric) {
    case "upcoming": case "quiet":
      return !event.isCancelled && !!event.startTime && event.startTime.getTime() >= now &&
        (metric !== "quiet" || event.estimatedSize === 0);
    case "pending": case "failed": return event.visibilityType === "open_paid";
    case "size": return event.estimatedSize != null;
    case "posts": return event.feedPostsCount > 0;
    default: return true;
  }
}

export async function fetchMetricRows({ metric, host, days }: MetricQuery, cursor?: string): Promise<Page> {
  // Only the small, precomputed event summaries are read directly. The server
  // projects account and transaction rows without returning source documents.
  const kind = metric === "tickets" || metric === "gross" || metric === "fees" ? "sales" :
    metric === "users" || metric === "stripe" || metric === "refunds" || metric === "created" ? metric : null;
  if (kind) {
    if (!functions) throw new Error("Metrics unavailable");
    const call = httpsCallable<Request, Page>(functions, "getAdminMetricRows");
    const { data } = await call({ kind, ...(days && { days }), ...(cursor && { cursor }) });
    if (!Array.isArray(data.rows) || (data.cursor !== null && typeof data.cursor !== "string")) {
      throw new Error("Invalid response");
    }
    return data;
  }
  if (!db) throw new Error("Metrics unavailable");
  const pageSize = 50;
  const constraints = [...aggregateQuery(metric, host), orderBy(documentId())];
  if (cursor) constraints.push(startAfter(cursor));
  const ref = collection(db, "adminMetrics", "global", "tailgates");
  const { docs } = await getDocs(query(ref, ...constraints, limit(pageSize + 1)));
  const now = Date.now();
  const rows = docs.slice(0, pageSize)
    .map(item => normalizeTailgate(item.id, item.data()))
    .filter(item => matchesMetric(item, metric, now))
    .map(snapshot => ({
      id: snapshot.id, eventId: snapshot.id, name: snapshot.titleSnapshot,
      date: snapshot.startTime?.toISOString() ?? null, visibility: snapshot.visibilityType,
      hostName: snapshot.hostDisplayNameSnapshot, snapshot
    }));
  return { rows, cursor: docs.length > pageSize ? docs[pageSize - 1].id : null };
}

export type AdminEvent = {
  id: string;
  eventName: string;
  hostName?: string;
  description?: string;
  locationSummary?: string;
  stadiumName?: string;
  startDateTime?: string;
  endDateTime?: string;
  timeZone?: string;
  visibilityType?: string;
  status?: string;
  eventStatus?: string;
  coverImageUrl?: string;
  confirmedPaidCount?: number;
  rsvpsConfirmed?: number;
  capacity?: number;
};

export async function fetchAdminEvent(eventId: string) {
  if (!validId(eventId) || !functions || !db) throw new Error("Event unavailable");
  const call = httpsCallable<{ eventId: string }, { event: AdminEvent; canManage: false }>(
    functions, "getAdminTailgateView"
  );
  const ref = doc(db, "adminMetrics", "global", "tailgates", eventId);
  const [result, metrics] = await Promise.allSettled([call({ eventId }), getDoc(ref)]);
  const snapshot = metrics.status === "fulfilled" && metrics.value.exists()
    ? normalizeTailgate(eventId, metrics.value.data()) : null;
  if (result.status === "rejected") {
    // Existing profile-only admins may still inspect the same dashboard
    // snapshot. Do not query the raw event or treat them as attendees.
    if (result.reason?.code === "functions/permission-denied" && snapshot) return { snapshot, event: null };
    throw result.reason;
  }
  const { event, canManage } = result.value.data;
  if (canManage !== false || event?.id !== eventId) throw new Error("Invalid response");
  return { event, snapshot };
}
