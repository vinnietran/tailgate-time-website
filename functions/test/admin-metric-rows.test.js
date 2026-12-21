"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { FieldPath } = require("firebase-admin/firestore");
const { install } = require("../admin-metric-rows");

const secret = "do-not-return";
const { viewerFor } = require("./metrics-viewer");
const viewer = viewerFor("viewer");
const day = 86400000;
const today = Math.floor(Date.now() / day) * day;
const ago = days => new Date(today - days * day).toISOString();

// Only the callable is real. Enforce bounded, projected Firestore reads and
// simulate per-document createTime for records predating explicit timestamps.
function fixture(store = {}, events = {}) {
  const calls = [];
  const db = {
    collection(name) {
      calls.push(name);
      if (name === "adminMetrics/global/tailgates") return { doc: id => ({ id }) };
      let keys, after, limit;
      return {
        select(...fields) {
          keys = fields;
          assert.doesNotMatch(fields.join(" "), /email|phone|buyer|attendee|token|payment|guest/i);
          return this;
        },
        orderBy(field) { assert.ok(field.isEqual(FieldPath.documentId())); return this; },
        startAfter(id) { after = id; return this; },
        limit(n) { assert.ok(n >= 1 && n <= 41); limit = n; return this; },
        async get() {
          assert.ok(keys.length && limit);
          const docs = Object.keys(store[name] || {}).sort().filter(id => !after || id > after)
            .slice(0, limit).map(id => {
              const row = store[name][id];
              return {
                id, createTime: row.createTime,
                data: () => Object.fromEntries(keys.map(key => [key, row[key]]))
              };
            });
          return { docs };
        }
      };
    },
    async getAll(...refs) {
      const { fieldMask } = refs.pop();
      assert.deepEqual(fieldMask, ["titleSnapshot", "hostDisplayNameSnapshot", "visibilityType"]);
      assert.ok(refs.length && refs.length <= 40);
      assert.equal(new Set(refs.map(ref => ref.id)).size, refs.length);
      return refs.map(({ id }) => ({ id, data: () => events[id] }));
    }
  };
  const api = install(db);
  const run = async (data, auth = viewer) => {
    const response = await api.getAdminMetricRows.run({ data, auth });
    assert.ok(!JSON.stringify(response).includes(secret));
    return response;
  };
  return { run, calls };
}

test("server claims and allowable metrics are checked before any reads", async () => {
  const { run, calls } = fixture();
  await assert.rejects(run({ kind: "users" }, null), { code: "unauthenticated" });
  await assert.rejects(run({ kind: "sales", admin: true }, { uid: "self", token: {} }), { code: "permission-denied" });
  await assert.rejects(run({ kind: "sales" }, { uid: "self", token: { admin: "true" } }), { code: "permission-denied" });
  await assert.rejects(run({ kind: "users" }, { ...viewer, uid: "someone-else" }), { code: "permission-denied" });
  await assert.rejects(run({ kind: "sales" }, {
    ...viewer, token: { ...viewer.token, metricsViewer: false, admin: true }
  }), { code: "permission-denied" });
  for (const data of [
    { kind: "unknown" }, { kind: "__proto__" }, { kind: "users", days: 8 },
    { kind: "refunds", days: 7 }, { kind: "stripe", cursor: "bad" },
    { kind: "users", cursor: Buffer.from(JSON.stringify({ kind: "users", source: 0, after: "a/b" })).toString("base64url") }
  ]) await assert.rejects(run(data), { code: "invalid-argument" });
  assert.deepEqual(calls, []);
});

