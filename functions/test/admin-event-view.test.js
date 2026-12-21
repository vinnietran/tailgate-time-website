const { test } = require("node:test");
const assert = require("node:assert/strict");
const { install } = require("../event-views");

const { viewerFor } = require("./metrics-viewer");
const viewer = viewerFor("staff");

function fixture(data) {
  const reads = [];
  const db = {
    collection(name) {
      assert.equal(name, "tailgateEvents");
      return {
        doc(id) {
          reads.push(id);
          return { get: async () => ({ data: () => data }) };
        }
      };
    }
  };
  return { reads, ...install(db, () => false) };
}

test("admin view checks authentication and the server claim before any event lookup", async () => {
  const { getAdminTailgateView, reads } = fixture({ hostId: "host" });
  const data = { eventId: "event", admin: true, metricsViewer: true, uid: "staff", guestId: "guest", token: "secret" };
  for (const auth of [undefined, { token: { admin: true } }]) {
    await assert.rejects(getAdminTailgateView.run({ auth, data }), { code: "unauthenticated" });
  }
  for (const claim of [undefined, false, 1, "true"]) {
    const auth = { ...viewer, token: { ...viewer.token, admin: true, metricsViewer: claim } };
    await assert.rejects(getAdminTailgateView.run({ auth, data }), { code: "permission-denied" });
  }
  assert.deepEqual(reads, []);
});

test("another admin or viewer cannot use the private event endpoint", async () => {
  const { getAdminTailgateView, reads } = fixture({});
  const data = { eventId: "event", auth: viewer };
  for (const auth of [
    { ...viewer, uid: "another-account" },
    { ...viewer, uid: "another-admin", token: { ...viewer.token, admin: true } },
    { ...viewer, token: { ...viewer.token, email: "another@example.test" } },
    { ...viewer, token: { ...viewer.token, aud: "unknown-project" } },
    { ...viewer, token: { ...viewer.token, email: undefined } },
    { ...viewer, token: { admin: true } }
  ]) {
    await assert.rejects(getAdminTailgateView.run({ auth, data }), { code: "permission-denied" });
  }
  assert.deepEqual(reads, []);
});

test("a signed metrics viewer can inspect an invite-only event without becoming a guest", async () => {
  const api = fixture({ visibilityType: "private", hostId: "host", attendees: [] });
  const request = { auth: viewerFor("reader"), data: { eventId: "event" } };
  const { event, canManage } = await api.getAdminTailgateView.run(request);
  assert.equal(event.visibilityType, "private");
  assert.equal(event.attendees, undefined);
  assert.equal(canManage, false);
  await assert.rejects(api.getTailgateView.run(request), { code: "not-found" });
});

test("admin view accepts one document ID and handles deleted events", async () => {
  const { getAdminTailgateView, reads } = fixture(undefined);
  const lookup = eventId => getAdminTailgateView.run({ auth: viewer, data: { eventId } });
  for (const id of [undefined, {}, 5, "", " ", ".", "..", "one/sub/two", "a".repeat(513)]) {
    await assert.rejects(lookup(id), { code: "invalid-argument" });
  }
  await assert.rejects(lookup("removed"), { code: "not-found" });
  assert.deepEqual(reads, ["removed"]);
});

test("private admin detail includes counts but no guest, invitation or management data", async () => {
  const { getAdminTailgateView, reads } = fixture({
    eventName: "Game day", visibilityType: "private", hostId: "host",
    coHostIds: ["secret-cohost"], grossRevenueCents: 999, payoutAccount: "secret",
    attendees: [{ id: "primary", userId: "secret-guest", token: "secret-invite", status: "Attending",
      phone: "secret", plusGuestsAnonymousCount: 1 }],
    attendeeUserIds: ["secret-guest"], acceptedAttendees: ["secret-guest"],
    location: { name: "Lot 4", phone: "secret" }, expectations: { foodProvided: true, notes: "secret" }
  });
  for (const uid of ["staff", "host", "secret-guest"]) {
    const { event, canManage } = await getAdminTailgateView.run({
      auth: viewerFor(uid),
      data: { eventId: "event", guestId: "primary", token: "secret-invite", canManage: true }
    });
    assert.equal(canManage, false);
    assert.equal(event.id, "event");
    assert.equal(event.eventName, "Game day");
    assert.equal(event.visibilityType, "private");
    assert.equal(event.confirmedCount, 2);
    assert.deepEqual(event.expectations, { foodProvided: true });
    assert.deepEqual(event.location, { name: "Lot 4" });
    assert.doesNotMatch(JSON.stringify(event), /secret|attendees|acceptedAttendees|attendeeUserIds|coHostIds|guestSummary|grossRevenueCents/);
  }
  assert.deepEqual(reads, ["event", "event", "event"]);
});

test("admin detail supports public and cancelled events without changing the ordinary guest route", async () => {
  for (const visibilityType of ["open_paid", "open_free"]) {
    const { getAdminTailgateView } = fixture({ visibilityType });
    const view = await getAdminTailgateView.run({ auth: viewer, data: { eventId: "open" } });
    assert.equal(view.event.visibilityType, visibilityType);
    assert.equal(view.canManage, false);
  }
  const api = fixture({ accessType: "invite-only", cancelledAt: new Date() });
  const request = { auth: viewer, data: { eventId: "private" } };
  const { event } = await api.getAdminTailgateView.run(request);
  assert.equal(event.visibilityType, "private");
  assert.equal(event.status, "cancelled");
  await assert.rejects(api.getTailgateView.run(request), { code: "not-found" });
});
