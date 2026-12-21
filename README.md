# Home Buyer AI (Red 1 Realty)

Free first-time home buyer readiness check from Will Gagnon, REALTOR® with Red 1 Realty, Columbus, Ohio.
Buyers answer 19 quick questions and get a readiness score plus a personal next-steps plan.

## What's here
- `public/` - the web app (installable on Windows and Android from the browser). `public/classic/` is the January version, kept for comparison.
- `src/worker.js` - Cloudflare Worker that serves `public/` and relays each lead (`POST /api/lead`) to the
  **Home Buyer AI Leads** Google Sheet, and to GoHighLevel once the `GHL_WEBHOOK_URL` secret is set.
- `public/areas.html` (served at `/areas`) and `public/reports.js` - neighborhood reports for any U.S. city: median home value, rent, commute,
  how many homes are owned, typical year built and population, from the U.S. Census American Community Survey (facts only, fair housing safe),

  The results screen shows a report for each area the buyer picked, including cities typed under **Other**, and links to a printable page
  (`/areas?a=Naperville IL; Aurora IL`) that can be saved as a PDF or shared.
- `src/area.js` - the `GET /api/area?city=&state=` lookup behind those reports (cached 30 days). **Needs** a free Census API key
  (api.census.gov/data/key_signup.html) added in Cloudflare as a Secret named `CENSUS_API_KEY`. Until then each report shows
  its school, park and grocery links with a note that the numbers aren't ready.
- `src/places.js` - `GET /api/places?city=&state=&kind=restaurants|bars|todo|parks`: the top 10 places by Google rating and
  review count for the buyer guide (cached a week; only places in or within 12 miles of the city). **Needs** a key restricted to Places API (New), added in Cloudflare as a
  Secret named `GOOGLE_PLACES_API_KEY`.
- `public/download/Red1-HomeBuyerAI.apk` - the Android app (copy of the latest build from the private red1-home-buyer-ai repo). The site shows a "Get the Android app" button to Android visitors.
- `apps-script/Code.gs` - the script inside the **Home Buyer AI Leads** Sheet (Extensions > Apps Script). It saves each lead,
  emails Will a new-lead alert with a preview of the buyer's report, and gives him a one-click page to send that report to the
  buyer. Nothing reaches a buyer until Will presses Send. After pasting a new copy, update the existing web app deployment
  (Manage deployments > edit > New version) so its URL stays the same.
- `wrangler.jsonc` - Cloudflare settings. Custom domain: `homebuyer.willgagnon.com`.

## Deploy
Cloudflare deploys this repo automatically on each push to `main` once it's connected
(Workers & Pages > Create > Import a repository > `red1-home-buyer-ai-web`).

GoHighLevel: in Cloudflare open the worker > Settings > Variables and Secrets > add a **Secret** named
`GHL_WEBHOOK_URL` with the Inbound Webhook URL from the GoHighLevel workflow.

## Buyer guide PDF

`POST /api/guide` builds a lead's personal Red 1 Home Buyer Guide (about 13 pages) and returns the PDF.
The Sheet script calls it about a minute after each new lead, saves the PDF to Google Drive
("Home Buyer AI Guides", named `Lastname-Home Buyer Guide-MM-DD-YYYY`) and puts the link in Will's alert.
It needs the header `X-Guide-Key` to match the Cloudflare Secret `GUIDE_SECRET` (the Sheet script's `setup` makes the key).
Only the buyer's answers are sent, never their email or phone.
`GET /api/guide/sample` is a sample guide for a made-up buyer in Elyria, OH (`?format=html` for the HTML).
PDFs are printed with Cloudflare Browser Rendering (the `BROWSER` binding in wrangler.jsonc).
