"use strict";

const { HttpsError, onCall } = require("firebase-functions/v2/https");
const { timingSafeEqual } = require("node:crypto");
const { requireMetricsViewer } = require("./metrics-access");

const list = value => Array.isArray(value) ? value : [];
const text = (...args) => args.find(value => typeof value === "string" && value.trim())?.trim();
const number = (...args) => args.find(value => typeof value === "number" && Number.isFinite(value));
const scalar = value => typeof value === "string" || typeof value === "boolean" || Number.isFinite(value);
const fields = (record, keys) => Object.fromEntries(keys.split(" ")
  .filter(key => scalar(record?.[key])).map(key => [key, record[key]]));
const hostId = data => text(data.hostId, data.hostUserId, data.ownerId, data.createdByUid);
const attendeeUid = a => typeof a === "string" ? a : text(a?.userId, a?.uid, a?.attendeeUserId, a?.linkedUserId);
const guestStatus = guest => String(guest?.status || "").trim().toLowerCase().replace(/_/g, " ");
const inactive = guest => ["not attending", "not going", "removed", "declined"].includes(guestStatus(guest));
const manages = (event, uid) => !!uid && (uid === hostId(event) || list(event.coHostIds).includes(uid));
const memberships = ["attendeeUserIds", "attendeesUserIds", "goingUserIds", "invitedUserIds",
  "pendingUserIds", "rsvpUserIds", "rsvpPendingUserIds", "acceptedAttendees"];

