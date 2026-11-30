import { BriefcaseBusiness, Menu } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, NavLink, Outlet } from "react-router";

import { PageContainer } from "../components/layout/Page";
import { Button } from "../components/ui/Button";
import { cx } from "../components/ui/cx";
import { Dialog, DialogContent, DialogTrigger } from "../components/ui/Dialog";
import { HealthStatus } from "../features/health/HealthStatus";
import { SessionDialog } from "../features/session/SessionDialog";
import { useSession } from "../session/SessionProvider";
import { NAV_ITEMS, type NavItem } from "./navigation";

/** Tailwind's `md` breakpoint: desktop navigation from here up, the drawer below it. */
const DESKTOP_QUERY = "(min-width: 48rem)";

function Brand() {
  return (
    <Link to="/" className="flex shrink-0 items-center gap-2.5 rounded-control text-fg">
      <span className="flex size-8 items-center justify-center rounded-lg bg-brand-600 text-white shadow-card">
        <BriefcaseBusiness className="size-4.5" aria-hidden="true" />
      </span>
      <span className="text-base font-semibold tracking-tight">Career Agent</span>
    </Link>
  );
}

function NavLinks({ items, layout, onNavigate }: { items: readonly NavItem[]; layout: "bar" | "list"; onNavigate?: () => void }) {
  return (
    <ul className={cx("flex", layout === "bar" ? "items-center gap-1" : "flex-col gap-1")}>
      {items.map(({ to, label, icon: Icon, end }) => (
        <li key={to}>
          <NavLink
            to={to}
            end={end}
            onClick={onNavigate}
            className={({ isActive }) =>
              cx(
                "flex items-center gap-2 rounded-control font-medium transition-colors duration-150",
                layout === "bar" ? "h-9 px-3 text-sm" : "h-11 px-3 text-base",
                isActive ? "bg-brand-50 text-brand-700" : "text-fg-muted hover:bg-ink-100 hover:text-fg",
              )
            }
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            {label}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

/** Below `md`: a menu button opening a left drawer (focus-trapped, Escape/overlay close). */
function MobileNav({ items }: { items: readonly NavItem[] }) {
  const [open, setOpen] = useState(false);

  // If the viewport grows to desktop while the drawer is open, close it (the bar nav takes over).
  useEffect(() => {
    if (!open || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(DESKTOP_QUERY);
    const close = () => query.matches && setOpen(false);
    close();
    query.addEventListener("change", close);
    return () => query.removeEventListener("change", close);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Open navigation" className="-ml-2 md:hidden">
          <Menu aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent title="Navigation" side="left">
        <nav aria-label="Main" className="mt-6">
          <NavLinks items={items} layout="list" onNavigate={() => setOpen(false)} />
        </nav>
        <div className="mt-auto border-t border-line pt-5">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-fg-subtle">Status</p>
          <HealthStatus variant="compact" />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The persistent frame: skip link, sticky header (brand, navigation, live status, session),
 * page area and footer.
 *
 * The page area is keyed by session id: switching session unmounts and remounts every page, so
 * no component state (form input, mutation results, selections) survives into the new session.
 */
export function AppShell() {
  const { sessionId } = useSession();
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:rounded-control focus:bg-surface focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-brand-700 focus:shadow-raised"
      >
        Skip to main content
      </a>
      <header className="sticky top-0 z-30 border-b border-line bg-surface/85 backdrop-blur-md supports-[backdrop-filter]:bg-surface/75">
        <PageContainer className="flex h-16 items-center gap-3 md:gap-8">
          <MobileNav items={NAV_ITEMS} />
          <Brand />
          <nav aria-label="Main" className="hidden md:block">
            <NavLinks items={NAV_ITEMS} layout="bar" />
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <div className="hidden lg:block">
              <HealthStatus variant="compact" />
            </div>
            <SessionDialog />
          </div>
        </PageContainer>
      </header>

      <main id="main" tabIndex={-1} className="flex-1 py-8 focus:outline-none sm:py-10">
        <PageContainer>
          <Outlet key={sessionId} />
        </PageContainer>
      </main>

      <footer className="border-t border-line">
        <PageContainer className="py-5">
          <p className="text-xs text-fg-subtle">
            Job listings in this demo are synthetic and do not represent real vacancies.
          </p>
        </PageContainer>
      </footer>
    </div>
  );
}
