import { defineConfig } from "vite";
import { resolve } from "node:path";
import { convertMapPlugin } from "./convertMapPlugin.js";
import { viewsPlugin } from "./viewsPlugin.js";

// The viewer imports src/track.js from the repo root (the decoder is shared with
// the CLI so the two can never disagree), so the dev server has to be allowed to
// read one level above its own root.
const here = import.meta.dirname;

// /hud is its own page (viewer/hud.html), not a route of the single-page app.
// The production server maps the bare path onto the file; this does the same
// for the dev server, which would otherwise hand /hud to index.html.
const hudPagePlugin = () => ({
  name: "hud-page",
  configureServer(server) {
    server.middlewares.use((request, _response, next) => {
      if (/^\/hud\/?(\?|$)/.test(request.url ?? "")) {
        request.url = request.url.replace(/^\/hud\/?/, "/hud.html");
      }
      next();
    });
  },
});

export default defineConfig({
  root: here,
  plugins: [convertMapPlugin(), viewsPlugin(), hudPagePlugin()],
  server: {
    port: 5180,
    fs: { allow: [resolve(here, "..")] },
    proxy: {
      // api.cs2kz.org sends CORS headers, so it is called directly. The replay
      // bucket sends none, so the browser cannot fetch it and the dev server has
      // to pass it through. A deployed viewer needs the same one-line proxy
      // somewhere server side.
      "/replay": {
        target: "https://replays.cs2kz.org",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/replay/, ""),
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // main.js boots with a top level await, which the default target rejects.
    target: "es2022",
    rollupOptions: {
      input: {
        main: resolve(here, "index.html"),
        hud: resolve(here, "hud.html"),
      },
    },
  },
});
