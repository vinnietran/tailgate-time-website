import { Link, NavLink } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import AppearanceButton from "./AppearanceButton";

export function PublicTopNav() {
  const { user } = useAuth();
  return (
    <header className="game-nav">
      <div className="game-nav-row">
        <Link to="/" className="game-brand">
          <img width="36" height="36" src="/images/pennant.svg" alt="" />
          TailgateTime
        </Link>
        <nav aria-label="Public site">
          <NavLink to="/" end>Home</NavLink>
          <NavLink to="/discover">Discover</NavLink>
          <NavLink to="/features">Features</NavLink>
          <NavLink to="/pricing">Pricing</NavLink>
          <NavLink to="/about">About</NavLink>
        </nav>
        <div className="game-actions">
          {!import.meta.env.SSR && <AppearanceButton />}
          {user ? <Link to="/dashboard" className="gd-link solid">My Dashboard</Link> : (
            <>
              <Link to="/login?mode=login" className="gd-link">Log in</Link>
              <Link to="/login?mode=signup" className="gd-link solid">Sign up</Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
