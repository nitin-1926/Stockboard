import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Build tool for `cf deploy`; the Worker itself is configured in cloudflare.config.ts.
export default defineConfig({ plugins: [cloudflare()] });
