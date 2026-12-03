import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { defineConfig, type Plugin } from "vite";

const buildId = new Date().toISOString();

const MAP_ASSET_TYPES: Record<string, string> = {
  ".json": "application/json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".bin": "application/octet-stream",
  ".webp": "image/webp",
  ".png": "image/png",
  ".ktx2": "image/ktx2",
};

/**
 * Development only: serves the converted map files (.data/maps/web, never committed nor built) under /map-assets/.
 * Game models and textures are not part of the production build; see docs/maps/HOSTING.md.
 */
function localMapAssets(): Plugin {
  return {
    name: "local-map-assets",
    apply: "serve",
    configureServer(server) {
      const root = resolve(server.config.root, ".data/maps/web");
      server.middlewares.use(`${server.config.base}map-assets/`.replace(/\/{2,}/g, "/"), (request, response, next) => {
        const path = decodeURIComponent((request.url ?? "/").split("?")[0] ?? "/");
        const file = resolve(root, `.${path}`);
        const type = MAP_ASSET_TYPES[extname(file).toLowerCase()];
        if (!file.startsWith(root + sep) || !type) { next(); return; }
        // Missing converted file: a real 404 (not the application page), so clients can report it.
        if (!existsSync(file) || !statSync(file).isFile()) { response.statusCode = 404; response.end("Not found"); return; }
        response.setHeader("Content-Type", type);
        response.setHeader("Content-Length", statSync(file).size);
        response.setHeader("Cache-Control", "no-cache");
        createReadStream(file).pipe(response);
      });
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? "/",
  build: { rollupOptions: { input: ["index.html", "extension-installation.html"] } },
  plugins: [localMapAssets()],
  server: {
    host: "127.0.0.1", port: 5173, strictPort: true,
    // Chrome verrouille ses fichiers de profil sous Windows.
    watch: { ignored: ["**/.data/**", "**/.tmp-*"] }
  },
  esbuild: { jsx: "automatic" },
  define: {
    __APP_BUILD_ID__: JSON.stringify(buildId)
  }
});
