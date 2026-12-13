import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import AppShell from "../components/AppShell";
import TopBar from "../components/TopBar";
import QuickActionsBar from "../components/QuickActionsBar";
import { IconCalendar, IconChevronLeft, IconLocation, IconUser } from "../components/Icons";
import TailgateCard from "../components/TailgateCard";
import { useAuth } from "../hooks/useAuth";
import { useDashboardTailgates, type DashboardTailgate } from "../hooks/useDashboardTailgates";
import { useDashboardSpotlight } from "../hooks/useDashboardSpotlight";
import { useUserProfile } from "../hooks/useUserProfile";
import { useHostProfile } from "../hooks/useHostProfile";
import { formatDateTimeRange, getFirstName } from "../utils/format";
import {
  buildTailgatePricingSummary,
  formatTicketPricingLabel,
  getEventStatus,
  getVisibilityLabel
} from "../utils/tailgate";

type TimeframeFilter = "upcoming" | "past";
type QuickFilter = "all" | "hosting" | "paidOut" | "attending";

const HOST_PAGE_ANNOUNCEMENT_VERSION = "host-page-v2";

function isCancelledStatus(status?: string) {
  const raw = (status ?? "").toLowerCase();
  return raw === "cancelled" || raw === "canceled" || raw.startsWith("cancel");
}

function isHostLikeRelationship(relationship: string) {
  return relationship === "hosting" || relationship === "co_hosting";
}

function FeaturedEvent({ event }: { event: DashboardTailgate }) {
  const hosting = isHostLikeRelationship(event.relationship);
  const privateEvent = event.visibilityType === "private";
  const paid = event.visibilityType === "open_paid";
  const detailsPath = `/tailgates/${event.id}`;
  const status = getEventStatus(event);
  const pricing = paid ? buildTailgatePricingSummary(event) : null;
  const price = formatTicketPricingLabel(pricing, pricing?.hasVariablePricing ? "range" : "single");
  const counts = paid
    ? [["Sold", event.ticketsSold ?? 0], ["Capacity", event.capacity ?? "—"], ["Price", price ?? "—"]]
    : [["Going", event.rsvpsConfirmed ?? 0], ["Pending", event.rsvpsPending ?? 0], ["Capacity", event.capacity ?? "—"]];

  return (
    <div className="host-feature-content">
      <div className="host-feature-role">
        <span>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <path d="M2 1.8a.8.8 0 0 1 1.6 0V2c3.6-2.5 7.5 2.3 10.4 0v7c-3 2-6.8-2.4-10.4 0v5a.8.8 0 0 1-1.6 0z" />
          </svg>
          {event.relationship === "co_hosting" ? "Co-hosting" : hosting ? "Hosting" : "Attending"}
        </span>
        <strong>{status === "live" ? "Live now" : getVisibilityLabel(event.visibilityType)}</strong>
      </div>
      <h3>{event.name}</h3>
      <p className="host-meta">
        <IconCalendar />
        {formatDateTimeRange(event.startDateTime, event.endDateTime, event.timeZone)}
      </p>
      <p className="host-meta"><IconLocation />{event.locationSummary ?? "Location TBD"}</p>
      {hosting && (
        <div className="host-feature-guests">
          {privateEvent || paid ? (
            <Link to={privateEvent ? `${detailsPath}?panel=guests` : `${detailsPath}/checkin`}>
              {privateEvent ? "Guest list" : "Check in guests"}
              <IconChevronLeft className="host-forward" />
            </Link>
          ) : <h4>Guest list</h4>}
          <dl>
            {counts.map(([label, value]) => (
              <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
            ))}
          </dl>
        </div>
      )}
      <div className="host-feature-actions">
        {hosting && (
          <Link className="secondary-button" to={privateEvent ? `${detailsPath}?panel=invite` : `${detailsPath}/promote`}>
            <IconUser size={18} />
            {privateEvent ? "Invite guests" : "Share event"}
          </Link>
        )}
        <Link className="primary-button" to={detailsPath}>
          {hosting ? "Manage tailgate" : "View tailgate"}
        </Link>
      </div>
    </div>
  );
}

