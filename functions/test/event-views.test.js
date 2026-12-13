const { test } = require("node:test");
const assert = require("node:assert/strict");
const { install, projectEvent } = require("../event-views");
const { _test: { eventVisibility } } = require("../index");

const secret = "never-return-this";
const nested = { token: secret };
const invite = { eventId: "private", guestId: "primary", token: "invite-secret" };
const start = "2099-09-09T16:00:00.000Z";

function event(changes = {}) {
  return {
    eventName: "Game day", hostId: "host", coHostIds: ["assistant", "other-assistant"],
    hostProfile: { displayName: "Host name", phone: secret, email: secret },
    dateTime: new Date(start), visibilityType: "private", allowGuestPlusOnInvite: true,
    location: { name: "Lot A", address: nested, contact: secret,
      pin: { lat: 40, lng: -80, token: secret } },
    expectations: { foodProvided: true, musicLiveDj: nested, guestList: secret },
    coverImages: [{ url: "https://example.com/image.jpg", token: secret }, { url: nested }],
    ticketTypes: [{ id: "entry", name: "Entry", priceCents: 2500, description: nested, qrCode: secret }],
    ticketTypeConfirmedSoldCount: { entry: 2, privateType: 9 },
    grossRevenueCents: 5000, payoutStatus: "pending", payoutAccount: secret, notes: secret,
    acceptedAttendees: ["member", { userId: "second-member", email: secret }],
    attendees: [
      { userId: "host", status: "Host", email: secret },
      { id: "primary", userId: "member", name: "Guest", displayName: nested,
        token: invite.token, email: secret, phone: secret, status: "Attending", plusGuestsAnonymousCount: 1 },
      { id: "child", userId: "child-account", invitedByGuestId: "primary", isAdditionalGuestInvite: true,
        name: "Plus one", phone: "+14125550123", email: secret, token: secret, status: "Attending" },
      { id: "unrelated", userId: "someone", name: "Other person", status: "Pending", token: "another-secret" },
      { id: "sibling", isAdditionalGuestInvite: true, invitedByGuestId: "unrelated",
        name: "Other contact", phone: secret, token: secret, status: "Maybe" },
    ],
    ...changes,
  };
}

// Exercise the real callable .run handlers with only local fixtures. Respect
// field projections so membership checks cannot rely on fields they never read.
function handlers(events, tickets = {}, liveEvents = events, pointers = new Map()) {
  const store = { tailgateEvents: events, ...tickets };
  function snap(id, row) {
    return { id, exists: !!row, ref: { id }, data: () => row, get: key => row[key] };
  }
  function query(rows) {
    return {
      where(key, op, value) {
        assert.ok(["in", "=="].includes(op));
        return query(rows.filter(([, row]) =>
          op === "in" ? value.includes(row[key]) : row[key] === value));
      },
      select(...keys) {
        return query(rows.map(([id, row]) => [id, Object.fromEntries(
          Object.entries(row).filter(([key]) => keys.includes(key))
        )]));
      },
      async get() { return { docs: rows.map(([id, row]) => snap(id, row)) }; },
      doc(id) { return { get: async () => snap(id, liveEvents[id]) }; },
    };
  }
  return install({
    collection(name) {
      if (name !== "eventGuestAccess") return query(Object.entries(store[name] || {}));
      return { doc: eventId => ({
        collection(child) {
          assert.equal(child, "viewers");
          return { doc: uid => ({
            get: async () => snap(uid, pointers.get(eventId + "/" + uid)),
            set: async data => pointers.set(eventId + "/" + uid, data),
          }) };
        },
      }) };
    },
    getAll: async (...refs) => refs.map(({ id }) => snap(id, liveEvents[id])),
  }, eventVisibility);
}

function request(data, uid) {
  return { data, auth: uid ? { uid } : undefined };
}

function assertPrivateFieldsRemoved(value) {
  assert.doesNotMatch(JSON.stringify(value), /never-return-this|invite-secret|another-secret|"(token|email|qrCode|notes|payoutAccount)":/);
}

