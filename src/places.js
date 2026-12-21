// Top places in a city, ranked by Google reviews, for the buyer guide.
// GET /api/places?city=Elyria&state=OH&kind=restaurants|bars|todo|parks
// Uses Google Places API (New) Text Search. Needs a Cloudflare Secret named GOOGLE_PLACES_API_KEY,
// a key restricted to "Places API (New)".
// Ranking: places with at least MIN_REVIEWS reviews, ordered by a weighted rating so a 4.9 with
// 12 reviews doesn't beat a 4.7 with 900. Results are cached for a week.

const KINDS = {
  restaurants: { q: "best restaurants in", min: 50 },
  bars: { q: "best bars and pubs in", min: 30 },
  todo: { q: "top things to do in", min: 30 },
  parks: { q: "parks and recreation in", min: 20 },
};
const WEEK = 7 * 86400;
const PRIOR = 4.0; // assumed average rating
const PRIOR_N = 50; // weight of the prior, in reviews

export async function handlePlaces(req, env, ctx) {
  const url = new URL(req.url);
  const city = (url.searchParams.get("city") || "").trim().slice(0, 80);
  const state = (url.searchParams.get("state") || "").trim().slice(0, 30);
  const kind = (url.searchParams.get("kind") || "restaurants").trim();
  const k = KINDS[kind];
  if (!city || !k) return Response.json({ ok: false, error: "Give city and kind (restaurants, bars, todo, parks)." }, { status: 400 });
  if (!env.GOOGLE_PLACES_API_KEY) return Response.json({ ok: false, error: "setup_needed", detail: "Add GOOGLE_PLACES_API_KEY in Cloudflare." }, { status: 503 });

  const cacheKey = new Request(`https://cache.local/places-v1/${encodeURIComponent(kind)}/${encodeURIComponent(city.toLowerCase())}/${encodeURIComponent(state.toLowerCase())}`);
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  const where = state ? `${city}, ${state}` : city;
  const r = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": env.GOOGLE_PLACES_API_KEY,
      "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.googleMapsUri,places.primaryTypeDisplayName,places.businessStatus",
    },
    body: JSON.stringify({ textQuery: `${k.q} ${where}`, pageSize: 20, languageCode: "en" }),
  });
  if (!r.ok) {
    const detail = (await r.text()).slice(0, 300);
    return Response.json({ ok: false, error: "google_error", status: r.status, detail }, { status: 502 });
  }
  const data = await r.json();
  const cityWord = city.toLowerCase();
  const places = (data.places || [])
    .filter((p) => p.businessStatus !== "CLOSED_PERMANENTLY" && p.businessStatus !== "CLOSED_TEMPORARILY")
    .filter((p) => (p.userRatingCount || 0) >= k.min && p.rating)
    .map((p) => {
      const n = p.userRatingCount, s = p.rating;
      return {
        name: p.displayName?.text || "",
        address: p.formattedAddress || "",
        inCity: (p.formattedAddress || "").toLowerCase().includes(cityWord),
        rating: s,
        reviews: n,
        type: p.primaryTypeDisplayName?.text || "",
        mapsUrl: p.googleMapsUri || "",
        score: (s * n + PRIOR * PRIOR_N) / (n + PRIOR_N),
      };
    })
    .sort((a, b) => b.inCity - a.inCity || b.score - a.score)
    .slice(0, 10)
    .map(({ score, ...rest }) => rest);

  const res = Response.json(
    { ok: true, city, state, kind, places, source: "Google Maps ratings and review counts", fetchedAt: new Date().toISOString() },
    { headers: { "Cache-Control": `public, max-age=${WEEK}` } }
  );
  ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}