export default function HostDashboard() {
  const { user } = useAuth();
  const { profile } = useUserProfile(user?.uid);
  const { cards: spotlightCards, error: spotlightError } = useDashboardSpotlight();
  const displayName = profile?.displayName ?? user?.displayName;
  const email = profile?.email ?? user?.email;
  const firstName = getFirstName(displayName ?? email);
  const { upcomingTailgates, pastTailgates, loading, error } = useDashboardTailgates(user?.uid);
  const { profile: hostProfile } = useHostProfile(Boolean(user));
  const hostPagePromptStorageKey = user?.uid
    ? `tt.feature-announcement.${HOST_PAGE_ANNOUNCEMENT_VERSION}.${user.uid}`
    : null;
  const [hostPagePromptDismissed, setHostPagePromptDismissed] = useState(true);

  useEffect(() => {
    if (!hostPagePromptStorageKey) {
      setHostPagePromptDismissed(true);
      return;
    }
    try {
      setHostPagePromptDismissed(window.localStorage.getItem(hostPagePromptStorageKey) === "1");
    } catch {
      setHostPagePromptDismissed(false);
    }
  }, [hostPagePromptStorageKey]);

  const dismissHostPagePrompt = () => {
    try {
      if (hostPagePromptStorageKey) window.localStorage.setItem(hostPagePromptStorageKey, "1");
    } catch {
      // Dismiss for this page even if the browser blocks persistent storage.
    }
    setHostPagePromptDismissed(true);
  };

  const [timeframeFilter, setTimeframeFilter] = useState<TimeframeFilter>("upcoming");
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");
  const [spotlightIndex, setSpotlightIndex] = useState(0);
  const timeframeTailgates = useMemo(
    () => (timeframeFilter === "upcoming" ? upcomingTailgates : pastTailgates),
    [pastTailgates, upcomingTailgates, timeframeFilter]
  );

  const quickFilterCounts = useMemo(
    () => ({
      hosting: timeframeTailgates.filter((tailgate) => isHostLikeRelationship(tailgate.relationship)).length,
      attending: timeframeTailgates.filter((tailgate) => tailgate.relationship === "attending")
        .length,
      paidOut: timeframeTailgates.filter(
        (tailgate) =>
          isHostLikeRelationship(tailgate.relationship) &&
          tailgate.visibilityType === "open_paid" &&
          tailgate.payoutStatus === "sent"
      ).length
    }),
    [timeframeTailgates]
  );

  const activeTailgates = useMemo(() => {
    const base = timeframeTailgates;

    if (quickFilter === "hosting") {
      return base.filter((tailgate) => isHostLikeRelationship(tailgate.relationship));
    }
    if (quickFilter === "attending") {
      return base.filter((tailgate) => tailgate.relationship === "attending");
    }
    if (quickFilter === "paidOut") {
      return base.filter(
        (tailgate) =>
          isHostLikeRelationship(tailgate.relationship) &&
          tailgate.visibilityType === "open_paid" &&
          tailgate.payoutStatus === "sent"
      );
    }
    return base;
  }, [quickFilter, timeframeTailgates]);

  const toggleQuickFilter = (nextFilter: Exclude<QuickFilter, "all">) => {
    setQuickFilter((current) => (current === nextFilter ? "all" : nextFilter));
  };
  const goToPreviousSpotlight = () => {
    setSpotlightIndex(Math.max(0, currentSpotlight - 1));
  };
  const goToNextSpotlight = () => {
    setSpotlightIndex(Math.min(spotlightCards.length - 1, currentSpotlight + 1));
  };
  const nextTailgate = upcomingTailgates.find((tailgate) => !isCancelledStatus(tailgate.status));
  const currentSpotlight = Math.min(spotlightIndex, Math.max(0, spotlightCards.length - 1));
  const spotlight = spotlightCards[currentSpotlight];

  const timeframeLabel = timeframeFilter === "upcoming" ? "upcoming" : "past";
  const emptyState =
    quickFilter === "hosting"
      ? {
          title: `You are not hosting any ${timeframeLabel} tailgates yet.`,
          action: "/tailgates/new",
          actionLabel: "Create a tailgate"
        }
      : quickFilter === "attending"
      ? {
          title: `You are not attending any ${timeframeLabel} tailgates yet.`,
          action: "/discover",
          actionLabel: "Discover tailgates"
        }
      : quickFilter === "paidOut"
      ? {
          title: `You have no ${timeframeLabel} paid-out tailgates.`,
          action: "/account",
          actionLabel: "View payouts"
        }
      : timeframeFilter === "upcoming"
      ? {
          title: "You are not hosting or attending any upcoming tailgates yet.",
          action: "/tailgates/new",
          actionLabel: "Create your first tailgate"
        }
      : {
          title: "You are not hosting or attending any past tailgates yet.",
          action: "/tailgates/new",
          actionLabel: "Plan a new tailgate"
        };

  return (
    <AppShell header={<TopBar firstName={firstName} />} showHeaderActions={false}>
      <div className="host-home">
        <div className="host-lead">
          <article className="host-feature" aria-label="Your next tailgate">
            <h2 className="host-visually-hidden">Your Next Tailgate</h2>
            <img
              className="host-feature-image"
              src={nextTailgate?.coverImageUrl || "/images/lot-at-sunset.jpg"}
              alt=""
              onError={(event) => {
                if (event.currentTarget.getAttribute("src") !== "/images/lot-at-sunset.jpg") {
                  event.currentTarget.src = "/images/lot-at-sunset.jpg";
                }
              }}
            />
            {loading ? (
              <p className="host-feature-content" role="status">Loading your next tailgate…</p>
            ) : nextTailgate ? (
              <FeaturedEvent event={nextTailgate} />
            ) : (
              <div className="host-feature-content">
                <h3>{error ? "Your schedule is unavailable." : "Plan your next tailgate"}</h3>
                <p>Pick a time and a meeting spot, then invite your guests.</p>
                <div className="host-feature-actions">
                  <Link className="secondary-button" to="/discover">Discover tailgates</Link>
                  <Link className="primary-button" to="/tailgates/new">Create Tailgate</Link>
                </div>
              </div>
            )}
          </article>
          <aside className="host-side">
            <QuickActionsBar />
            {hostProfile && !hostPagePromptDismissed && (
              <section className="host-page-notice" aria-labelledby="host-page-announcement-title">
                <button type="button" aria-label="Dismiss Host Page announcement" onClick={dismissHostPagePrompt}>×</button>
                <h2 id="host-page-announcement-title">
                  {hostProfile.publicPageSetupCompleted ? "Personalize your Host Page" : "Set up your Host Page"}
                </h2>
                <p>Share your photos and upcoming tailgates with one link.</p>
                <div>
                  <Link to="/dashboard/host-page" onClick={dismissHostPagePrompt}>
                    {hostProfile.publicPageSetupCompleted ? "Customize Host Page" : "Set Up My Host Page"}
                  </Link>
                  <a href={`/hosts/${hostProfile.slug}`} target="_blank" rel="noreferrer" onClick={dismissHostPagePrompt}>View Page</a>
                </div>
              </section>
            )}
            {spotlightError && <p role="alert">{spotlightError}</p>}
            {spotlight && (
              <section className="host-spotlight" aria-label="TailgateTime Spotlight">
                <div className="host-spotlight-heading">
                  <h2>Spotlight</h2>
                  {spotlightCards.length > 1 && (
                    <>
                      <button type="button" disabled={!currentSpotlight} onClick={goToPreviousSpotlight} aria-label="Previous spotlight slide">
                        <IconChevronLeft />
                      </button>
                      <button type="button" disabled={currentSpotlight >= spotlightCards.length - 1} onClick={goToNextSpotlight} aria-label="Next spotlight slide">
                        <IconChevronLeft className="host-forward" />
                      </button>
                    </>
                  )}
                </div>
                <div aria-live="polite" aria-atomic="true">
                  {spotlight.imageSrc && <img src={spotlight.imageSrc} alt="" loading="lazy" />}
                  {spotlight.badge && <strong>{spotlight.badge}</strong>}
                  <h3>{spotlight.title}</h3>
                  <p>{spotlight.description}</p>
                  {spotlight.ctaLabel && spotlight.ctaTarget && (
                    spotlight.ctaType === "external_url" ? (
                      <a href={spotlight.ctaTarget} target="_blank" rel="noreferrer">{spotlight.ctaLabel}</a>
                    ) : spotlight.ctaType === "route" ? (
                      <Link to={spotlight.ctaTarget}>{spotlight.ctaLabel}</Link>
                    ) : null
                  )}
                </div>
                {spotlightCards.length > 1 && (
                  <div className="host-spotlight-dots" role="group" aria-label="Spotlight slides">
                    {spotlightCards.map((card, index) => (
                      <button key={card.id} type="button" aria-label={`Go to spotlight ${index + 1}`}
                        aria-pressed={index === currentSpotlight} onClick={() => setSpotlightIndex(index)} />
                    ))}
                  </div>
                )}
              </section>
            )}
          </aside>
        </div>

        <section className="host-collection">
          <div className="host-collection-heading">
            <h2>My Tailgates</h2>
            <div className="host-tabs" role="tablist" aria-label="Tailgate timeframe">
              {(["upcoming", "past"] as const).map((timeframe) => (
                <button
                  key={timeframe}
                  id={`host-tab-${timeframe}`}
                  type="button"
                  role="tab"
                  aria-selected={timeframeFilter === timeframe}
                  aria-controls="host-event-list"
                  tabIndex={timeframeFilter === timeframe ? 0 : -1}
                  onClick={() => setTimeframeFilter(timeframe)}
                  onKeyDown={(event) => {
                    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const target = event.key === "Home" ? "upcoming" : event.key === "End" ? "past"
                      : timeframe === "past" ? "upcoming" : "past";
                    setTimeframeFilter(target);
                    document.getElementById(`host-tab-${target}`)?.focus();
                  }}
                >
                  {timeframe === "upcoming" ? "Upcoming" : "Past"}
                </button>
              ))}
            </div>
            <div className="host-filters">
              <button
                type="button"
                className={`stat-pill ${quickFilter === "hosting" ? "active" : ""}`}
                aria-pressed={quickFilter === "hosting"}
                onClick={() => toggleQuickFilter("hosting")}
              >
                {quickFilterCounts.hosting} Hosting
              </button>
              <button
                type="button"
                className={`stat-pill ${quickFilter === "paidOut" ? "active" : ""}`}
                aria-pressed={quickFilter === "paidOut"}
                onClick={() => toggleQuickFilter("paidOut")}
              >
                {quickFilterCounts.paidOut} Paid Out
              </button>
              <button
                type="button"
                className={`stat-pill ${quickFilter === "attending" ? "active" : ""}`}
                aria-pressed={quickFilter === "attending"}
                onClick={() => toggleQuickFilter("attending")}
              >
                {quickFilterCounts.attending} Attending
              </button>
            </div>
          </div>

          <div id="host-event-list" role="tabpanel" aria-labelledby={`host-tab-${timeframeFilter}`} aria-busy={loading}>
            {loading ? (
              <div className="host-events">
                {Array.from({ length: 2 }).map((_, index) => (
                  <div key={index} className="host-event skeleton" />
                ))}
              </div>
            ) : error ? (
              <div className="error-banner">
                {error}
              </div>
            ) : activeTailgates.length > 0 ? (
              <div className="host-events">
                {activeTailgates.map((tailgate) => (
                  <TailgateCard
                    key={tailgate.id}
                    event={tailgate}
                    isHost={isHostLikeRelationship(tailgate.relationship)}
                    hostLabel={tailgate.relationship === "co_hosting" ? "Co-hosting" : "Hosting"}
                  />
                ))}
              </div>
            ) : (
              <div className="host-empty">
                <p>{emptyState.title}</p>
                <Link className="primary-button" to={emptyState.action}>
                  {emptyState.actionLabel}
                </Link>
              </div>
            )}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
