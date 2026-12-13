import { localPreview, switchPreview } from "../data/mockUser";
import AppearanceButton from "./AppearanceButton";
import { useEffect, useRef, useState } from "react";
import { signOut } from "firebase/auth";
import { Link, useNavigate } from "react-router-dom";
import { IconBell, IconUser } from "./Icons";
import { useAuth } from "../hooks/useAuth";
import { useUnreadNotificationsCount } from "../hooks/useUnreadNotificationsCount";
import { auth } from "../lib/firebase";

export default function HeaderActions() {
  const navigate = useNavigate();
  const { user, isAdmin } = useAuth();
  const unreadCount = useUnreadNotificationsCount(user?.uid);
  const [menuOpen, setMenuOpen] = useState(false);
  const [logoutPending, setLogoutPending] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const unreadBadgeLabel = unreadCount > 99 ? "99+" : String(unreadCount);
  const notificationsAriaLabel =
    unreadCount > 0
      ? `Notifications (${unreadCount} unread)`
      : "Notifications";

  useEffect(() => {
    if (!menuOpen) return;

    const trigger = accountMenuRef.current?.querySelector("button");
    const menuItems = Array.from(accountMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
    menuItems[0]?.focus();

    const handlePointerDown = (event: MouseEvent) => {
      if (!accountMenuRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        trigger?.focus();
      } else if (event.key === "Tab") {
        setMenuOpen(false);
      } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const current = menuItems.findIndex(item => item === document.activeElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? menuItems.length - 1 :
          (current + (event.key === "ArrowDown" ? 1 : -1) + menuItems.length) % menuItems.length;
        menuItems[next]?.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const handleLogout = async () => {
    if (localPreview) return switchPreview(true);
    setLogoutPending(true);
    try {
      if (auth) {
        await signOut(auth);
      }
      navigate("/login", { replace: true });
    } catch (logoutFailure) {
      console.error("Failed to log out", logoutFailure);
    } finally {
      setLogoutPending(false);
      setMenuOpen(false);
    }
  };

  return (
    <div className="gd-tools">
      <Link className="game-brand" to="/">
        <img width="30" height="30" src="/images/pennant.svg" alt="" />TailgateTime
      </Link>
      <div className="top-bar-actions">
        <div className="action-cluster">
          <AppearanceButton />
          <button
            className="icon-button icon-button-with-badge"
            aria-label={notificationsAriaLabel}
            onClick={() => navigate("/messages")}
          >
            <IconBell />
            {unreadCount > 0 ? (
              <span className="icon-button-badge" aria-hidden>
                {unreadBadgeLabel}
              </span>
            ) : null}
          </button>
          <div className="account-menu" ref={accountMenuRef}>
            <button
              className="icon-button"
              aria-label="Account"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((current) => !current)}
            >
              <IconUser />
            </button>
            {menuOpen ? (
              <div className="account-menu-dropdown" role="menu" aria-label="Account menu">
                <button
                  type="button"
                  className="account-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    navigate("/account");
                  }}
                >
                  View profile
                </button>
                {isAdmin ? (
                  <>
                    <button
                      type="button"
                      className="account-menu-item"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        navigate("/admin/ops");
                      }}
                    >
                      Ops console
                    </button>
                    <button
                      type="button"
                      className="account-menu-item"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        navigate("/admin/spotlight");
                      }}
                    >
                      Spotlight editor
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  className="account-menu-item danger"
                  role="menuitem"
                  onClick={() => void handleLogout()}
                  disabled={logoutPending}
                >
                  {logoutPending ? "Logging out..." : "Logout"}
                </button>
              </div>
            ) : null}
          </div>
        </div>
        <button
          className="primary-button" aria-label="Create Tailgate"
          onClick={() => navigate("/tailgates/new")}
        >
          <svg width="20" height="20" viewBox="0 0 20 20" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" aria-hidden><path d="M10 3v14M3 10h14"/></svg>
          <span>Create<span className="long-create"> Tailgate</span></span>
        </button>
      </div>
    </div>
  );
}
