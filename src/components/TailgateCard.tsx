import { useState } from "react";
import { Link } from "react-router-dom";
import { TailgateEvent } from "../types";
import { formatCurrencyFromCents, formatDateTimeRange } from "../utils/format";
import {
  buildTailgatePricingSummary,
  estimateHostPayout,
  formatTicketPricingLabel,
  getEventStatus,
  getVisibilityLabel
} from "../utils/tailgate";
import { IconCalendar, IconCopy, IconLocation } from "./Icons";

export default function TailgateCard({
  event,
  isHost,
  hostLabel = "Hosting"
}: {
  event: TailgateEvent;
  isHost?: boolean;
  hostLabel?: string;
}) {
  const [copyStatus, setCopyStatus] = useState("");
  const detailsPath = `/tailgates/${event.id}`;
  const copyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${detailsPath}`);
      setCopyStatus("Link copied");
    } catch {
      setCopyStatus("Couldn’t copy the link. Open the event and copy its address.");
    }
  };
  const status = getEventStatus(event);
  const visibilityLabel = getVisibilityLabel(event.visibilityType);
  const pricingSummary = buildTailgatePricingSummary(event);
  const payout = estimateHostPayout({
    ticketsSold: event.ticketsSold,
    ticketPriceCents: event.ticketPriceCents,
    grossRevenueCents: event.grossRevenueCents,
    purchaseCount: event.purchaseCount,
    platformFeeCents: event.platformFeeRevenueCents
  });
  const ticketPricingLabel =
    formatTicketPricingLabel(pricingSummary, pricingSummary?.hasVariablePricing ? "range" : "single") ??
    "Ticket pricing unavailable";
  const statusLabel = status.charAt(0).toUpperCase() + status.slice(1);

  const showEdit = isHost === true && (status === "upcoming" || status === "live");
  const showCheckIn =
    isHost === true && event.visibilityType === "open_paid" && status !== "cancelled";
  const showHostMetrics = isHost === true;
  const isPaid = event.visibilityType === "open_paid";
  const showPaidOutChip = isHost === true && isPaid && event.payoutStatus === "sent";
  const showPromotion =
    isHost === true &&
    (event.visibilityType === "open_free" || event.visibilityType === "open_paid");

  return (
    <article className="host-event">
      <div className="host-event-heading">
        <span>{isHost ? hostLabel : "Attending"}</span>
        <span>{visibilityLabel}</span>
        <span className={status === "cancelled" ? "host-cancelled" : undefined}>{statusLabel}</span>
        {showPaidOutChip ? <span>Paid out</span> : null}
      </div>
      <h3><Link to={detailsPath}>{event.name}</Link></h3>
      <p className="host-meta">
        <IconCalendar />
        {formatDateTimeRange(event.startDateTime, event.endDateTime, event.timeZone)}
      </p>
      <p className="host-meta">
        <IconLocation />
        {event.locationSummary ?? "Location TBD"}
      </p>
      {showHostMetrics ? (
        <div className="host-event-totals">
          {isPaid ? (
            <>
              <strong>{event.ticketsSold ?? 0} / {event.capacity ?? "—"} sold · {ticketPricingLabel}</strong>
              {event.payoutStatus === "sent"
                ? "Payout sent"
                : `${formatCurrencyFromCents(payout.payout)} estimated host payout`}
            </>
          ) : (
            <>
              <strong>{event.rsvpsConfirmed ?? 0} confirmed · {event.rsvpsPending ?? 0} pending</strong>
              {event.capacity ? `${event.capacity} max guests` : "No capacity limit"}
            </>
          )}
        </div>
      ) : null}
      <div className="host-event-actions">
        <Link to={detailsPath}>View details</Link>
        {showEdit && <Link to={`${detailsPath}/edit`}>Edit</Link>}
        {showCheckIn && <Link to={`${detailsPath}/checkin`}>Open check-in</Link>}
        {showPromotion && <Link to={`${detailsPath}/promote`}>Share event</Link>}
        {showEdit && event.visibilityType === "private" && (
          <Link to={`${detailsPath}?panel=invite`}>Invite guests</Link>
        )}
        <button type="button" onClick={copyShareLink} aria-label="Copy share link" title="Copy share link">
          <IconCopy />
        </button>
      </div>
      {copyStatus && <p role="status">{copyStatus}</p>}
    </article>
  );
}
