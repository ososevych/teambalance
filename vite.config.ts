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
    // Vitest stubs CSS imports with an empty string by default, and that
    // applies to `?raw` as well — so a test that reads the stylesheet silently
    // asserts against "" and passes whatever the file says. A couple of rules
    // in `dashboard.css` cannot be checked any other way, because jsdom does
    // no layout: `scrollbar-gutter`, for one, which is load-bearing and
    // invisible. Measured at no cost to the suite's runtime.
    css: true,
  },
});
