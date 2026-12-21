// Today's average mortgage rates for payment estimates in the buyer guide.
// GET /api/rates -> { rate30, rate15, asOf, source }
// Source: Freddie Mac Primary Mortgage Market Survey (weekly, Thursdays). Cached 12 hours.
const CSV = "https://www.freddiemac.com/pmms/docs/PMMS_history.csv";

const PAGE = "https://www.freddiemac.com/pmms";

// The PMMS page states this week's averages in plain words; the history CSV can lag by years.
async function fromPage() {
  const r = await fetch(PAGE, { headers: { "User-Agent": "Mozilla/5.0 (Red1 Home Buyer AI)" } });
  if (!r.ok) throw new Error("page http " + r.status);
  const t = (await r.text()).replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
  const m30 = t.match(/30-year fixed-rate mortgage\s+averaged\s+([\d.]+)%\s+as of\s+([A-Z][a-z]+ \d{1,2}, \d{4})/i);
  const m15 = t.match(/15-year fixed-rate mortgage\s+averaged\s+([\d.]+)%/i);
  if (!m30) throw new Error("rate not found on page");
  return { ok: true, rate30: parseFloat(m30[1]), rate15: m15 ? parseFloat(m15[1]) : null, asOf: m30[2], source: "Freddie Mac Primary Mortgage Market Survey" };
}

async function fromCsv() {
  const r = await fetch(CSV, { headers: { "User-Agent": "Mozilla/5.0 (Red1 Home Buyer AI)" } });
  if (!r.ok) throw new Error("csv http " + r.status);
  const lines = (await r.text()).trim().split(/\r?\n/).filter(Boolean);
  const head = lines[0].toLowerCase().split(",").map((h) => h.trim());
  const iDate = head.findIndex((h) => h.includes("date"));
  const i30 = head.findIndex((h) => /30/.test(h) && !/p$|pts|fee/.test(h));
  const i15 = head.findIndex((h) => /15/.test(h) && !/p$|pts|fee/.test(h));
  for (let j = lines.length - 1; j > 0; j--) {
    const c = lines[j].split(",");
    if (parseFloat(c[i30]) > 0) return { ok: true, rate30: parseFloat(c[i30]), rate15: i15 >= 0 ? parseFloat(c[i15]) || null : null, asOf: c[iDate], source: "Freddie Mac Primary Mortgage Market Survey" };
  }
  throw new Error("csv format");
}

export async function handleRates(req, env, ctx) {
  const cacheKey = new Request("https://cache.local/rates-v2");
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  let out;
  try {
    out = await fromPage();
  } catch (e) {
    // Older numbers are worse than none for a payment estimate, so say so rather than guess.
    return Response.json({ ok: false, error: String(e.message || e) }, { status: 502 });
  }
  const res = Response.json(out, { headers: { "Cache-Control": "public, max-age=43200" } });
  ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}
