import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Port 5173 is the origin the backend's CORS_ORIGINS allows by default (see ../.env.example);
// preview uses it too so `npm run preview` works against a local backend without CORS changes.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
  build: {
    // Vendor code in long-lived chunks of its own: the app chunk stays small, and library chunks
    // stay cached across app releases. Vite 8 bundles with Rolldown, where this is
    // `rolldownOptions.output.codeSplitting.groups` (Rollup's `manualChunks` and the
    // `rollupOptions` name are deprecated aliases there). `[\\/]` matches both path separators.
    // Higher priority claims a module first; "vendor" catches every other dependency.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react", priority: 30, test: /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router)[\\/]/ },
            { name: "query", priority: 20, test: /[\\/]node_modules[\\/]@tanstack[\\/]/ },
            { name: "ui", priority: 20, test: /[\\/]node_modules[\\/](@radix-ui|@floating-ui|lucide-react)[\\/]/ },
            { name: "vendor", priority: 10, test: /[\\/]node_modules[\\/]/ },
          ],
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    restoreMocks: true,
  },
});
