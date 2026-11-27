// Stockboard cron Worker: ticks every 5 minutes; the app (src/lib/jobs/schedule.ts) decides what runs.
// Deploy with `npm run deploy` (Cloudflare's cf CLI). Set the secret once with
// `npx cf workers secrets update CRON_SECRET --worker stockboard-cron --text "$CRON_SECRET"`.
import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "stockboard-cron",
		compatibilityDate: "2026-11-01",
		entrypoint: "index.js",
		workersDev: false,
		observability: {
			enabled: true,
		},
		triggers: [
			triggers.scheduled({
				schedule: "*/5 * * * *",
			}),
		],
		env: {
			APP_URL: bindings.text("https://stockboard.nitingupta.xyz"),
			// Same value as the app's CRON_SECRET on Vercel.
			CRON_SECRET: bindings.secret(),
		},
	},
});
