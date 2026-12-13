/** A price, host name or legacy open flag alone never makes an event public. */
export function publicVisibility(raw: Record<string, unknown>): "open_free" | "open_paid" | null {
  const visibility = raw.visibilityType;
  if (visibility !== "open_free" && visibility !== "open_paid") return null;
  const access = String(raw.accessType ?? "").trim().toLowerCase().replace(/[ -]/g, "_");
  if (
    raw.isPrivate === true || access === "invite_only" || access === "private" ||
    raw.canceledAt || raw.cancelledAt || raw.isCancelled === true || raw.isCanceled === true
  ) {
    return null;
  }
  for (const status of [raw.status, raw.eventStatus]) {
    if (/^(cancel|draft$|hidden$|private$|deleted$|archived$)/i.test(String(status || "").trim())) return null;
  }
  return visibility;
}
