// Neighborhood report data for Home Buyer AI.
// GET /api/area?city=Naperville&state=IL  (state optional)
// Finds the city and returns objective housing facts from the American Community Survey (ACS).
// Two sources, same Census numbers:
//   1. api.census.gov directly, when the CENSUS_API_KEY secret is set (the Census API now requires a free key)
//   2. otherwise Census Reporter (api.censusreporter.org), a free nonprofit mirror of the same ACS tables.
// Fair housing: this returns housing, price and commute facts only. Never who lives in an area.

const ACS = "https://api.census.gov/data/2023/acs/acs5";
const ACS_LABEL = "U.S. Census Bureau, American Community Survey 2019–2023 5-year estimates";
const DAY = 86400;
const CACHE_VER = "v2";

export const STATES = {
  AL: ["01", "Alabama"], AK: ["02", "Alaska"], AZ: ["04", "Arizona"], AR: ["05", "Arkansas"],
  CA: ["06", "California"], CO: ["08", "Colorado"], CT: ["09", "Connecticut"], DE: ["10", "Delaware"],
  DC: ["11", "District of Columbia"], FL: ["12", "Florida"], GA: ["13", "Georgia"], HI: ["15", "Hawaii"],
  ID: ["16", "Idaho"], IL: ["17", "Illinois"], IN: ["18", "Indiana"], IA: ["19", "Iowa"],
  KS: ["20", "Kansas"], KY: ["21", "Kentucky"], LA: ["22", "Louisiana"], ME: ["23", "Maine"],
  MD: ["24", "Maryland"], MA: ["25", "Massachusetts"], MI: ["26", "Michigan"], MN: ["27", "Minnesota"],
  MS: ["28", "Mississippi"], MO: ["29", "Missouri"], MT: ["30", "Montana"], NE: ["31", "Nebraska"],
  NV: ["32", "Nevada"], NH: ["33", "New Hampshire"], NJ: ["34", "New Jersey"], NM: ["35", "New Mexico"],
  NY: ["36", "New York"], NC: ["37", "North Carolina"], ND: ["38", "North Dakota"], OH: ["39", "Ohio"],
  OK: ["40", "Oklahoma"], OR: ["41", "Oregon"], PA: ["42", "Pennsylvania"], RI: ["44", "Rhode Island"],
  SC: ["45", "South Carolina"], SD: ["46", "South Dakota"], TN: ["47", "Tennessee"], TX: ["48", "Texas"],
  UT: ["49", "Utah"], VT: ["50", "Vermont"], VA: ["51", "Virginia"], WA: ["53", "Washington"],
  WV: ["54", "West Virginia"], WI: ["55", "Wisconsin"], WY: ["56", "Wyoming"], PR: ["72", "Puerto Rico"],
};
const FIPS_TO_ABBR = Object.fromEntries(Object.entries(STATES).map(([a, [f]]) => [f, a]));

function stateAbbr(s) {
  const t = String(s || "").trim().replace(/\./g, "").toLowerCase();
  if (!t) return "";
  for (const [a, [, name]] of Object.entries(STATES)) {
    if (t === a.toLowerCase() || t === name.toLowerCase()) return a;
  }
  return "";
}

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[.'’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\bsaint\b/g, "st").replace(/\bmount\b/g, "mt").replace(/\bfort\b/g, "ft")
    .replace(/\s+/g, " ").trim();
}

const TYPE_RE =
  /\s+(city and borough|consolidated government|unified government|metropolitan government|metro government|urban county|charter township|municipality|plantation|township|borough|village|town|city|cdp|comunidad|zona urbana|gore|grant|location|purchase|unorganized territory)(\s*\(balance\))?$/i;

function shortName(full) {
  // "Dublin city, Ohio" -> "Dublin"; "Cherry Hill township, Camden County, New Jersey" -> "Cherry Hill"
  let n = String(full).split(",")[0].trim();
  n = n.replace(/\s*\(balance\)\s*$/i, "");
  for (let i = 0; i < 2; i++) n = n.replace(TYPE_RE, "");
  return n.trim();
}