test("user and Stripe lists use minimal identity data and UTC trend dates", async () => {
  const { run } = fixture({ users: {
    a: { displayName: "Kelly", email: secret, createdAt: { toDate: () => new Date(ago(6)) }, payoutsEnabled: true },
    b: { name: secret + "@example.org", stripeConnectStatus: " Complete ", createdAt: ago(7) },
    c: { phone: secret, fullName: "Jordan", createTime: new Date(ago(0)), stripeConnectStatus: "pending" },
    d: { displayName: "+1 222 333 4444", createdAt: ago(-1) }
  } });
  const all = await run({ kind: "users" }, viewer);
  assert.deepEqual(all.rows.map(row => row.name), ["Kelly", "Member", "Jordan", "Member"]);
  assert.deepEqual(all.rows[0], { id: "a", userId: "a", name: "Kelly", date: ago(6) });
  assert.equal(all.cursor, null);
  assert.deepEqual((await run({ kind: "stripe" })).rows.map(row => row.id), ["a", "b"]);
  assert.deepEqual((await run({ kind: "users", days: 7 })).rows.map(row => row.id), ["a", "c"]);
});

test("newly created events use creation time and omit private guest and location details", async () => {
  const { run } = fixture({ tailgateEvents: {
    a: { eventName: "Lot party", startDateTime: ago(-33), createdAt: ago(29), isPrivate: true,
      attendees: [{ token: secret }], location: secret, hostDisplayName: "Kelly" },
    b: { name: "Outside range", createdAt: ago(30) }
  } });
  assert.deepEqual((await run({ kind: "created", days: 30 })).rows, [
    { id: "a", eventId: "a", name: "Lot party", date: ago(29), visibility: "private", hostName: "Kelly" }
  ]);
});

test("confirmed and legacy sales join event titles without purchase or buyer details", async () => {
  const payment = { tailgateId: "event", status: "Confirmed", createdAt: ago(15), confirmedAt: ago(3),
    buyerUserId: secret, paymentIntentId: secret, quantity: 2, totalAmountCents: 4000, platformFeeCents: 200 };
  const { run } = fixture({
    ticketPurchases: { [secret]: payment, failed: { ...payment, status: "failed" }, malformed: { ...payment, tailgateId: "bad/id" } },
    tailgateTickets: { [secret]: { ...payment, amountPaidCents: 4900 }, old: { ...payment, confirmedAt: ago(9) } }
  }, { event: { titleSnapshot: "Lot party", hostDisplayNameSnapshot: "Kelly", visibilityType: "open_paid", token: secret } });
  const { rows } = await run({ kind: "sales", days: 7 });
  assert.deepEqual(rows.map(row => row.grossCents), [4000, 4900]);
  assert.notEqual(rows[0].id, rows[1].id);
  assert.deepEqual(rows[0], { id: rows[0].id, eventId: "event", name: "Lot party", date: ago(3),
    hostName: "Kelly", visibility: "open_paid", quantity: 2, grossCents: 4000, feeCents: 200 });
});

test("refunds remain visible even if the event is gone", async () => {
  const { run } = fixture({ refunds: { [secret]: { guestUserId: secret, tailgateId: "gone", refundAmountCents: 3100 } } });
  const { rows } = await run({ kind: "refunds" });
  assert.deepEqual(rows[0], { id: rows[0].id, eventId: "gone", name: "Unavailable tailgate",
    date: null, quantity: 1, refundCents: 3100 });
});

test("an empty filtered page can continue into legacy sales without skips or duplicates", async () => {
  const failed = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [String(i), { status: "pending" }]));
  const legacy = Object.fromEntries(Array.from({ length: 42 }, (_, i) => [String(i), { status: "confirmed", tailgateId: "a" }]));
  const { run } = fixture({ ticketPurchases: failed, tailgateTickets: legacy });
  const first = await run({ kind: "sales" });
  assert.deepEqual(first.rows, []);
  assert.ok(first.cursor);
  await assert.rejects(run({ kind: "refunds", cursor: first.cursor }), { code: "invalid-argument" });
  await assert.rejects(run({ kind: "sales", days: 7, cursor: first.cursor }), { code: "invalid-argument" });
  const second = await run({ kind: "sales", cursor: first.cursor });
  assert.equal(second.rows.length, 40);
  assert.ok(second.cursor);
  const third = await run({ kind: "sales", cursor: second.cursor });
  assert.equal(third.rows.length, 2);
  assert.equal(new Set([...second.rows, ...third.rows].map(row => row.id)).size, 42);
  assert.equal(third.cursor, null);
});
