# Home Buyer AI (Red 1 Realty)

Free first-time home buyer readiness check from Will Gagnon, REALTOR® with Red 1 Realty, Columbus, Ohio.
Buyers answer 19 quick questions and get a readiness score plus a personal next-steps plan.

## What's here
- `public/` - the web app (installable on Windows and Android from the browser). `public/classic/` is the January version, kept for comparison.
- `src/worker.js` - Cloudflare Worker that serves `public/` and relays each lead (`POST /api/lead`) to the
  **Home Buyer AI Leads** Google Sheet, and to GoHighLevel once the `GHL_WEBHOOK_URL` secret is set.
- `public/download/Red1-HomeBuyerAI.apk` - the Android app (copy of the latest build from the private red1-home-buyer-ai repo). The site shows a "Get the Android app" button to Android visitors.
- `wrangler.jsonc` - Cloudflare settings. Custom domain: `homebuyer.willgagnon.com`.

## Deploy
Cloudflare deploys this repo automatically on each push to `main` once it's connected
(Workers & Pages > Create > Import a repository > `red1-home-buyer-ai-web`).

GoHighLevel: in Cloudflare open the worker > Settings > Variables and Secrets > add a **Secret** named
`GHL_WEBHOOK_URL` with the Inbound Webhook URL from the GoHighLevel workflow.
