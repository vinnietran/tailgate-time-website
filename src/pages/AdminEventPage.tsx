import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { MetricProblem, MetricWorkspace } from "../components/MetricWorkspace";
import { useAuth } from "../hooks/useAuth";
import { fetchAdminEvent } from "../lib/adminMetricDetails";
import { formatCurrencyFromCentsExact, formatDateTimeRange } from "../utils/format";
import { visibilityLabel } from "../utils/metricLinks";

type EventResult = Awaited<ReturnType<typeof fetchAdminEvent>>;

function EventOverview({ event, snapshot }: EventResult) {
  const visibility = event?.visibilityType ?? snapshot?.visibilityType;
  const paid = visibility === "open_paid";
  const start = event?.startDateTime ? new Date(event.startDateTime) : snapshot?.startTime;
  const end = event?.endDateTime ? new Date(event.endDateTime) : undefined;
  const canceled = snapshot?.isCancelled || [event?.status, event?.eventStatus].some(status => /^cancel(l)?ed$/i.test(status ?? ""));
  const cover = event?.coverImageUrl;
  const [imageFailed, setImageFailed] = useState(false);
  const location = event?.locationSummary || event?.stadiumName;
  const confirmed = paid ? event?.confirmedPaidCount ?? snapshot?.confirmedPaidCount :
    event?.rsvpsConfirmed ?? snapshot?.rsvpCount;
  const facts = [
    [paid ? "Confirmed tickets" : "Confirmed guests", confirmed?.toLocaleString() ?? "Unknown"],
    ["Capacity", event?.capacity?.toLocaleString()],
    ["Estimated attendance", snapshot?.estimatedSize?.toLocaleString()],
    ["Feed posts", snapshot?.feedPostsCount.toLocaleString()],
    ["Gross revenue", paid && snapshot && formatCurrencyFromCentsExact(snapshot.grossRevenueCents)],
    ["Platform fees", paid && snapshot && formatCurrencyFromCentsExact(snapshot.platformFeeRevenueCents)]
  ] as const;
  return (
    <>
      <article className="metric-event">
        {cover && /^https:\/\//i.test(cover) && !imageFailed &&
          <img src={cover} referrerPolicy="no-referrer" alt="" onError={() => setImageFailed(true)} />}
        <div className="metric-heading">
          <p>Admin view · Read only</p>
          <h1>{event?.eventName ?? snapshot?.titleSnapshot}</h1>
          <span>Hosted by {event?.hostName ?? snapshot?.hostDisplayNameSnapshot}</span>
          <div className="metric-tags">
            <span className="metric-badge">{visibilityLabel(visibility)}</span>
            {canceled && <span className="metric-cancelled">Canceled</span>}
          </div>
          <strong>{formatDateTimeRange(start, end, event?.timeZone)}</strong>
          {location && <span>{location}</span>}
        </div>
      </article>
      {!event && <p className="metric-notice" role="status">Showing the dashboard summary. Verified metrics access is required for the full event description and location.</p>}
      <section className="metric-results">
        <h2>Event overview</h2>
        <dl className="metric-facts">
          {facts.map(([label, value]) => value && <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
        {event?.description && <div className="metric-about"><h2>About the tailgate</h2><p>{event.description}</p></div>}
      </section>
    </>
  );
}

function EventDetails({ id }: { id: string }) {
  const [data, setData] = useState<EventResult>();
  const [error, setError] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setError(null);
    fetchAdminEvent(id).then(result => {
      if (current) setData(result);
    }).catch(failure => {
      if (current) setError(failure);
    });
    return () => { current = false; };
  }, [id, attempt]);
  return (
    <MetricWorkspace>
      {data ? <EventOverview {...data} /> : error
        ? <MetricProblem error={error} retry={() => setAttempt(value => value + 1)} />
        : <p role="status">Loading tailgate…</p>}
    </MetricWorkspace>
  );
}

export default function AdminEventPage() {
  const { user } = useAuth();
  const { id = "" } = useParams();
  return <EventDetails key={user?.uid + ":" + id} id={id} />;
}
