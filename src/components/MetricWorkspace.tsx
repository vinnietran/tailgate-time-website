import { useEffect, useRef, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { IconChevronLeft } from "./Icons";
import AppShell from "./AppShell";
import "../styles/metric-details.css";

export function MetricWorkspace({ children }: { children: ReactNode }) {
  const { state, pathname } = useLocation();
  const navigate = useNavigate();
  const heading = useRef<HTMLElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <AppShell header={<div className="metric-back">
      {state?.fromMetrics ? (
        <button type="button" onClick={() => navigate(-1)}>
          <IconChevronLeft />{state.fromList ? "Back to results" : "Platform Metrics"}
        </button>
      ) : (
        <Link to="/admin/metrics"><IconChevronLeft />Platform Metrics</Link>
      )}
    </div>}>
      <section ref={heading} tabIndex={-1} aria-label="Metric details" className="metric-workspace">
        {children}
      </section>
    </AppShell>
  );
}

export function MetricProblem({ error, retry }: { error: unknown; retry: () => void }) {
  const code = (error as { code?: string })?.code;
  const denied = code === "functions/permission-denied" || code === "permission-denied";
  const missing = code === "functions/not-found";
  return (
    <div className="metric-notice" role="alert">
      <strong>{denied ? "Verified admin access required" : missing ? "Tailgate unavailable" : "Couldn’t load these details"}</strong>
      <p>{denied ? "This account can open the dashboard, but needs verified metrics access for these records." :
        missing ? "This event may have been deleted." : "Check your connection and try again."}</p>
      {!missing && <button type="button" className="secondary-button" onClick={retry}>Try again</button>}
    </div>
  );
}
