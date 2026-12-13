import { httpsCallable } from "firebase/functions";
import { functions } from "./firebase";

type TailgateViewParams = { eventId: string; guestId?: string; token?: string };
type TailgateRecord = Record<string, unknown> & { id: string };
type TailgateView = { event: TailgateRecord; canManage: boolean };

function validEventId(id: unknown): id is string {
  return typeof id === "string" && !!id.trim() && id !== "." && id !== ".." && !id.includes("/");
}

export async function fetchTailgateView(params: TailgateViewParams): Promise<TailgateView> {
  if (!functions || !validEventId(params.eventId)) throw new Error("Tailgate unavailable.");
  const lookup = httpsCallable<TailgateViewParams, TailgateView>(
    functions, "getTailgateView", { timeout: 30_000 }
  );
  const { data } = await lookup(params);
  if (data?.event?.id !== params.eventId || typeof data.canManage !== "boolean") {
    throw new Error("Invalid tailgate response.");
  }
  return data;
}

// The backend derives the viewer from authentication. Never send a client-selected
// user ID, read other guests' records or fall back to a collection-wide query.
export async function fetchMyTailgateViews(): Promise<TailgateRecord[]> {
  if (!functions) throw new Error("Dashboard unavailable.");
  const lookup = httpsCallable<Record<string, never>, { events: TailgateRecord[] }>(
    functions, "getMyTailgateViews", { timeout: 30_000 }
  );
  const { data } = await lookup({});
  if (!Array.isArray(data?.events)) throw new Error("Invalid dashboard response.");
  return data.events.filter(event => validEventId(event?.id));
}
