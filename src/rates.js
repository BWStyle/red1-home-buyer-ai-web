// Today's average mortgage rates for payment estimates in the buyer guide.
// GET /api/rates -> { rate30, rate15, asOf, source }
// Source: Freddie Mac Primary Mortgage Market Survey (weekly, Thursdays). Cached 12 hours.
const CSV = "https://www.freddiemac.com/pmms/docs/PMMS_history.csv";

export async function handleRates(req, env, ctx) {
  const cacheKey = new Request("https://cache.local/rates-v1");
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  let out;
  try {
    const r = await fetch(CSV, { headers: { "User-Agent": "Mozilla/5.0 (Red1 Home Buyer AI)" } });
    if (!r.ok) throw new Error("http " + r.status);
    const lines = (await r.text()).trim().split(/\r?\n/).filter(Boolean);
    const head = lines[0].toLowerCase().split(",").map((h) => h.trim());
    const iDate = head.findIndex((h) => h.includes("date"));
    const i30 = head.findIndex((h) => /30/.test(h) && !/p$|pts|fee/.test(h));
    const i15 = head.findIndex((h) => /15/.test(h) && !/p$|pts|fee/.test(h));
    let row = null;
    for (let j = lines.length - 1; j > 0; j--) {
      const c = lines[j].split(",");
      if (parseFloat(c[i30]) > 0) { row = c; break; }
    }
    if (!row || iDate < 0 || i30 < 0) throw new Error("unexpected format");
    out = { ok: true, rate30: parseFloat(row[i30]), rate15: i15 >= 0 ? parseFloat(row[i15]) || null : null, asOf: row[iDate], source: "Freddie Mac Primary Mortgage Market Survey" };
  } catch (e) {
    return Response.json({ ok: false, error: String(e.message || e) }, { status: 502 });
  }
  const res = Response.json(out, { headers: { "Cache-Control": "public, max-age=43200" } });
  ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}
