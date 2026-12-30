import { Link } from "react-router-dom";

export function DiscoverIntro() {
  return (
    <p>
      Find free and ticketed tailgates by city, team, stadium or host.{" "}
      <Link to="/customers">Meet the hosts</Link> or <Link to="/features">plan your own tailgate</Link>.
    </p>
  );
}
