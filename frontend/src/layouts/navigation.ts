import { BriefcaseBusiness, LayoutDashboard, type LucideIcon, MessageSquare, UserRound } from "lucide-react";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Match the path exactly (needed for "/"). */
  end?: boolean;
}

/**
 * Primary navigation. Only routes that exist are listed: feature pages add their entry here in
 * the phase that builds them, so the shell never links to a placeholder.
 */
export const NAV_ITEMS: readonly NavItem[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/jobs", label: "Jobs", icon: BriefcaseBusiness },
  { to: "/assistant", label: "Assistant", icon: MessageSquare },
  { to: "/profile", label: "Profile", icon: UserRound },
];
