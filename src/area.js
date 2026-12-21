// Neighborhood report data for Home Buyer AI.
// GET /api/area?city=Naperville&state=IL  (state optional)
// Finds the city in the U.S. Census Bureau's list of places (or towns/townships when a state is given)
// and returns objective housing facts from the American Community Survey 5-year estimates.
// The Census API needs a free key: add it in Cloudflare as a Secret named CENSUS_API_KEY.
// Fair housing: this returns housing, price and commute facts only. Never who lives in an area.

const ACS = "https://api.census.gov/data/2023/acs/acs5";
const ACS_LABEL = "U.S. Census Bureau, American Community Survey 2019–2023 5-year estimates";
const DAY = 86400;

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
  n = n.replace(TYPE_RE, ""); // once only: "Grove City city" -> "Grove City"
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

const EXACT = [(x, q) => x.n === q];
const FUZZY = [(x, q) => x.n.startsWith(q + " "), (x, q) => ` ${x.n} `.includes(` ${q} `)];

// Communities with no Census boundary of their own, read through the township that holds them.
const ALIASES = {
  "39|lewis center": { n: "orange", county: "041", note: "Census numbers are for Orange Township (Delaware County), which includes Lewis Center." },
};

function bestMatch(list, q, st, tiers = [...EXACT, ...FUZZY]) {
  const pool = st ? list.filter((x) => x.st === st) : list;
  for (const test of tiers) {
    const hits = pool.filter((x) => test(x, q));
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

  let note = "";
  const asPlace = (m) => ({ kind: "place", name: m.hit.name, st: m.hit.st, forClause: `for=place:${m.hit.place}&in=state:${m.hit.st}` });
  const asTown = (m) => ({
    kind: "town", name: m.hit.name, st: m.hit.st,
    forClause: `for=county%20subdivision:${m.hit.cousub}&in=state:${m.hit.st}%20county:${m.hit.county}`,
  });

  const alias = ALIASES[`${st || "39"}|${q}`];
  if (alias) {
    const aSt = st || "39";
    const subs = (await subdivisionIndex(env, ctx, origin, aSt)).filter((x) => x.county === alias.county);
    const m = bestMatch(subs, alias.n, aSt, EXACT);
    if (m) { geo = asTown(m); note = alias.note; }
  }
  if (!geo) {
    // Exact names first (a city, then a town or township), then close matches in the same order,
    // so "Cherry Hill NJ" finds Cherry Hill township before the Cherry Hill Mall area.
    const places = await placeIndex(env, ctx, origin);
    const subs = st ? await subdivisionIndex(env, ctx, origin, st) : [];
    const tries = [[places, EXACT, asPlace], [subs, EXACT, asTown], [places, FUZZY, asPlace], [subs, FUZZY, asTown]];
    for (const [list, tiers, make] of tries) {
      const m = bestMatch(list, q, st, tiers);
      if (m) { geo = make(m); others = m.others; break; }
    }
  }
  if (!geo) return { ok: false, error: "not_found", city, state: stAbbr };

  const [prof, detail, stateProf, stateDetail] = await Promise.all([
    census(`/profile?get=NAME,DP05_0001E,DP04_0001E,DP04_0046PE,DP04_0089E,DP04_0134E,DP03_0025E&${geo.forClause}`, env),
    census(`?get=B25035_001E,B25103_001E&${geo.forClause}`, env).catch(() => []),
    census(`/profile?get=NAME,DP04_0089E,DP04_0134E,DP03_0025E&for=state:${geo.st}`, env).catch(() => []),
    census(`?get=B25103_001E&for=state:${geo.st}`, env).catch(() => []),
  ]);
  const p = prof[0] || {}, d = detail[0] || {}, s = stateProf[0] || {}, sd = stateDetail[0] || {};
  const taxRate = (t, v) => (t > 0 && v > 0 ? Math.round((t / v) * 10000) / 100 : null);
  const abbr = FIPS_TO_ABBR[geo.st] || "";
  return {
    ok: true,
    city: note ? city.replace(/\b\w/g, (c) => c.toUpperCase()) : shortName(geo.name),
    note,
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
      // Median yearly property tax paid by owners, and that as a share of the median home value:
      // a rough effective tax rate for payment estimates.
      medianRealEstateTaxes: num(d.B25103_001E),
      taxRatePct: taxRate(num(d.B25103_001E), num(p.DP04_0089E)),
    },
    stateStats: {
      medianHomeValue: num(s.DP04_0089E),
      medianRent: num(s.DP04_0134E),
      commuteMinutes: num(s.DP03_0025E),
      medianRealEstateTaxes: num(sd.B25103_001E),
      taxRatePct: taxRate(num(sd.B25103_001E), num(s.DP04_0089E)),
    },
    alsoMatched: others.map((o) => o.name),
    source: ACS_LABEL,
  };
}

export async function handleArea(req, env, ctx) {
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const url = new URL(req.url);
  const city = String(url.searchParams.get("city") || "").slice(0, 80).trim();
  const st = stateAbbr(url.searchParams.get("state"));
  if (!city) return Response.json({ ok: false, error: "no_city" }, { status: 400 });
  if (!env.CENSUS_API_KEY) return Response.json({ ok: false, error: "setup_needed" }, { status: 503 });
  try {
    const data = await cachedJson(ctx, url.origin, `area-v4-${encodeURIComponent(norm(city))}-${st}`, 30 * DAY, async () => {
      const r = await lookup(city, st, env, ctx, url.origin);
      return r.ok ? r : null; // don't cache misses
    });
    if (data) {
      return Response.json(data, { headers: { "Cache-Control": "public, max-age=3600" } });
    }
    return Response.json({ ok: false, error: "not_found", city, state: st }, { status: 404 });
  } catch (e) {
    console.log(JSON.stringify({ area: city, st, error: String(e) }));
    return Response.json({ ok: false, error: "data_unavailable" }, { status: 502 });
  }
}
