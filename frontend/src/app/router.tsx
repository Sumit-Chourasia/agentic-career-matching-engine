import { lazy, Suspense } from "react";
import { createBrowserRouter, type RouteObject } from "react-router";

import { PageSkeleton } from "../components/layout/PageSkeleton";
import { AppShell } from "../layouts/AppShell";
import { DashboardPage } from "../pages/DashboardPage";
import { NotFoundPage } from "../pages/NotFoundPage";
import { RouteErrorPage } from "../pages/RouteErrorPage";

/*
 * Code splitting: the dashboard is the landing page, so it ships in the main bundle (no loading
 * flash on first visit). Secondary pages are loaded on demand with React.lazy; the fallback is a
 * page skeleton shown inside the shell while the page's chunk downloads.
 */
const ProfilePage = lazy(() => import("../pages/ProfilePage").then((m) => ({ default: m.ProfilePage })));

export const routes: RouteObject[] = [
  {
    path: "/",
    element: <AppShell />,
    errorElement: <RouteErrorPage />,
    children: [
      { index: true, element: <DashboardPage /> },
      {
        path: "profile",
        element: (
          <Suspense fallback={<PageSkeleton label="Loading profile…" />}>
            <ProfilePage />
          </Suspense>
        ),
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(routes);
}