async function cachedJson(ctx, origin, key, ttl, loader) {
  const cache = caches.default;
  const cacheKey = new Request(`${origin}/__cache/${key}`);
  try {
    const hit = await cache.match(cacheKey);
    if (hit) return await hit.json();
  } catch {}
  const data = await loader();
  if (data != null) {
    const res = new Response(JSON.stringify(data), {
      headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttl}` },
    });
    try { ctx.waitUntil(cache.put(cacheKey, res)); } catch {}
  }
  return data;
}

async function census(path, env) {
  const key = env.CENSUS_API_KEY ? `&key=${encodeURIComponent(env.CENSUS_API_KEY)}` : "";
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(`${ACS}${path}${key}`, { signal: ctrl.signal });
    const txt = await r.text();
    if (!r.ok) throw new Error(`census ${r.status}: ${txt.slice(0, 120)}`);
    const rows = JSON.parse(txt);
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const [head, ...body] = rows;
    return body.map((row) => Object.fromEntries(head.map((h, i) => [h, row[i]])));
  } finally {
    clearTimeout(t);
  }
}

let PLACES = null; // [{n: normalized short name, name, st, place, pop}]
async function placeIndex(env, ctx, origin) {
  if (PLACES) return PLACES;
  const rows = await cachedJson(ctx, origin, "places-v1", 30 * DAY, async () => {
    const r = await census("?get=NAME,B01003_001E&for=place:*&in=state:*", env);
    return r.map((x) => [x.NAME, x.state, x.place, Number(x.B01003_001E) || 0]);
  });
  PLACES = rows.map(([name, st, place, pop]) => ({ n: norm(shortName(name)), name, st, place, pop }));
  return PLACES;
}

async function subdivisionIndex(env, ctx, origin, st) {
  const rows = await cachedJson(ctx, origin, `cousub-v1-${st}`, 30 * DAY, async () => {
    const r = await census(`?get=NAME,B01003_001E&for=county%20subdivision:*&in=state:${st}%20county:*`, env);
    return r.map((x) => [x.NAME, x.state, x.county, x["county subdivision"], Number(x.B01003_001E) || 0]);
  });
  return rows.map(([name, s, county, cousub, pop]) => ({ n: norm(shortName(name)), name, st: s, county, cousub, pop }));
}

function bestMatch(list, q, st) {
  const pool = st ? list.filter((x) => x.st === st) : list;
  const tiers = [
    (x) => x.n === q,
    (x) => x.n.startsWith(q + " "),
    (x) => ` ${x.n} `.includes(` ${q} `),
  ];
  for (const test of tiers) {
    const hits = pool.filter(test);
    if (!hits.length) continue;
    hits.sort((a, b) => {
      if (!st) {
        const ao = a.st === "39" ? 1 : 0, bo = b.st === "39" ? 1 : 0; // Ohio first for a Columbus agent
        if (ao !== bo) return bo - ao;
      }
      return b.pop - a.pop;
    });
    return { hit: hits[0], others: hits.slice(1, 4) };
  }
  return null;
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > -1 ? n : null; // Census uses large negative numbers for "no data"
};

async function lookup(city, stAbbr, env, ctx, origin) {
  const q = norm(city);
  if (!q) return { ok: false, error: "no_city" };
  const st = stAbbr ? STATES[stAbbr]?.[0] : "";
  let geo = null, others = [];

  const places = await placeIndex(env, ctx, origin);
  const m = bestMatch(places, q, st);
  if (m) {
    geo = { kind: "place", name: m.hit.name, st: m.hit.st, forClause: `for=place:${m.hit.place}&in=state:${m.hit.st}` };
    others = m.others;
  } else if (st) {
    const subs = await subdivisionIndex(env, ctx, origin, st);
    const s = bestMatch(subs, q, st);
    if (s) {
      geo = {
        kind: "town",
        name: s.hit.name,
        st: s.hit.st,
        forClause: `for=county%20subdivision:${s.hit.cousub}&in=state:${s.hit.st}%20county:${s.hit.county}`,
      };
      others = s.others;
    }
  }
  if (!geo) return { ok: false, error: "not_found", city, state: stAbbr };

  const [prof, detail, stateProf] = await Promise.all([
    census(`/profile?get=NAME,DP05_0001E,DP04_0001E,DP04_0046PE,DP04_0089E,DP04_0134E,DP03_0025E&${geo.forClause}`, env),
    census(`?get=B25035_001E&${geo.forClause}`, env).catch(() => []),
    census(`/profile?get=NAME,DP04_0089E,DP04_0134E,DP03_0025E&for=state:${geo.st}`, env).catch(() => []),
  ]);
  const p = prof[0] || {}, d = detail[0] || {}, s = stateProf[0] || {};
  const abbr = FIPS_TO_ABBR[geo.st] || "";
  return {
    ok: true,
    city: shortName(geo.name),
    state: abbr,
    stateName: STATES[abbr]?.[1] || "",
    censusName: geo.name,
    kind: geo.kind,
    stats: {
      population: num(p.DP05_0001E),
      housingUnits: num(p.DP04_0001E),
      ownerOccupiedPct: num(p.DP04_0046PE),
      medianHomeValue: num(p.DP04_0089E),
      medianRent: num(p.DP04_0134E),
      commuteMinutes: num(p.DP03_0025E),
      medianYearBuilt: num(d.B25035_001E),
    },
    stateStats: {
      medianHomeValue: num(s.DP04_0089E),
      medianRent: num(s.DP04_0134E),
      commuteMinutes: num(s.DP03_0025E),
    },
    alsoMatched: others.map((o) => o.name),
    source: ACS_LABEL,
  };
}

// ---------- Census Reporter (no key) ----------
const CR = "https://api.censusreporter.org/1.0";
async function crJson(path) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(CR + path, {
      signal: ctrl.signal,
      headers: { Accept: "application/json", "User-Agent": "Red1HomeBuyerAI/1.0 (+https://homebuyer.willgagnon.com)" },
    });
    const txt = await r.text();
    if (!r.ok) throw new Error(`censusreporter ${r.status}: ${txt.slice(0, 120)}`);
    const j = JSON.parse(txt);
    if (j && j.error) throw new Error(`censusreporter error: ${String(j.error).slice(0, 120)}`);
    return j;
  } finally {
    clearTimeout(t);
  }
}

async function lookupCR(city, stAbbr) {
  const q = norm(city);
  if (!q) return { ok: false, error: "no_city" };
  const term = stAbbr ? `${city}, ${stAbbr}` : city;
  const found = await crJson(`/geo/search?q=${encodeURIComponent(term)}&sumlevs=160,060`);
  let cands = (found.results || []).map((r) => {
    const parts = String(r.full_name || "").split(",").map((x) => x.trim());
    const st = parts[parts.length - 1];
    return { geoid: r.full_geoid, name: r.full_name, st, n: norm(shortName(parts[0])), sum: String(r.sumlevel) };
  }).filter((c) => c.geoid && /^(16000|06000)US/.test(c.geoid));
  if (stAbbr) cands = cands.filter((c) => c.st === stAbbr);
  const tiers = [(c) => c.n === q, (c) => c.n.startsWith(q + " "), (c) => ` ${c.n} `.includes(` ${q} `)];
  let pick = null, others = [];
  for (const test of tiers) {
    const hits = cands.filter(test);
    if (!hits.length) continue;
    hits.sort((a, b) => {
      if (a.sum !== b.sum) return a.sum === "160" ? -1 : 1; // cities before townships
      if (!stAbbr) { const ao = a.st === "OH" ? 1 : 0, bo = b.st === "OH" ? 1 : 0; if (ao !== bo) return bo - ao; }
      return 0; // keep Census Reporter's own order (largest places first)
    });
    pick = hits[0];
    others = hits.slice(1, 4).filter((h) => h.st !== pick.st);
    break;
  }
  if (!pick) return { ok: false, error: "not_found", city, state: stAbbr };

  const fips = pick.geoid.split("US")[1].slice(0, 2);
  const stGeo = `04000US${fips}`;
  const tables = "B01003,B25001,B25003,B25077,B25064,B25035,B08013,B08303";
  const d = await crJson(`/data/show/latest?table_ids=${tables}&geo_ids=${pick.geoid},${stGeo}`);
  const est = (g, t, col) => num(d?.data?.[g]?.[t]?.estimate?.[col]);
  const commute = (g) => {
    const agg = est(g, "B08013", "B08013001"), w = est(g, "B08303", "B08303001");
    return agg != null && w ? Math.round((agg / w) * 10) / 10 : null;
  };
  const owned = est(pick.geoid, "B25003", "B25003002"), occ = est(pick.geoid, "B25003", "B25003001");
  const abbr = FIPS_TO_ABBR[fips] || pick.st;
  return {
    ok: true,
    city: shortName(pick.name),
    state: abbr,
    stateName: STATES[abbr]?.[1] || "",
    censusName: pick.name,
    kind: pick.sum === "160" ? "place" : "town",
    stats: {
      population: est(pick.geoid, "B01003", "B01003001"),
      housingUnits: est(pick.geoid, "B25001", "B25001001"),
      ownerOccupiedPct: owned != null && occ ? Math.round((owned / occ) * 1000) / 10 : null,
      medianHomeValue: est(pick.geoid, "B25077", "B25077001"),
      medianRent: est(pick.geoid, "B25064", "B25064001"),
      commuteMinutes: commute(pick.geoid),
      medianYearBuilt: est(pick.geoid, "B25035", "B25035001"),
    },
    stateStats: {
      medianHomeValue: est(stGeo, "B25077", "B25077001"),
      medianRent: est(stGeo, "B25064", "B25064001"),
      commuteMinutes: commute(stGeo),
    },
    alsoMatched: others.map((o) => o.name),
    source: `U.S. Census Bureau, ${d?.release?.name || "American Community Survey"} (via Census Reporter)`,
  };
}

export async function handleArea(req, env, ctx) {
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const url = new URL(req.url);
  const city = String(url.searchParams.get("city") || "").slice(0, 80).trim();
  const st = stateAbbr(url.searchParams.get("state"));
  if (!city) return Response.json({ ok: false, error: "no_city" }, { status: 400 });
  try {
    const data = await cachedJson(ctx, url.origin, `area-${CACHE_VER}-${encodeURIComponent(norm(city))}-${st}`, 30 * DAY, async () => {
      const r = env.CENSUS_API_KEY ? await lookup(city, st, env, ctx, url.origin) : await lookupCR(city, st);
      return r.ok ? r : null; // don't cache misses
    });
    if (data) {
      return Response.json(data, { headers: { "Cache-Control": "public, max-age=86400" } });
    }
    return Response.json({ ok: false, error: "not_found", city, state: st }, { status: 404 });
  } catch (e) {
    console.log(JSON.stringify({ area: city, st, error: String(e) }));
    return Response.json({ ok: false, error: "data_unavailable", detail: String(e && e.message || e).slice(0, 160) }, { status: 502 });
  }
}
