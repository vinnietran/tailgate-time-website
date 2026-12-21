"use strict";

const { createHash } = require("node:crypto");
const { FieldPath } = require("firebase-admin/firestore");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const { requireMetricsViewer } = require("./metrics-access");

const PAGE_SIZE = 40;
const DAY = 86400000;
const users = ["displayName", "fullName", "name", "createdAt"];
const sales = ["tailgateId", "status", "quantity", "totalAmountCents", "platformFeeCents", "confirmedAt", "createdAt"];
const sources = new Map([
  ["users", [["users", users]]],
  ["stripe", [["users", [...users, "payoutsEnabled", "stripeConnectStatus"]]]],
  ["created", [["tailgateEvents", [
    "eventName", "title", "tailgateName", "name", "createdAt", "hostName", "hostDisplayName",
    "displayNameSnapshot", "visibilityType", "isPrivate", "accessType", "priceCents", "ticketPriceCents", "ticketPrice"
  ]]]],
  ["sales", [["ticketPurchases", sales], ["tailgateTickets", [...sales, "amountPaidCents"]]]],
  ["refunds", [["refunds", ["tailgateId", "refundedTicketCount", "refundAmountCents", "createdAt"]]]]
]);

const normalize = value => typeof value === "string" ? value.trim().toLowerCase() : "";
const integer = value => Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : 0;
const validId = id => typeof id === "string" && !!id.trim() && !id.includes("/") &&
  id.trim() !== "." && id.trim() !== ".." && Buffer.byteLength(id) <= 1500;

// Prior installations sometimes used a contact address as a display name.
function label(...values) {
  const name = values.find(value => typeof value === "string" && value.trim() &&
    !/\S+@\S+|(?:\d[ ().+-]*){7}/.test(value));
  return name?.trim().slice(0, 160);
}

function dateOf(...values) {
  for (const value of values) {
    if (!value) continue;
    const date = typeof value.toDate === "function" ? value.toDate()
      : Number.isFinite(value.seconds) ? new Date(value.seconds * 1000)
      : typeof value === "string" || typeof value === "number" ? new Date(value) : value;
    if (date instanceof Date && Number.isFinite(date.getTime())) return date;
  }
  return null;
}

function visibility(data) {
  const type = normalize(data.visibilityType);
  if (["private", "open_paid", "open_free"].includes(type)) return type;
  if (data.isPrivate === true || normalize(data.accessType) === "invite_only") return "private";
  return integer(data.priceCents ?? data.ticketPriceCents ?? data.ticketPrice) > 0 ? "open_paid" : "open_free";
}

function position(kind, days, cursor) {
  if (cursor == null) return { source: 0, after: null };
  if (typeof cursor === "string" && cursor.length <= 4096 && /^[\w-]+$/.test(cursor)) {
    try {
      const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString());
      if (parsed.kind === kind && parsed.days === days && Number.isInteger(parsed.source) &&
          sources.get(kind)[parsed.source] && validId(parsed.after)) return parsed;
    } catch { /* Invalid cursor. */ }
  }
  throw new HttpsError("invalid-argument", "Invalid metrics cursor.");
}

// Bound the scanned records, not just matches. Keep rows with old field names
// or no explicit timestamp by paging on document ID instead of createdAt.
async function scan(db, kind, days, cursor) {
  const start = position(kind, days, cursor);
  const collections = sources.get(kind);
  const records = [];
  for (let source = start.source; source < collections.length && records.length <= PAGE_SIZE; source++) {
    const [name, fields] = collections[source];
    let query = db.collection(name).select(...fields).orderBy(FieldPath.documentId());
    if (source === start.source && start.after) query = query.startAfter(start.after);
    const { docs } = await query.limit(PAGE_SIZE + 1 - records.length).get();
    for (const doc of docs) records.push({ source, name, doc });
  }
  let next = null;
  if (records.length > PAGE_SIZE) {
    records.pop();
    const { source, doc } = records.at(-1);
    next = Buffer.from(JSON.stringify({ kind, days, source, after: doc.id })).toString("base64url");
  }
  return { records, next };
}

function project({ name, doc }, kind, days, end) {
  const data = doc.data();
  const when = dateOf(data.confirmedAt, data.createdAt, doc.createTime);
  if (days && (!when || when.getTime() < end - days * DAY || when.getTime() >= end)) return null;
  const date = when?.toISOString() ?? null;
  if (name === "users") {
    if (kind === "stripe" && data.payoutsEnabled !== true && normalize(data.stripeConnectStatus) !== "complete") return null;
    return { id: doc.id, userId: doc.id, name: label(data.displayName, data.fullName, data.name) || "Member", date };
  }
  if (name === "tailgateEvents") {
    return {
      id: doc.id, eventId: doc.id, date, visibility: visibility(data),
      name: label(data.eventName, data.title, data.tailgateName, data.name) || "Untitled tailgate",
      hostName: label(data.hostDisplayName, data.hostName, data.displayNameSnapshot) || "Host"
    };
  }
  const eventId = validId(data.tailgateId) ? data.tailgateId.trim() : null;
  // Use a stable list key without showing purchase/refund identifiers.
  const id = createHash("sha256").update(name + "/" + doc.id).digest("base64url");
  const row = { id, date, name: "Unavailable tailgate", ...(eventId && { eventId }) };
  if (kind === "refunds") {
    return { ...row, quantity: Math.max(1, integer(data.refundedTicketCount)), refundCents: integer(data.refundAmountCents) };
  }
  if (!eventId || normalize(data.status) !== "confirmed") return null;
  return {
    ...row, quantity: Math.max(1, integer(data.quantity)),
    grossCents: integer(data.amountPaidCents ?? data.totalAmountCents), feeCents: integer(data.platformFeeCents)
  };
}

async function attachEventNames(db, rows) {
  const ids = [...new Set(rows.map(row => row.eventId).filter(Boolean))];
  if (!ids.length) return;
  const events = db.collection("adminMetrics/global/tailgates");
  const docs = await db.getAll(...ids.map(id => events.doc(id)), {
    fieldMask: ["titleSnapshot", "hostDisplayNameSnapshot", "visibilityType"]
  });
  const byId = new Map(docs.map(doc => [doc.id, doc.data()]));
  for (const row of rows) {
    const data = byId.get(row.eventId);
    if (!data) continue;
    row.name = label(data.titleSnapshot) || "Untitled tailgate";
    row.hostName = label(data.hostDisplayNameSnapshot) || "Host";
    if (["private", "open_paid", "open_free"].includes(data.visibilityType)) row.visibility = data.visibilityType;
  }
}

function install(db) {
  const options = { region: "us-central1", invoker: "public", maxInstances: 10, timeoutSeconds: 30 };
  return {
    getAdminMetricRows: onCall(options, async request => {
      requireMetricsViewer(request);
      const { kind, days, cursor } = request.data || {};
      if (!sources.has(kind) || (days !== undefined &&
          (![7, 30].includes(days) || !["users", "created", "sales"].includes(kind)))) {
        throw new HttpsError("invalid-argument", "Invalid metric or time range.");
      }
      // The dashboard stores UTC date keys, including today.
      const end = (Math.floor(Date.now() / DAY) + 1) * DAY;
      const { records, next } = await scan(db, kind, days, cursor);
      const rows = records.map(record => project(record, kind, days, end)).filter(Boolean);
      if (kind === "sales" || kind === "refunds") await attachEventNames(db, rows);
      return { rows, cursor: next };
    })
  };
}

module.exports = { install };
