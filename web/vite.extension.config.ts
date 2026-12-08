import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// The browser extension's chat bar (extension/overlay/): the web app's own components, built as an
// extension page that content.js shows at the bottom of a page. Run: npm run build:extension
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: "./",
  publicDir: false,
  resolve: {
    alias: [{ find: "@", replacement: path.resolve(__dirname, "./src") }],
  },
  build: {
    outDir: path.resolve(__dirname, "../extension/overlay"),
    emptyOutDir: true,
    // Extension pages may not load scripts from elsewhere, and the bar should appear at once.
    modulePreload: false,
    rollupOptions: { input: path.resolve(__dirname, "extension-overlay.html") },
  },
})