function iso(value) {
  const date = typeof value?.toDate === "function" ? value.toDate() : (
    typeof value?.seconds === "number" ? new Date(value.seconds * 1000) :
    typeof value === "string" || Number.isFinite(value) ? new Date(value) : value
  );
  return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function coords(...options) {
  for (const obj of options) {
    const lat = number(obj?.lat, obj?.latitude);
    const lng = number(obj?.lng, obj?.longitude);
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
  }
}

function partyCounts(data) {
  const result = { going: 0, pending: 0, maybe: 0 };
  for (const guest of list(data.attendees)) {
    if (!guest || (hostId(data) && attendeeUid(guest) === hostId(data))) continue;
    const status = String(guest.status || "").trim().toLowerCase();
    if (["host", "not attending", "not_attending", "not going", "not_going", "declined", "removed"].includes(status)) continue;
    if (status === "maybe") result.maybe++;
    else if (["pending", "invited", "undecided"].includes(status)) result.pending++;
    else result.going += 1 + Math.max(0, Math.floor(number(guest.plusGuestsAnonymousCount,
      guest.plusGuestsNoContactCount, guest.additionalGuestCount, 0)));
  }
  return result;
}

// Never spread a source event or an unfiltered nested object into an API response.
function projectEvent(id, data, { detail = false, manager = false, uid } = {}) {
  const start = iso(data.dateTime ?? data.startDateTime ?? data.startAt ?? data.eventDateTime ?? data.startsAt ?? data.eventDate);
  const end = iso(data.endDateTime ?? data.endAt ?? data.eventEndAt ?? data.tailgateEndAt ?? data.endDate);
  const loc = data.location;
  const pin = coords(data.locationCoords, loc?.pin, loc?.coords, loc?.coordinates, loc);
  const summary = text(data.locationSummary, loc, loc?.displayLabel, loc?.address, loc?.formattedAddress,
    loc?.name, data.displayLocation, data.venueName, data.address);
  const count = partyCounts(data);
  const confirmed = Math.max(count.going, number(data.rsvpsConfirmed, data.confirmedCount, data.attendeeCount, 0));
  const covers = [...new Set([data.coverImageUrl, data.coverPhotoUrl, data.heroImageUrl, data.cover?.url,
    data.bannerImageUrl, data.imageUrl, data.media?.coverImageUrl, ...list(data.coverImageUrls),
    ...list(data.coverImages), ...list(data.imageUrls)].map(v => text(v, v?.url, v?.downloadUrl))
    .filter(v => v && !/^(?:javascript|data|file):/i.test(v)))].slice(0, 10);
  const prices = list(data.ticketTypes).filter(t => t && typeof t === "object").slice(0, 10)
    .map(t => fields(t, "id name description priceCents currency quantityAvailable availableQuantity capacity quantity ticketCapacity totalAvailable maxTickets sortOrder isActive"));
  const output = {
    id, eventName: text(data.eventName, data.name, data.title) || "Tailgate",
    hostId: hostId(data), hostName: text(data.hostName, data.hostDisplayName, data.hostDisplayNameSnapshot,
      data.host?.displayName, data.host?.name, data.hostProfile?.displayName, data.displayName) || "Host",
    dateTime: start, startDateTime: start, endDateTime: end,
    description: text(data.description, data.eventDescription, data.summary, data.details),
    teamName: text(data.teamName, data.team, data.teamLabel, data.matchup, list(data.teamNames)[0]),
    stadiumName: text(data.stadiumName, data.stadium, data.venueName, data.venue),
    locationSummary: summary, locationCoords: pin,
    location: loc && typeof loc === "object" ? {
      ...fields(loc, "displayLabel name address formattedAddress formatted placeId description city state"),
      ...(pin ? { pin } : {})
    } : summary,
    coverImageUrl: covers[0], coverImageUrls: detail ? covers : undefined,
    ticketTypes: prices, capacity: number(data.capacity, data.maxGuests, data.ticketCapacity),
    ticketPriceCents: number(data.ticketPriceCents, data.priceCents, data.ticketPrice),
    confirmedPaidCount: number(data.confirmedPaidCount, data.ticketsSold, data.soldCount),
    currency: text(data.currency, data.ticketCurrency) || "USD",
    ticketSalesCloseAt: iso(data.ticketSalesCloseAt ?? data.ticketSalesCutoffAt ?? data.salesCloseAt),
    rsvpsConfirmed: confirmed, confirmedCount: confirmed,
    ...fields(data, "visibilityType status eventStatus timeZone ticketSalesCloseDaysBefore ticketSalesCutoffDays eventDurationHours durationHours eventDurationMinutes durationMinutes")
  };
  if (detail) {
    output.ticketTypeConfirmedSoldCount = Object.fromEntries(prices.filter(t =>
      typeof t.id === "string" && Number.isFinite(data.ticketTypeConfirmedSoldCount?.[t.id]))
      .map(t => [t.id, data.ticketTypeConfirmedSoldCount[t.id]]));
    output.expectations = fields(data.expectations, "foodProvided alcoholProvided byobWelcome familyFriendly musicLoud grillAvailable restroomNearby musicLiveDj musicGameDayPlaylist musicBandSet musicCountryHits musicHipHopHits musicNoPreference drinkByob drinkWaterSoda drinkBeerSelection drinkCraftCocktails drinkPremiumSpirits drinkDryFriendly amenityLawnGames amenityTvWall amenityShadedSetup amenityPowerAccess amenityFamilyZone amenityClimateControl");
    output.eventTargetTime = iso(data.eventTargetTime ?? data.gameTime);
    output.schedulePublished = data.schedulePublished === true;
    output.timelineEnabled = output.schedulePublished || (manager && data.timelineEnabled === true);
    output.allowGuestPlusOnInvite = data.allowGuestPlusOnInvite === true;
    output.maxAdditionalGuestsPerInvite = number(data.maxAdditionalGuestsPerInvite);
  }
  if (manager) {
    output.coHostIds = list(data.coHostIds).includes(uid) ? [uid] : [];
    output.guestSummary = count;
    output.rsvpsPending = Math.max(count.pending, number(data.rsvpsPending, data.pendingCount, 0));
    Object.assign(output, fields(data, "grossRevenueCents platformFeeRevenueCents purchaseCount confirmedPurchaseCount checkedInCount payoutStatus payoutSent paidOut"));
  }
  return output;
}

function matchesToken(value, supplied) {
  if (typeof value !== "string" || !value || typeof supplied !== "string" || !supplied || supplied.length > 1024) return false;
  const a = Buffer.from(value);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

function viewer(data, uid, input = {}) {
  const attendees = list(data.attendees);
  const row = input.guestId ? attendees.find(a => a?.id === input.guestId &&
    (matchesToken(a.token, input.token) || (uid && attendeeUid(a) === uid))) :
    uid && attendees.find(a => attendeeUid(a) === uid);
  if (row) return guestStatus(row) !== "removed" ? row : undefined;
  if (!input.guestId && uid && memberships.some(key => list(data[key]).some(a => attendeeUid(a) === uid && guestStatus(a) !== "removed"))) {
    return { userId: uid, status: "Attending" };
  }
}

function visibleGuestRecords(data, guest, uid, detail) {
  if (!guest) return [];
  const own = fields(guest, "id name displayName status isAdditionalGuestInvite plusGuestsAnonymousCount plusGuestsNoContactCount additionalGuestCount");
  if (uid && attendeeUid(guest) === uid) own.userId = uid;
  const result = [own];
  if (detail && data.visibilityType === "private" && data.allowGuestPlusOnInvite === true && typeof own.id === "string" && own.id && !own.isAdditionalGuestInvite) {
    for (const g of list(data.attendees)) {
      if (g?.isAdditionalGuestInvite === true && g.invitedByGuestId === own.id &&
          !inactive(g)) {
        result.push(fields(g, "id name displayName phone status isAdditionalGuestInvite invitedByGuestId"));
      }
    }
  }
  return result;
}

const ticketSources = [
  ["tickets", "attendeeUserId", ["valid", "checked_in"]],
  ["tailgateTickets", "userId", ["confirmed"]],
  ["ticketPurchases", "buyerUserId", ["confirmed"]]
];
async function ticketIds(db, uid) {
  const results = await Promise.all(ticketSources.map(async ([collection, field, statuses]) => {
    const rows = await db.collection(collection).where(field, "==", uid).select("tailgateId", "status").get();
    return rows.docs.filter(d => statuses.includes(d.get("status"))).map(d => d.get("tailgateId"));
  }));
  return new Set(results.flat().filter(id => typeof id === "string"));
}

function scopedView(id, data, uid, params, ticket, isPublic, detail) {
  const canManage = manages(data, uid);
  // A ticket never grants access after an event becomes private.
  ticket = !!uid && ticket && data.visibilityType === "open_paid" && !!isPublic(data);
  const matched = viewer(data, uid, params);
  const guest = ticket && (!matched || inactive(matched))
    ? { userId: uid, status: "Attending" } : matched;
  if (!canManage && !guest && !ticket && !(detail && isPublic(data))) return null;
  const event = projectEvent(id, data, { detail, manager: canManage, uid });
  if (detail && guest?.isAdditionalGuestInvite === true) event.allowGuestPlusOnInvite = false;
  event.attendees = visibleGuestRecords(data, guest || (ticket && { userId: uid, status: "Attending" }), uid, detail);
  if (uid && (ticket || (guest && attendeeUid(guest) === uid))) event.attendeeUserIds = [uid];
  if (guest && uid && list(data.acceptedAttendees).some(a => attendeeUid(a) === uid && guestStatus(a) !== "removed")) event.acceptedAttendees = [uid];
  return { event, canManage };
}

function validateEventId(eventId) {
  if (typeof eventId !== "string" || !eventId.trim() || eventId.length > 512 ||
      eventId.includes("/") || eventId === "." || eventId === "..") {
    throw new HttpsError("invalid-argument", "Invalid tailgate link.");
  }
}

function install(db, eventVisibility) {
  const options = { region: "us-central1", invoker: "public", maxInstances: 10, timeoutSeconds: 30 };
  const source = db.collection("tailgateEvents");
  return {
    listPublicTailgates: onCall(options, async () => {
      const docs = await source.where("visibilityType", "in", ["open_free", "open_paid"]).get();
      const events = [];
      const now = Date.now();
      for (const doc of docs.docs) {
        const data = doc.data();
        if (!eventVisibility(data)) continue;
        const row = projectEvent(doc.id, data);
        if (!row.startDateTime || Date.parse(row.endDateTime || row.startDateTime) < now) continue;
        events.push(row);
      }
      return { events };
    }),
    getAdminTailgateView: onCall(options, async request => {
      requireMetricsViewer(request);
      const { eventId } = request.data || {};
      validateEventId(eventId);
      const data = (await source.doc(eventId).get()).data();
      if (!data) throw new HttpsError("not-found", "Tailgate not found.");

      // Do not resolve a guest or manager role, even when the admin is also the host.
      const event = projectEvent(eventId, data, { detail: true });
      if (data.canceledAt || data.cancelledAt || data.isCancelled === true || data.isCanceled === true) {
        event.status = "cancelled";
      }
      if (data.isPrivate === true || /^(invite[ _-]only|private)$/i.test(text(data.accessType))) {
        event.visibilityType = "private";
      }
      return { event, canManage: false };
    }),
    getTailgateView: onCall(options, async request => {
      const { eventId, guestId, token } = request.data || {};
      validateEventId(eventId);
      if ((guestId != null && typeof guestId !== "string") || (token != null && typeof token !== "string")) {
        throw new HttpsError("invalid-argument", "Invalid tailgate link.");
      }
      const uid = request.auth?.uid;
      const data = (await source.doc(eventId).get()).data();
      if (data) {
        const args = { guestId, token };
        const ticket = uid && data.visibilityType === "open_paid" && eventVisibility(data)
          ? (await ticketIds(db, uid)).has(eventId) : false;
        const result = scopedView(eventId, data, uid, args, ticket, eventVisibility, true);
        if (result) {
          // A rule can verify a single entry by index but cannot search a list of
          // maps. Cache the position only. Rules always check the current UID in
          // the live event, so a stale index cannot confer membership.
          if (uid && !result.canManage && !eventVisibility(data)) {
            const index = list(data.attendees).findIndex(guest =>
              attendeeUid(guest) === uid && guestStatus(guest) !== "removed");
            if (index >= 0) {
              const pointer = db.collection("eventGuestAccess").doc(eventId).collection("viewers").doc(uid);
              if ((await pointer.get()).data()?.index !== index) await pointer.set({ index });
            }
          }
          return result;
        }
      }
      throw new HttpsError("not-found", "Tailgate not found or invitation required.");
    }),
    getMyTailgateViews: onCall(options, async request => {
      const uid = request.auth?.uid;
      if (!uid) throw new HttpsError("unauthenticated", "Sign in to see your events.");
      // Older events store membership in arrays of objects. Match these on the
      // server, and recheck the live document before returning any event.
      const [relations, tickets] = await Promise.all([
        source.select("hostId", "hostUserId", "ownerId", "createdByUid", "coHostIds", "attendees", ...memberships).get(),
        ticketIds(db, uid)
      ]);
      const refs = relations.docs.filter(row => {
        const data = row.data();
        return manages(data, uid) || viewer(data, uid) || tickets.has(row.id);
      }).map(row => row.ref);
      const events = [];
      for (let i = 0; i < refs.length; i += 100) {
        const docs = await db.getAll(...refs.slice(i, i + 100));
        for (const doc of docs) {
          if (!doc.exists) continue;
          const data = doc.data();
          const view = scopedView(doc.id, data, uid, {}, tickets.has(doc.id), eventVisibility, false);
          if (view) events.push(view.event);
        }
      }
      return { events };
    })
  };
}

module.exports = { install, projectEvent, scopedView, ticketIds };
