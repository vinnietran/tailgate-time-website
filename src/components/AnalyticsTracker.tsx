import { applyPageMetadata } from "../utils/pageMetadata";
import { useEffect, useRef } from "react";
import { matchPath, useLocation } from "react-router-dom";
import { trackPageView } from "../lib/firebase";

declare global {
  interface Window {
    fbq?: (...args: unknown[]) => void;
  }
}

const isMetaPixelEnabled =
  import.meta.env.MODE === "tailgatetime-prod" &&
  import.meta.env.VITE_FIREBASE_PROJECT_ID === "tailgatetime-prod";

function getAnalyticsPageTitle(pathname: string) {
  const routes: Array<{ path: string; title: string }> = [
    { path: "/", title: "TailgateTime Home" },
    { path: "/login", title: "TailgateTime Login" },
    { path: "/dashboard", title: "TailgateTime Host Dashboard" },
    { path: "/dashboard/host-page", title: "Your Host Page | TailgateTime" },
    { path: "/hosts/:slug", title: "Host | TailgateTime" },
    { path: "/tailgates/new", title: "Create Tailgate" },
    { path: "/account", title: "Account & Payouts" },
    { path: "/account/payout-history", title: "Payout History" },
    { path: "/account/notifications", title: "Notification Preferences" },
    { path: "/account/change-password", title: "Change Password" },
    { path: "/tailgates/:id/edit", title: "Edit Tailgate" },
    { path: "/tailgates/:id/checkin", title: "Tailgate Check-in" },
    { path: "/tailgates/:id/feed", title: "Tailgate Feed" },
    { path: "/tailgates/:id", title: "Tailgate Details" },
    { path: "/checkin", title: "Check-in Hub" },
    { path: "/messages", title: "Messages" },
    { path: "/discover", title: "Discover Tailgates" },
    { path: "/about", title: "About | TailgateTime" },
    { path: "/user-guide", title: "User Guide" },
    { path: "/admin/spotlight", title: "Admin Spotlight" },
    { path: "/admin/metrics", title: "Admin Metrics" },
    { path: "/admin/metrics/:metric", title: "Metric details" },
    { path: "/admin/ticket-analytics", title: "Paid Event Analytics" },
    { path: "/admin/ops", title: "Admin Ops" }
  ];

  const match = routes.find((route) =>
    matchPath({ path: route.path, end: true }, pathname)
  );

  return match?.title ?? "TailgateTime";
}

export default function AnalyticsTracker() {
  const location = useLocation();
  const initialMetaPixelPathRef = useRef<string | null>(null);

  useEffect(() => {
    const pagePath = location.pathname;
    const pageTitle = getAnalyticsPageTitle(location.pathname);

    applyPageMetadata(location.pathname, pageTitle);
    // Do not send event page views from these admin reports.
    if (pagePath.startsWith("/admin/metrics/") ||
        (matchPath("/tailgates/:id", pagePath) && new URLSearchParams(location.search).get("view") === "admin")) return;
    trackPageView(pagePath);

    if (location.search || location.hash || !isMetaPixelEnabled || typeof window.fbq !== "function") {
      return;
    }

    if (initialMetaPixelPathRef.current === null) {
      initialMetaPixelPathRef.current = pagePath;
      return;
    }

    if (initialMetaPixelPathRef.current === pagePath) {
      return;
    }

    initialMetaPixelPathRef.current = pagePath;
    window.fbq("track", "PageView");
  }, [location.hash, location.pathname, location.search]);

  return null;
}