test("public listing requires explicit open access and excludes expired, hidden and conflicting rows", async () => {
  const open = changes => event({ visibilityType: "open_free", ...changes });
  const api = handlers({
    free: open(), paid: open({ visibilityType: "open_paid" }), private: event(),
    unknown: open({ visibilityType: undefined }), hidden: open({ eventStatus: "Hidden" }),
    conflicted: open({ isPrivate: true }), restricted: open({ accessType: "invite-only" }),
    canceled: open({ canceledAt: new Date() }), draft: open({ status: "draft" }),
    expired: open({ dateTime: new Date(0) }), missing: open({ dateTime: null }),
  });
  const { events } = await api.listPublicTailgates.run(request({ uid: "host" }, "host"));
  assert.deepEqual(events.map(row => row.id).sort(), ["free", "paid"]);
  for (const row of events) {
    assert.equal(row.dateTime, start);
    assert.equal(row.rsvpsConfirmed, 3);
    for (const key of ["attendees", "acceptedAttendees", "coHostIds", "guestSummary", "grossRevenueCents", "payoutStatus"]) {
      assert.equal(key in row, false, key);
    }
    assertPrivateFieldsRemoved(row);
  }
});

test("public details allowlist nested fields without exposing the host manifest or guest contacts", async () => {
  const api = handlers({ show: event({ visibilityType: "open_paid" }) });
  const { event: row, canManage } = await api.getTailgateView.run(request({
    eventId: "show", manager: true, uid: "host", guestId: "primary", token: "wrong",
  }));
  assert.equal(canManage, false);
  assert.deepEqual(row.attendees, []);
  assert.equal(row.grossRevenueCents, undefined);
  assert.equal(row.acceptedAttendees, undefined);
  assert.deepEqual(row.location, { name: "Lot A", pin: { lat: 40, lng: -80 } });
  assert.deepEqual(row.expectations, { foodProvided: true });
  assert.deepEqual(row.ticketTypes, [{ id: "entry", name: "Entry", priceCents: 2500 }]);
  assert.deepEqual(row.ticketTypeConfirmedSoldCount, { entry: 2 });
  assert.deepEqual(row.coverImageUrls, ["https://example.com/image.jpg"]);
  assertPrivateFieldsRemoved(row);
});

test("invalid typed values never become nested event data", () => {
  const row = projectEvent("event", event({
    eventName: nested, hostId: nested, description: nested,
    locationCoords: { lat: 120, lng: -300 }, location: { displayLabel: nested, pin: nested },
    currency: nested, eventStatus: nested, coverImageUrls: [nested],
    capacity: nested, ticketSalesCloseAt: { toDate: nested }, ticketTypeConfirmedSoldCount: { entry: nested },
  }), { detail: true });
  assert.equal(row.eventName, "Tailgate");
  assert.equal(row.locationCoords, undefined);
  assert.deepEqual(row.ticketTypeConfirmedSoldCount, {});
  assertPrivateFieldsRemoved(row);
});

test("only the authenticated host or co-host receives management data", async () => {
  const api = handlers({ private: event() });
  for (const uid of ["host", "assistant"]) {
    const { canManage, event: row } = await api.getTailgateView.run(request({ eventId: "private" }, uid));
    assert.equal(canManage, true);
    assert.equal(row.grossRevenueCents, 5000);
    assert.deepEqual(row.guestSummary, { going: 3, pending: 1, maybe: 1 });
    assert.ok(row.coHostIds.every(value => value === uid));
    assertPrivateFieldsRemoved(row);
  }
  const data = { eventId: "private", uid: "host", hostId: "host", canManage: true, coHostIds: ["outsider"] };
  await assert.rejects(api.getTailgateView.run(request(data, "outsider")), { code: "not-found" });
});

