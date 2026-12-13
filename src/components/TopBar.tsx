import { useLocation } from "react-router-dom";
import HeaderActions from "./HeaderActions";

export default function TopBar({ firstName }: { firstName: string }) {
  const { pathname } = useLocation();
  const Heading = pathname === "/dashboard" ? "h1" : "p";
  return (
    <div className="top-bar-inner">
      <Heading className="gd-greeting">Welcome back, <strong>{firstName}</strong></Heading>
      <HeaderActions />
    </div>
  );
}
