import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router-dom";
import { IconChevronLeft } from "../components/Icons";
import { MetricProblem, MetricWorkspace } from "../components/MetricWorkspace";
import { useAuth } from "../hooks/useAuth";
import { fetchMetricRows, type MetricQuery, type MetricRow } from "../lib/adminMetricDetails";
import { formatCurrencyFromCentsExact as money } from "../utils/format";
import { adminEventPath, metricPath, metrics, visibilityLabel, type Metric } from "../utils/metricLinks";

const dateLabel = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

function summary(row: MetricRow, metric: Metric) {
  if (row.userId) return "Hosted tailgates";
  if (row.quantity !== undefined) {
    const tickets = row.quantity.toLocaleString() + (row.quantity === 1 ? " ticket" : " tickets");
    if (metric === "refunds") return money(row.refundCents) + " refunded · " + tickets;
    if (metric === "fees") return money(row.feeCents) + " fees · " + tickets;
    return tickets + " · " + money(row.grossCents);
  }
  const event = row.snapshot;
  if (!event) return null;
  if (metric === "pending" || metric === "failed") return "Payout " + event.payoutStatus;
  if (metric === "posts") return event.feedPostsCount.toLocaleString() + (event.feedPostsCount === 1 ? " post" : " posts");
  if (metric === "size") return event.estimatedSize?.toLocaleString() + " estimated";
  if (event.visibilityType === "open_paid") return event.confirmedPaidCount.toLocaleString() + " paid";
  return event.rsvpCount == null ? null : event.rsvpCount.toLocaleString() + " confirmed";
}

function Row({ item, metric }: { item: MetricRow; metric: Metric }) {
  const path = item.userId ? metricPath("host", { host: item.userId }) :
    item.eventId ? adminEventPath(item.eventId) : null;
  const detail = summary(item, metric);
  const action = item.userId ? "Joined" : metric === "created" ? "Created" :
    metric === "refunds" ? "Refunded" : item.quantity != null ? "Confirmed" : "";
  const content = <>
    <span className="metric-description">
      <strong>{item.name}</strong>
      {item.hostName && <span>Hosted by {item.hostName}</span>}
      <span>{item.date ? [action, dateLabel.format(new Date(item.date))].filter(Boolean).join(" ") : "Date unavailable"}</span>
    </span>
    <span className="metric-context">
      {item.visibility && <span className="metric-badge">{visibilityLabel(item.visibility)}</span>}
      {item.snapshot?.isCancelled && <span className="metric-cancelled">Canceled</span>}
      {detail && <span>{detail}</span>}
    </span>
    {path && <IconChevronLeft size={18} />}
  </>;
  return <li>{path
    ? <Link className="metric-row" to={path} state={{ fromMetrics: true, fromList: true }}>{content}</Link>
    : <div className="metric-row">{content}</div>}
  </li>;
}

