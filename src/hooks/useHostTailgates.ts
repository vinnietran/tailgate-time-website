import { useDashboardTailgates } from "./useDashboardTailgates";

export function useHostTailgates(hostUserId?: string) {
  const dashboard = useDashboardTailgates(hostUserId);
  const { loading, error } = dashboard;
  const tailgates = dashboard.tailgates.filter(event => event.relationship === "hosting");

  const now = new Date();
  const upcomingTailgates = tailgates.filter(
    (tailgate) => tailgate.startDateTime >= now && tailgate.status !== "cancelled"
  );
  const pastTailgates = tailgates.filter(
    (tailgate) => tailgate.startDateTime < now || tailgate.status === "cancelled"
  );

  const totalTicketsSold = tailgates.reduce(
    (sum, tailgate) => sum + (tailgate.ticketsSold ?? 0),
    0
  );

  return {
    tailgates,
    upcomingTailgates,
    pastTailgates,
    totalTicketsSold,
    loading,
    error,
    counts: {
      upcoming: upcomingTailgates.length,
      past: pastTailgates.length,
      total: tailgates.length
    }
  };
}
