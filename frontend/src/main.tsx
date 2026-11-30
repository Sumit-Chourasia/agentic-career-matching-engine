import "./index.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";

import { createApiClient } from "./api/client";
import { resolveApiBaseUrl } from "./api/config";
import { AppProviders } from "./app/AppProviders";
import { createQueryClient } from "./app/queryClient";
import { createAppRouter } from "./app/router";
import { createSessionStore } from "./session/sessionStore";

const sessionStore = createSessionStore();
const queryClient = createQueryClient();
const apiClient = createApiClient({ baseUrl: resolveApiBaseUrl(), getSessionId: sessionStore.get });
const router = createAppRouter();

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <AppProviders queryClient={queryClient} apiClient={apiClient} sessionStore={sessionStore}>
      <RouterProvider router={router} />
    </AppProviders>
  </StrictMode>,
);
