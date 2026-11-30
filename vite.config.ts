import { defineConfig } from "vite";

export default defineConfig({
  // GitHub Pages serves a project site from /<repo>/, so assets need that base.
  // Cloudflare Pages serves from the root; override with BASE=/ if we move.
  base: process.env.BASE ?? "/teambalance/",
  build: {
    rollupOptions: {
      // Two entry points, deliberately separate (#33). The organizer's app
      // boots into a token screen; the dashboard must never ask for one, so it
      // gets its own bundle and no token-handling code is shipped with it.
      //
      // Paths are relative to `root` on purpose: this package is ESM, so
      // `__dirname` is not reliably available in a Vite config — it happens to
      // work when Vite bundles the config to CJS and would break if it did not.
      input: {
        main: "index.html",
        dashboard: "dashboard.html",
      },
    },
  },
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