test("an invite can view its own party only and cannot inherit the linked account", async () => {
  const pointers = new Map();
  const data = { private: event() };
  const api = handlers(data, {}, data, pointers);
  for (const uid of [undefined, "outsider"]) {
    const { canManage, event: row } = await api.getTailgateView.run(request(invite, uid));
    assert.equal(canManage, false);
    assert.equal(row.attendeeUserIds, undefined);
    assert.equal(row.acceptedAttendees, undefined);
    assert.equal(pointers.size, 0);
    assert.equal(row.guestSummary, undefined);
    assert.deepEqual(row.attendees, [
      { id: "primary", name: "Guest", status: "Attending", plusGuestsAnonymousCount: 1 },
      { id: "child", isAdditionalGuestInvite: true, invitedByGuestId: "primary",
        name: "Plus one", phone: "+14125550123", status: "Attending" },
    ]);
    assertPrivateFieldsRemoved(row);
  }
});

test("linked attendees see their own membership only and a plus-one cannot see the inviter", async () => {
  const pointers = new Map();
  const data = { private: event() };
  const api = handlers(data, {}, data, pointers);
  const lookup = uid => api.getTailgateView.run(request({ eventId: "private" }, uid));
  const { event: primary } = await lookup("member");
  assert.deepEqual(primary.attendeeUserIds, ["member"]);
  assert.deepEqual(primary.acceptedAttendees, ["member"]);
  assert.deepEqual(primary.attendees.map(row => row.id), ["primary", "child"]);
  const { event: plus } = await lookup("child-account");
  assert.equal(plus.allowGuestPlusOnInvite, false);
  assert.deepEqual(plus.attendees, [{
    id: "child", name: "Plus one", userId: "child-account", isAdditionalGuestInvite: true, status: "Attending",
  }]);
  assertPrivateFieldsRemoved([primary, plus]);
  assert.deepEqual([...pointers], [["private/member", { index: 1 }], ["private/child-account", { index: 2 }]]);
});

test("removed invitees lose access even with old tokens or leftover membership arrays", async () => {
  const removed = event();
  removed.attendees[1].status = "Removed";
  const api = handlers({ private: removed });
  await assert.rejects(api.getTailgateView.run(request(invite)), { code: "not-found" });
  await assert.rejects(api.getTailgateView.run(request({ eventId: "private" }, "member")), { code: "not-found" });
  assert.deepEqual(await api.getMyTailgateViews.run(request({}, "member")), { events: [] });
});

test("a removed legacy membership cannot open private details", async () => {
  const row = event({ attendees: [], acceptedAttendees: [{ userId: "member", status: " REMOVED " }] });
  const api = handlers({ private: row });
  await assert.rejects(api.getTailgateView.run(request({ eventId: "private" }, "member")), { code: "not-found" });
});

test("disabled and removed plus contacts stay private", async () => {
  for (const flag of ["disabled", "removed", "declined", "Not Attending", " not_going ", "not_attending", " REMOVED "]) {
    const record = event({ allowGuestPlusOnInvite: flag !== "disabled" });
    if (flag !== "disabled") record.attendees[2].status = flag;
    const api = handlers({ private: record });
    const { event: row } = await api.getTailgateView.run(request(invite));
    assert.deepEqual(row.attendees.map(guest => guest.id), ["primary"]);
    assertPrivateFieldsRemoved(row);
  }
});

test("missing events, mismatched invites and unrelated users have the same denial", async () => {
  const api = handlers({ private: event() });
  const lookup = (data, uid) => api.getTailgateView.run(request(data, uid));
  for (const data of [
    { eventId: "private" }, { eventId: "private", guestId: "primary" }, { ...invite, eventId: "missing" },
    { ...invite, guestId: "unrelated" }, { ...invite, token: "wrong" }, { ...invite, token: "" },
    { ...invite, token: "x".repeat(1025) }, { eventId: "private", token: invite.token },
  ]) {
    await assert.rejects(lookup(data), { code: "not-found", message: "Tailgate not found or invitation required." });
  }
  await assert.rejects(lookup({ eventId: "private", guestId: "unrelated" }, "member"), { code: "not-found" });
  for (const data of [
    { eventId: "" }, { eventId: "nested/event/child" }, { eventId: ["private"] },
    { ...invite, guestId: nested }, { ...invite, token: [invite.token] },
  ]) {
    await assert.rejects(lookup(data), { code: "invalid-argument" });
  }
});

