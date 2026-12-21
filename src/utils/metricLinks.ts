export const metrics = {
  tailgates: "All tailgates",
  upcoming: "Upcoming tailgates",
  private: "Invite-only tailgates",
  open_free: "Open free tailgates",
  open_paid: "Open paid tailgates",
  users: "Users",
  stripe: "Stripe-connected hosts",
  tickets: "Tickets sold",
  gross: "Gross ticket revenue",
  fees: "Platform fee revenue",
  refunds: "Refunded revenue",
  created: "Tailgates created",
  host: "Hosted tailgates",
  quiet: "Upcoming without engagement",
  pending: "Pending payouts",
  failed: "Failed payouts",
  size: "Tailgates with attendance estimates",
  posts: "Tailgates with feed posts"
};
export type Metric = keyof typeof metrics;

export function metricPath(metric: Metric, options: { days?: 7 | 30; host?: string } = {}) {
  const query = new URLSearchParams();
  if (options.days) query.set("days", String(options.days));
  if (options.host) query.set("host", options.host);
  return "/admin/metrics/" + metric + (query.size ? "?" + query.toString() : "");
}

export function adminEventPath(id: string) {
  return "/tailgates/" + encodeURIComponent(id) + "?view=admin";
}

export function visibilityLabel(type?: string) {
  switch (type) {
    case "private": return "Invite only";
    case "open_free": return "Open free";
    case "open_paid": return "Open paid";
    default: return "Tailgate";
  }
}
