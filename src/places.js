// Top places in a city, ranked by Google reviews, for the buyer guide.
// GET /api/places?city=Elyria&state=OH&kind=restaurants|bars|todo|parks
// Uses Google Places API (New). Needs a Cloudflare Secret named GOOGLE_PLACES_API_KEY,
// a key restricted to "Places API (New)".
// Local only: we look up the city's own area first, search only inside it (plus a small margin),
// and drop anything more than MAX_MILES from the city center, so a lead in any city gets places
// in or right around that city, never a far-away attraction.
// Ranking: places with at least `min` reviews, ordered by a weighted rating so a 4.9 with
// 12 reviews doesn't beat a 4.7 with 900; places in the city itself come first. Cached a week.

const KINDS = {
  restaurants: { q: ["best restaurants in"], min: 50 },
  bars: { q: ["best bars and pubs in"], min: 30 },
  todo: { q: ["top things to do in", "tourist attractions in", "museums and family fun in", "parks and trails in"], min: 30, onlyFun: true, maxParks: 4 },
  parks: { q: ["parks and recreation in", "nature preserves and trails in"], min: 20 },
};
// Kinds of place that count as a "thing to do" (Google primaryType).
const FUN = /tourist_attraction|museum|park|hiking_area|nature_preserve|garden|zoo|aquarium|art_gallery|historical|monument|amusement|bowling|skating|sports_activity|sports_complex|golf|movie_theater|performing_arts|concert_hall|cultural|planetarium|water_park|marina|beach|visitor_center|observation_deck|wildlife|farm|winery_tour|escape_room|climbing|trampoline|go_karting|miniature_golf|arcade|ski|event_venue|library/;
const PARKISH = /park|hiking_area|nature_preserve|garden/;
const WEEK = 7 * 86400;
const PRIOR = 4.0; // assumed average rating
const PRIOR_N = 50; // weight of the prior, in reviews
const MAX_MILES = 12; // "in or right around" the city
const PAD_DEG = 0.07; // margin around the city's own bounds, about 5 miles

const API = "https://places.googleapis.com/v1/places:searchText";

async function search(env, body, fields) {
  const r = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": env.GOOGLE_PLACES_API_KEY, "X-Goog-FieldMask": fields },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Object.assign(new Error("google_error"), { status: r.status, detail: (await r.text()).slice(0, 300) });
  return (await r.json()).places || [];
}

function miles(a, b) {
  const R = 3958.8, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude), dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// The city itself: its center and its bounds.
async function cityArea(env, where) {
  const ps = await search(env, { textQuery: where, pageSize: 5, languageCode: "en" }, "places.location,places.viewport,places.types,places.formattedAddress");
  const p = ps.find((x) => (x.types || []).some((t) => t === "locality" || t === "sublocality" || t === "administrative_area_level_3" || t === "postal_town")) || ps[0];
  if (!p || !p.location) return null;
  const v = p.viewport || { low: p.location, high: p.location };
  return {
    center: p.location,
    rect: {
      low: { latitude: v.low.latitude - PAD_DEG, longitude: v.low.longitude - PAD_DEG },
      high: { latitude: v.high.latitude + PAD_DEG, longitude: v.high.longitude + PAD_DEG },
    },
  };
}

export async function handlePlaces(req, env, ctx) {
  const url = new URL(req.url);
  const city = (url.searchParams.get("city") || "").trim().slice(0, 80);
  const state = (url.searchParams.get("state") || "").trim().slice(0, 30);
  const kind = (url.searchParams.get("kind") || "restaurants").trim();
  const k = KINDS[kind];
  if (!city || !k) return Response.json({ ok: false, error: "Give city and kind (restaurants, bars, todo, parks)." }, { status: 400 });
  if (!env.GOOGLE_PLACES_API_KEY) return Response.json({ ok: false, error: "setup_needed", detail: "Add GOOGLE_PLACES_API_KEY in Cloudflare." }, { status: 503 });

  const cacheKey = new Request(`https://cache.local/places-v4/${encodeURIComponent(kind)}/${encodeURIComponent(city.toLowerCase())}/${encodeURIComponent(state.toLowerCase())}`);
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  const where = state ? `${city}, ${state}` : city;
  let area, raw = [];
  try {
    area = await cityArea(env, where);
    if (!area) return Response.json({ ok: false, error: "city_not_found", city, state }, { status: 404 });
    const fields = "places.id,places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.googleMapsUri,places.primaryType,places.primaryTypeDisplayName,places.businessStatus,places.location,places.photos";
    const lists = await Promise.all(
      k.q.map((q) => search(env, { textQuery: `${q} ${where}`, pageSize: 20, languageCode: "en", locationRestriction: { rectangle: area.rect } }, fields))
    );
    raw = lists.flat();
  } catch (e) {
    return Response.json({ ok: false, error: e.message, status: e.status, detail: e.detail }, { status: 502 });
  }

  const seen = new Set();
  const cityWord = city.toLowerCase();
  const places = raw
    .filter((p) => p.id && !seen.has(p.id) && seen.add(p.id))
    .filter((p) => p.businessStatus !== "CLOSED_PERMANENTLY" && p.businessStatus !== "CLOSED_TEMPORARILY")
    .filter((p) => (p.userRatingCount || 0) >= k.min && p.rating)
    .filter((p) => !k.onlyFun || FUN.test(p.primaryType || "") && !/amusement_park_ride|garden_center/.test(p.primaryType || ""))
    .map((p) => {
      const n = p.userRatingCount, s = p.rating;
      const dist = p.location ? miles(area.center, p.location) : 0;
      return {
        name: p.displayName?.text || "",
        address: p.formattedAddress || "",
        inCity: (p.formattedAddress || "").toLowerCase().includes(cityWord),
        miles: Math.round(dist * 10) / 10,
        rating: s,
        reviews: n,
        type: p.primaryTypeDisplayName?.text || "",
        parkish: PARKISH.test(p.primaryType || ""),
        mapsUrl: p.googleMapsUri || "",
        // First photo, for the guide's cover; Google requires showing the author's name with it.
        photo: p.photos && p.photos[0] ? { name: p.photos[0].name, author: (p.photos[0].authorAttributions || [])[0]?.displayName || "" } : null,
        score: (s * n + PRIOR * PRIOR_N) / (n + PRIOR_N),
      };
    })
    .filter((p) => p.miles <= MAX_MILES)
    .sort((a, b) => b.inCity - a.inCity || b.score - a.score)
    .filter((p, _i, all) => {
      // Keep variety: at most maxParks parks in a "things to do" list.
      if (!k.maxParks || !p.parkish) return true;
      return all.filter((q) => q.parkish).indexOf(p) < k.maxParks;
    })
    .slice(0, 10)
    .map(({ score, parkish, ...rest }) => rest);

  const res = Response.json(
    { ok: true, city, state, kind, places, maxMiles: MAX_MILES, source: "Google Maps ratings and review counts", fetchedAt: new Date().toISOString() },
    { headers: { "Cache-Control": `public, max-age=${WEEK}` } }
  );
  if (places.length) ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}