for (const [collection, accountField, statuses] of [
  ["tickets", "attendeeUserId", ["valid", "checked_in"]],
  ["tailgateTickets", "userId", ["confirmed"]],
  ["ticketPurchases", "buyerUserId", ["confirmed"]],
]) {
  test("Paid membership via " + collection + " requires ownership and a qualifying status", async () => {
    const cases = [...statuses, "canceled", "pending", "refunded", "void", null];
    const paid = event({ visibilityType: "open_paid" });
    const events = Object.fromEntries(cases.map((_, i) => ["show" + i, paid]));
    const rows = cases.map((status, i) => ({
      tailgateId: "show" + i, status, [accountField]: "owner", qrToken: secret,
    }));
    const api = handlers(events, { [collection]: rows });
    for (const [i, status] of cases.entries()) {
      const lookup = uid => api.getTailgateView.run(request({ eventId: "show" + i, uid: "owner" }, uid));
      const visitor = await lookup("outsider");
      assert.deepEqual(visitor.event.attendees, []);
      assert.equal(visitor.event.attendeeUserIds, undefined);
      assertPrivateFieldsRemoved(visitor);
      const result = await lookup("owner");
      if (!statuses.includes(status)) {
        assert.equal(result.event.attendeeUserIds, undefined);
        assert.deepEqual(result.event.attendees, []);
        continue;
      }
      assert.equal(result.canManage, false);
      assert.deepEqual(result.event.attendeeUserIds, ["owner"]);
      assert.deepEqual(result.event.attendees, [{ userId: "owner", status: "Attending" }]);
      assertPrivateFieldsRemoved(result);
    }
    const dashboard = await api.getMyTailgateViews.run(request({}, "owner"));
    assert.deepEqual(dashboard.events.map(row => row.id).sort(), statuses.map((_, i) => "show" + i));
    assertPrivateFieldsRemoved(dashboard);
  });
}

test("a stale ticket cannot grant dashboard or detail access after an event goes private or closes", async () => {
  for (const record of [event(), event({ visibilityType: "open_paid", isPrivate: true }),
    event({ visibilityType: "open_paid", status: "canceled" })]) {
    const api = handlers({ private: record }, { tickets: [
      { attendeeUserId: "buyer", status: "valid", tailgateId: "private" },
    ] });
    await assert.rejects(api.getTailgateView.run(request({ eventId: "private" }, "buyer")), { code: "not-found" });
    assert.deepEqual(await api.getMyTailgateViews.run(request({}, "buyer")), { events: [] });
  }
});

test("dashboard uses auth, rechecks membership, drops deleted events, and omits contact lists", async () => {
  const related = {
    owned: event({ hostId: "member" }), cohosted: event({ coHostIds: ["member"] }),
    invited: event(), legacy: event({ attendees: [], acceptedAttendees: [{ userId: "member" }] }),
    removed: event(), deleted: event(),
    public: event({ visibilityType: "open_free", attendees: [], acceptedAttendees: [] }),
  };
  const live = { ...related, removed: event({ attendees: [], acceptedAttendees: [] }) };
  delete live.deleted;
  const api = handlers(related, {}, live);
  await assert.rejects(api.getMyTailgateViews.run(request({ uid: "member" })), { code: "unauthenticated" });
  const { events } = await api.getMyTailgateViews.run(request({ uid: "host" }, "member"));
  assert.deepEqual(events.map(row => row.id).sort(), ["cohosted", "invited", "legacy", "owned"]);
  for (const row of events) {
    assert.equal("guestSummary" in row, ["owned", "cohosted"].includes(row.id));
    assert.deepEqual(row.attendeeUserIds, ["member"]);
    assert.ok(row.attendees.every(guest => guest.userId === "member" && !guest.phone));
  }
  assertPrivateFieldsRemoved(events);
});
