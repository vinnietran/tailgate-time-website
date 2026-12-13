import { Link } from "react-router-dom";
import { IconCheckin, IconChevronLeft, IconPayout, IconUser } from "./Icons";

const actions = [
  { label: "Check in guests", to: "/checkin", icon: <IconCheckin /> },
  { label: "My Host Page", to: "/dashboard/host-page", icon: <IconUser /> },
  { label: "View payouts", to: "/account", icon: <IconPayout /> }
];

export default function QuickActionsBar() {
  return (
    <nav className="host-tools" aria-label="Hosting tools">
      {actions.map((action) => (
        <Link key={action.to} to={action.to}>
          <span>{action.icon}</span>
          {action.label}
          <IconChevronLeft className="host-forward" />
        </Link>
      ))}
    </nav>
  );
}
