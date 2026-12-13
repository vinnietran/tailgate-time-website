import { Link } from "react-router-dom";
import AppShell from "../components/AppShell";
import { IconCheckin, IconChevronLeft, IconUser } from "../components/Icons";
import { useAuth } from "../hooks/useAuth";
import { useDashboardTailgates } from "../hooks/useDashboardTailgates";
import { formatDateTimeRange } from "../utils/format";
import { getEventStatus } from "../utils/tailgate";

export default function CheckinHub() {
  const { user } = useAuth();
  const { upcomingTailgates, pastTailgates, loading, error } = useDashboardTailgates(user?.uid);
  const active = upcomingTailgates.filter(event => event.relationship !== "attending");
  const past = pastTailgates.filter(event =>
    event.relationship !== "attending" && getEventStatus(event) !== "cancelled"
  );
  function eventLinks(items: typeof active) {
    return items.map(event => {
      const paid = event.visibilityType === "open_paid";
      const privateEvent = event.visibilityType === "private";
      const path = paid ? "/checkin" : privateEvent ? "?panel=guests" : "";
      return (
        <Link key={event.id} to={`/tailgates/${event.id}${path}`}>
          {paid ? <IconCheckin /> : <IconUser />}
          <div>
            <strong>{event.name}</strong>
            <span>{formatDateTimeRange(event.startDateTime, event.endDateTime, event.timeZone)}</span>
            <b>{paid ? "Check in tickets" : privateEvent ? "Guest list" : "View attendance"}</b>
          </div>
          <IconChevronLeft className="host-forward" />
        </Link>
      );
    });
  }

  return (
    <AppShell header={<div className="simple-header"><h1>Check in guests</h1></div>}>
      <section className="gd-checkin">
        {loading ? <p role="status">Loading your tailgates…</p> : error ? <p role="alert">{error}</p> : (
          <>
            <h2>Live and upcoming</h2>
            {active.length ? eventLinks(active) : <p>No upcoming tailgates to manage.</p>}
            {past.length > 0 && <details><summary>Past tailgates ({past.length})</summary>{eventLinks(past)}</details>}
          </>
        )}
      </section>
    </AppShell>
  );
}