function Results({ metric, host, days }: MetricQuery) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const [rows, setRows] = useState<MetricRow[]>([]);
  const [cursor, setCursor] = useState<string | null>();
  const [request, setRequest] = useState<{ after?: string }>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>();
  const search = params.get("q") ?? "";
  const group = metric === "stripe" || metric === "users" ? "people" :
    ["gross", "tickets", "fees", "refunds"].includes(metric) ? "transactions" : "tailgates";

  useEffect(() => {
    let current = true;
    async function load() {
      setLoading(true);
      setError(null);
      let next = request.after;
      try {
        // Some filtered batches are empty. Keep the work per click bounded,
        // and keep a continuation even when no records match this batch.
        for (let i = 0; i < 4; i++) {
          const batch = await fetchMetricRows({ metric, host, days }, next);
          if (!current) return;
          if (batch.rows.length || !batch.cursor || i === 3) {
            setRows(previous => request.after ? previous.concat(batch.rows) : batch.rows);
            setCursor(batch.cursor);
            break;
          }
          next = batch.cursor;
        }
      } catch (failure) {
        if (current) setError(failure);
      } finally {
        if (current) setLoading(false);
      }
    }
    void load();
    return () => { current = false; };
  }, [metric, host, days, request]);

  const needle = search.trim().toLocaleLowerCase();
  const now = Date.now();
  const isUpcoming = (row: MetricRow) => !!row.snapshot && !row.snapshot.isCancelled &&
    !!row.date && Date.parse(row.date) >= now;
  const visible = rows.filter(row => [row.name, row.hostName]
    .some(value => value?.toLocaleLowerCase().includes(needle)))
    .sort((a, b) => {
      const upcoming = isUpcoming(a);
      if (upcoming !== isUpcoming(b)) return upcoming ? -1 : 1;
      const byDate = (a.date ?? "").localeCompare(b.date ?? "");
      return (upcoming ? byDate : -byDate) || a.name.localeCompare(b.name);
    });
  const title = metric === "host" && rows[0]?.hostName ? "Tailgates by " + rows[0].hostName : metrics[metric];
  const filterable = metric === "tailgates" || metric === "open_free" || metric === "open_paid" || metric === "private";
  return (
    <MetricWorkspace>
      <header className="metric-heading">
        {days && <p>Last {days} days · UTC</p>}
        <h1>{title}</h1>
        <span>{group === "people" ? "Choose a person to see the tailgates they host." :
          group === "transactions" ? "Choose a transaction to open its tailgate." :
          "Open a tailgate to review the event and its attendance."}</span>
      </header>
      {filterable && <nav className="metric-tabs" aria-label="Tailgate visibility">
        {(["tailgates", "private", "open_free", "open_paid"] as const).map(type =>
          <Link key={type} replace state={state} to={metricPath(type)} aria-current={type === metric ? "page" : undefined}>
            {type === "tailgates" ? "All" : visibilityLabel(type)}
          </Link>)}
      </nav>}
      <div className="metric-results">
        <div className="metric-toolbar">
          <label>Search {cursor ? "loaded " : ""}{group}
            <input type="search" value={search} maxLength={100} placeholder={group === "people" ? "Name" : "Event or host name"}
              onChange={event => {
                const next = new URLSearchParams(params);
                if (event.target.value) next.set("q", event.target.value); else next.delete("q");
                setParams(next, { replace: true, state });
              }} />
          </label>
          <span role="status">{loading ? "Loading…" :
            visible.length.toLocaleString() + (visible.length === 1 ? " result" : " results") + (cursor ? " loaded" : "")}</span>
        </div>
        {visible.length > 0 && <ul className="metric-list">
          {visible.map(row => <Row key={row.id} item={row} metric={metric} />)}
        </ul>}
        {!loading && !error && !visible.length && <div className="metric-notice">
          <strong>{needle ? "No matches" : cursor ? "No matches in this batch" : "No " + group + " found"}</strong>
          {needle && <p>Try a different search.</p>}
        </div>}
        {!!error && <MetricProblem error={error} retry={() => setRequest({ ...request })} />}
        {cursor && !error && <button className="secondary-button" type="button" disabled={loading}
          onClick={() => setRequest({ after: cursor })}>{loading ? "Loading…" : "Load more"}</button>}
      </div>
    </MetricWorkspace>
  );
}

export default function AdminMetricList() {
  const { user } = useAuth();
  const { metric } = useParams();
  const [params] = useSearchParams();
  if (!metric || !Object.prototype.hasOwnProperty.call(metrics, metric)) return <Navigate replace to="/admin/metrics" />;
  const host = metric === "host" ? params.get("host") ?? undefined : undefined;
  const days = ["users", "created", "gross", "tickets"].includes(metric) && params.has("days")
    ? params.get("days") === "7" ? 7 : 30 : undefined;
  return <Results key={[user?.uid, metric, host, days].join(":")} metric={metric as Metric} host={host} days={days} />;
}
