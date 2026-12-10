import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

// Built into the web server's wwwroot/app, served from the same origin as the API under the server's CSP.
export default defineConfig({
  base: "/app/",
  plugins: [solid()],
  build: {
    outDir: "../src/ArbetsWatch.Web/wwwroot/app",
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
  },
  server: {
    proxy: { "/api": "http://127.0.0.1:5000" },
  },
});
