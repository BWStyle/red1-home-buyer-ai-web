// Red 1 Home Buyer Guide: a personal PDF for each Home Buyer AI lead.
//
// POST /api/guide          body: the lead's answers as JSON (one Sheet row).   -> application/pdf
//   header X-Guide-Key must match the Cloudflare Secret GUIDE_SECRET (the Sheet script sends it).
// GET  /api/guide/sample   a sample guide for a made-up buyer in Elyria, OH (?format=html for the HTML)
//
// The PDF is drawn by Cloudflare Browser Rendering (binding BROWSER in wrangler.jsonc).
// City facts come from /api/area (Census), top places from /api/places (Google), today's rate from /api/rates.
// Fair housing: facts about homes, prices, places and commutes only. Never who lives in an area.

import puppeteer from "@cloudflare/puppeteer";
import { handleArea } from "./area.js";
import { handlePlaces } from "./places.js";
import { handleRates } from "./rates.js";

const RED = "#BB0000", DK = "#8A0000", INK = "#141414", MUTED = "#5C5C5C", SAND = "#F6F4F1";
const PHONE = "614-571-4697", EMAIL = "willgagnonrealtor@gmail.com";
const SIGNUP = "https://williamgagnon.red1realty.com/login.php";
const SITE = "https://homebuyer.willgagnon.com";
const INS_PCT = 0.52;   // home insurance, % of price a year: NerdWallet's Ohio average ($2,080 for $400K of coverage)
const FHA_UF = 1.75, FHA_MIP = 0.55, CLOSING_PCT = 3.0;

const LISTED = {
  "Dublin": [["Dublin", "OH"]], "Hilliard": [["Hilliard", "OH"]], "Worthington": [["Worthington", "OH"]],
  "Upper Arlington": [["Upper Arlington", "OH"]], "Westerville": [["Westerville", "OH"]],
  "Powell / Lewis Center": [["Powell", "OH"], ["Lewis Center", "OH"]], "Grove City": [["Grove City", "OH"]],
  "Gahanna / New Albany": [["Gahanna", "OH"], ["New Albany", "OH"]], "Columbus city": [["Columbus", "OH"]],
};
const STATES = { AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", PR: "Puerto Rico" };

export const SAMPLE_LEAD = {
  fullName: "Sample Buyer", firstName: "Sample", lastName: "Buyer", readinessScore: "53", readinessTier: "Getting ready",
  timeline: "6–12 months", budget: "$275,000 – $350,000", preApproval: "Not yet", credit: "680 – 739",
  downPayment: "Under $5,000", income: "W-2 job, 2+ years", debts: "$300 – $700", assistance: "Maybe",
  firstTime: "Yes, my first home", homeType: "New Construction", bedrooms: "3", bathrooms: "2.5+", mustHave: "Yard",
  workFromHome: "Full-time", areas: "Other: Elyria, OH", otherAreas: "Elyria, OH", communityType: "Suburban neighborhood",
};

/* ---------------- small helpers ---------------- */
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => "$" + Math.round(n).toLocaleString("en-US");
const k = (n) => "$" + (Math.round(n / 1000 * 10) / 10).toString().replace(/\.0$/, "") + "K";
const maps = (q) => "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(q);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const clean = (s) => String(s || "").replace(/\s*[\(\[][^)\]]*[\)\]]\s*/g, " ").replace(/\s+-\s+[A-Z][A-Za-z .]+,\s*[A-Z]{2}\s*$/, "").replace(/\s+-\s+[A-Z][a-z]+$/, "").replace(/\s+/g, " ").trim();

function asState(tok) {
  const t = String(tok || "").replace(/\./g, "").trim().toLowerCase();
  if (!t) return "";
  for (const a in STATES) if (t === a.toLowerCase() || t === STATES[a].toLowerCase()) return a;
  return "";
}
function splitTrailingState(tok) {
  const w = tok.trim().split(/\s+/);
  for (let n = Math.min(3, w.length - 1); n >= 1; n--) {
    const st = asState(w.slice(-n).join(" "));
    if (st) return { city: w.slice(0, -n).join(" "), state: st };
  }
  return { city: tok.trim(), state: "" };
}
function parseCities(text) {
  const out = [];
  String(text || "").split(/[\n;|]+/).forEach((chunk) => chunk.split(",").forEach((raw) => {
    const tok = raw.trim(); if (!tok) return;
    const st = asState(tok), last = out[out.length - 1];
    if (st && last && !last.state && last.city) { last.state = st; return; }
    const c = splitTrailingState(tok); if (c.city) out.push(c);
  }));
  for (let i = 0; i < out.length; i++) {
    if (out[i].state) continue;
    for (let j = i + 1; j < out.length; j++) if (out[j].state) { out[i].state = out[j].state; break; }
    if (!out[i].state) out[i].state = i > 0 ? out[i - 1].state : "OH";
  }
  return out;
}
// The buyer's cities, from either app: listed Central Ohio areas plus anything typed under Other.
export function citiesFor(lead) {
  const areas = String(lead.areas || lead.preferredAreas || "");
  let res = [];
  Object.keys(LISTED).forEach((name) => { if (areas.includes(name)) LISTED[name].forEach(([c, s]) => res.push({ city: c, state: s })); });
  let typed = lead.otherAreas || "";
  if (!typed) { const m = areas.match(/Other:\s*(.*)$/i); if (m) typed = m[1]; }
  if (!typed && !res.length && lead.preferredAreas) typed = lead.preferredAreas;
  res = res.concat(parseCities(typed));
  const seen = {};
  return res.filter((c) => { const key = (c.city + "|" + c.state).toLowerCase(); if (seen[key] || !c.city || /not sure/i.test(c.city)) return false; seen[key] = 1; return true; }).slice(0, 3);
}
function budgetRange(lead) {
  const b = String(lead.budget || lead.budgetRange || "");
  const nums = (b.match(/\$?\s?([\d,]{5,})/g) || []).map((x) => +x.replace(/[^\d]/g, ""));
  const lo = +String(lead.budgetMin || "").replace(/[^\d]/g, ""), hi = +String(lead.budgetMax || "").replace(/[^\d]/g, "");
  if (lo && hi) return [lo, hi];
  if (/under/i.test(b) && nums[0]) return [Math.round(nums[0] * 0.75), nums[0]];
  if (/over/i.test(b) && nums[0]) return [nums[0], Math.round(nums[0] * 1.25)];
  if (nums.length >= 2) return [nums[0], nums[1]];
  return [250000, 350000];
}
const nameOf = (l) => (l.fullName || ((l.firstName || "") + " " + (l.lastName || "")).trim() || "Home Buyer").trim();
export function lastNameOf(l) { return (l.lastName || nameOf(l).split(/\s+/).slice(-1)[0] || "Buyer").trim(); }
const has = (v, re) => re.test(String(v || ""));
const isNewBuild = (l) => has(l.homeType || l.propertyType, /new construction/i);
const wfh = (l) => has(l.workFromHome, /full|few|yes/i);

/* ---------------- icons ---------------- */
const ICONS = {
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  dollar: '<path d="M12 2v20M17 6.5c-1-1.5-3-2.5-5-2.5-2.8 0-4.5 1.4-4.5 3.4 0 4.6 10 2.6 10 7.6 0 2-1.9 3.5-5 3.5-2.4 0-4.4-1-5.5-2.7"/>',
  house: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  bed: '<path d="M3 18V7M21 18v-6a3 3 0 0 0-3-3h-8v9M3 14h18"/><circle cx="7" cy="11" r="1.6"/>',
  tree: '<path d="M12 22v-6"/><path d="M12 2l6 9h-3l4 5H5l4-5H6z"/>',
  laptop: '<rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2 19h20"/>',
  pin: '<path d="M12 22s7-7 7-12a7 7 0 1 0-14 0c0 5 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M15 8l2 2"/>',
  school: '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c0 1.5 3 3 6 3s6-1.5 6-3v-5"/>',
  check: '<path d="M4 12l5 5L20 6"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  car: '<path d="M5 16V11l2-5h10l2 5v5"/><path d="M3 16h18v3H3z"/><circle cx="7.5" cy="13" r="1"/><circle cx="16.5" cy="13" r="1"/>',
  card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  bank: '<path d="M3 10l9-6 9 6"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18"/>',
  sofa: '<path d="M4 12V9a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v3"/><path d="M2 12h20v5H2zM5 17v2M19 17v2"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/>',
};
const icon = (n, c = RED, s = 22, w = 2) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;

/* ---------------- page frame ---------------- */
const CSS = `
@page{size:816px 1056px;margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff}
body{font-family:Inter,system-ui,sans-serif;color:${INK};-webkit-print-color-adjust:exact;print-color-adjust:exact}
a{color:${RED};text-decoration:underline;text-underline-offset:2px}
.page{width:816px;height:1056px;position:relative;overflow:hidden;display:flex;flex-direction:column;page-break-after:always;break-after:page}
.page:last-child{page-break-after:auto;break-after:auto}
.body{padding:0 56px;flex:1;display:flex;flex-direction:column}
.h1{margin:10px 0 0;font-family:Archivo,sans-serif;font-weight:900;font-size:38px;line-height:1.05;letter-spacing:-.015em}
.sub{margin:10px 0 0;font-size:15.5px;line-height:1.5;color:#333;max-width:650px}
.h2{margin:0 0 10px;font-family:Archivo,sans-serif;font-weight:800;font-size:20px;line-height:1.15}
.kick{margin:0;font-size:12px;letter-spacing:.14em;text-transform:uppercase;font-weight:700;color:${DK}}
.muted{color:${MUTED}}
.grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
.grid4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
.sand{background:${SAND};border-radius:12px}
.small{font-size:12px;line-height:1.5;color:${MUTED}}
table{width:100%;border-collapse:collapse}
th{background:${INK};color:#fff;text-align:left;padding:9px 12px;font-size:12px;letter-spacing:.06em;text-transform:uppercase}
td{padding:9px 12px;border-bottom:1px solid #E4E0DA}
.num{text-align:right}
`;
function frame(kicker, who, n, total, inner) {
  return `<section class="page">
<div style="height:8px;background:${RED}"></div>
<div style="padding:22px 56px 0;display:flex;justify-content:space-between;align-items:center">
<p class="kick">${kicker}</p><p class="kick" style="color:${MUTED};letter-spacing:.12em">Home Purchase Plan · ${esc(who)}</p></div>
<div class="body">${inner}</div>
<div style="margin-top:auto;padding:14px 56px 30px;border-top:1px solid #E4E0DA;display:flex;justify-content:space-between;align-items:center;gap:20px">
<div style="display:flex;align-items:center;gap:14px"><div class="logo" role="img" aria-label="Red 1 Realty" style="height:26px;width:96px"></div>
<p style="margin:0;font-size:12px;line-height:1.45;color:${MUTED}">Will Gagnon, REALTOR® · Red 1 Realty · <a href="tel:6145714697" style="color:${MUTED}">${PHONE}</a> · <a href="mailto:${EMAIL}" style="color:${MUTED}">${EMAIL}</a></p></div>
<p style="margin:0;font-size:12px;font-weight:700;white-space:nowrap">Page ${n} of ${total}</p></div>
</section>`;
}
const h1 = (t, s) => `<h1 class="h1">${t}</h1>${s ? `<p class="sub">${s}</p>` : ""}`;
const li = (t) => `<li style="display:flex;gap:10px;align-items:flex-start;margin:0 0 9px">${icon("check", RED, 18, 2.5)}<span>${t}</span></li>`;
const stars = (r, c) => `<span style="font-size:12px;white-space:nowrap"><b style="color:${RED}">★ ${r}</b> · ${Number(c).toLocaleString("en-US")}</span>`;

/* ---------------- money math ---------------- */
function payment(P, ratePct, taxPct) {
  const r = ratePct / 100 / 12, base = P * 0.965, L = base * (1 + FHA_UF / 100);
  const pi = L * r / (1 - Math.pow(1 + r, -360));
  const d = { pi, tax: P * taxPct / 100 / 12, mip: base * FHA_MIP / 100 / 12, ins: P * INS_PCT / 100 / 12 };
  d.total = d.pi + d.tax + d.mip + d.ins;
  return d;
}

/* ---------------- pages ---------------- */
function pCover(L, d) {
  const who = nameOf(L), city = d.cities[0];
  const score = parseInt(L.readinessScore, 10);
  const C = 2 * Math.PI * 46;
  const ring = Number.isFinite(score) ? `<div style="width:150px;text-align:center">
<svg width="128" height="128" viewBox="0 0 120 120"><circle cx="60" cy="60" r="46" fill="none" stroke="#3A3A3A" stroke-width="12"/>
<circle cx="60" cy="60" r="46" fill="none" stroke="${RED}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${(C * score / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 60 60)"/>
<text x="60" y="64" text-anchor="middle" font-family="Archivo,sans-serif" font-weight="900" font-size="34" fill="#fff">${score}</text>
<text x="60" y="84" text-anchor="middle" font-family="Inter,sans-serif" font-size="11" fill="#D6D2CC">of 100</text></svg>
<p style="margin:6px 0 0;font-size:13px;font-weight:700">Readiness: ${esc(L.readinessTier || "")}</p></div>` : "";
  const photo = d.cover
    ? `<img src="${esc(d.cover.url)}" alt="" style="width:816px;height:470px;object-fit:cover;display:block;filter:grayscale(100%) contrast(1.05)">
<p style="position:absolute;right:16px;bottom:18px;margin:0;font-size:12px;color:#fff;background:rgba(20,20,20,.72);padding:3px 8px;border-radius:4px">${esc(d.cover.place)}${d.cover.author ? " · Photo: " + esc(d.cover.author) + " via Google" : ""}</p>`
    : `<svg width="816" height="470" viewBox="0 0 816 470" style="display:block"><rect width="816" height="470" fill="${INK}"/>
${Array.from({ length: 9 }, (_, i) => `<path d="M${-60 + i * 110} 470 L${40 + i * 110} 330 L${140 + i * 110} 470" fill="${i % 3 === 0 ? RED : "#2A2A2A"}"/>`).join("")}
<path d="M300 300 L408 210 L516 300 V420 H300 Z" fill="none" stroke="#fff" stroke-width="10" stroke-linejoin="round"/><rect x="384" y="340" width="48" height="80" fill="${RED}"/></svg>`;
  const looking = [isNewBuild(L) ? "New build" : (L.homeType || L.propertyType || "Home").split(",")[0], L.bedrooms ? L.bedrooms + " bed" : ""].filter(Boolean).join(", ");
  return `<section class="page">
<div style="height:92px;padding:0 56px;display:flex;justify-content:space-between;align-items:center">
<div class="logo" role="img" aria-label="Red 1 Realty" style="height:44px;width:162px"></div>
<p style="margin:0;font-size:13px;line-height:1.4;text-align:right;color:${MUTED}">Prepared by <b style="color:${INK}">Will Gagnon, REALTOR®</b><br>${esc(d.dateLong)}</p></div>
<div style="position:relative;height:470px;background:${INK}">${photo}<div style="position:absolute;left:0;bottom:0;width:816px;height:10px;background:${RED}"></div></div>
<div style="flex:1;background:${INK};color:#fff;padding:40px 56px;display:flex;flex-direction:column">
<div style="display:flex;justify-content:space-between;gap:32px;align-items:flex-start"><div style="flex:1">
<p style="margin:0;font-size:13px;letter-spacing:.18em;text-transform:uppercase;font-weight:700;color:#FF8A8A">Home Purchase Plan &amp; Buyer Guide</p>
<h1 style="margin:12px 0 0;font-family:Archivo,sans-serif;font-weight:900;font-size:52px;line-height:1;letter-spacing:-.02em">${city ? "Your path to a home in " + esc(city.city) : "Your path to your first home"}</h1>
<p style="margin:16px 0 0;font-size:18px;color:#E5E1DB">Prepared for <b style="color:#fff">${esc(who)}</b></p></div>${ring}</div>
<div class="grid3" style="margin-top:auto">
${[["Timeline", L.timeline || L.timelineToPurchase || "Flexible"], ["Budget", k(d.budget[0]) + " to " + k(d.budget[1])], ["Looking for", looking]].map(([a, b]) =>
    `<div style="border-top:3px solid ${RED};padding-top:10px"><p style="margin:0;font-size:12px;color:#D6D2CC;text-transform:uppercase;letter-spacing:.1em">${a}</p><p style="margin:4px 0 0;font-family:Archivo,sans-serif;font-weight:800;font-size:20px">${esc(b)}</p></div>`).join("")}
</div></div></section>`;
}

function pGoals(L, d, n, T) {
  const where = d.cities.map((c) => c.city + ", " + c.state).join(" · ") || "Still deciding";
  const cards = [["cal", "When", L.timeline || L.timelineToPurchase], ["dollar", "Budget", money(d.budget[0]) + " to " + money(d.budget[1])],
    ["house", "Home type", L.homeType || L.propertyType], ["bed", "Size", [L.bedrooms && L.bedrooms + " bedrooms", L.bathrooms && L.bathrooms + " baths"].filter(Boolean).join(" · ")],
    ["tree", "Must-have", L.mustHave || L.mustHaveFeatures || "Tell me yours"], ["laptop", "Work", L.workFromHome ? (wfh(L) ? "From home, " + String(L.workFromHome).toLowerCase() : "Outside the home") : "Not given"],
    ["pin", "Where", where + (L.communityType ? " · " + String(L.communityType).toLowerCase() : "")], ["key", "First home?", L.firstTime || (/first/i.test(L.primaryReason || "") ? "Yes" : "Not given")]];
  const cg = cards.map(([i, l, v]) => `<div class="sand" style="padding:16px 16px 14px;display:flex;flex-direction:column;gap:8px">${icon(i)}<p style="margin:0;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:${MUTED};font-weight:600">${l}</p><p style="margin:0;font-family:Archivo,sans-serif;font-weight:800;font-size:16px;line-height:1.2">${esc(v || "Not given")}</p></div>`).join("");
  const must = String(L.mustHave || L.mustHaveFeatures || "").split(/,\s*/).filter(Boolean);
  if (L.bedrooms) must.push(L.bedrooms + " bedrooms");
  if (L.bathrooms) must.push(L.bathrooms + " bathrooms");
  if (isNewBuild(L)) must.push("Newly built home");
  const ask = [];
  if (wfh(L)) ask.push("A quiet room you can close the door on for work");
  ask.push("Internet providers and speeds at that exact address");
  if (isNewBuild(L)) ask.push("The builder's warranty: what it covers and for how long");
  if (isNewBuild(L) || /condo|town/i.test(L.homeType || L.propertyType || "")) ask.push("HOA fees and rules");
  else ask.push("Age of the roof, furnace and water heater");
  const tip = isNewBuild(L)
    ? ["One tip for new construction", "Bring your agent to your very first visit at a builder's model home. Many builders only let your agent represent you if they are with you, or named, the first time you sign in."]
    : ["One tip before you tour", "Get pre-approved first. Sellers take your offer more seriously, and you will know exactly what fits your budget."];
  return frame("Section 1 · Your goals", nameOf(L), n, T, `${h1("What you told us you want", "This plan is built from your answers. If anything here is off, tell me and I will update your guide.")}
<div class="grid4" style="margin-top:24px">${cg}</div>
<div class="grid2" style="margin-top:28px;gap:28px"><div><h2 class="h2">Must-haves</h2><ul style="list-style:none;margin:0;padding:0;font-size:15px;line-height:1.45">${must.slice(0, 5).map((m) => li(esc(m))).join("")}</ul></div>
<div><h2 class="h2">Worth asking about on every tour</h2><ul style="list-style:none;margin:0;padding:0;font-size:15px;line-height:1.45">${ask.map((a) => li(esc(a))).join("")}</ul></div></div>
<div style="margin-top:24px;border-left:6px solid ${RED};background:${SAND};padding:16px 20px;border-radius:0 12px 12px 0">
<p style="margin:0;font-family:Archivo,sans-serif;font-weight:800;font-size:17px">${tip[0]}</p><p style="margin:6px 0 0;font-size:15px;line-height:1.55;color:#333">${tip[1]}</p></div>`);
}

const MEAN = {
  credit: { "740 or higher": "Excellent. Expect the best rates.", "680 – 739": "Good. Most loan types are open to you.", "620 – 679": "Fair. FHA loans are a good fit.", "580 – 619": "FHA may work; raising it a little helps.", "Below 580": "Let's build it up before you apply.", "I don't know": "Check it free before you talk to a lender." },
  downPayment: { "$25,000 or more": "A strong start toward down payment and costs.", "$10,000 – $25,000": "Enough for many first-time loans.", "$5,000 – $10,000": "Down payment help can stretch this.", "Under $5,000": "Down payment help can close this gap.", "Nothing saved yet": "Start a monthly transfer now; help programs exist." },
  income: { "W-2 job, 2+ years": "Lenders like steady, documented pay.", "W-2 job, less than 2 years": "Fine; keep your job steady until closing.", "Self-employed / 1099": "Have 2 years of tax returns ready.", "Mix of W-2 and side income": "Side income counts once it has a track record.", "Retired / fixed income": "Award letters and statements document it.", "Between jobs": "Lenders will want a start date and pay stub." },
  debts: { "Under $300": "Low. Great for qualifying.", "$300 – $700": "Keep these steady until you close.", "$700 – $1,200": "Paying one off raises your budget.", "Over $1,200": "Lowering these is your fastest win." },
  preApproval: { "Yes, I'm pre-approved": "Done. Keep your letter current.", "I'm pre-qualified (quick estimate)": "Next, a full pre-approval.", "I've started an application": "Finish it and get your letter.", "Not yet": "Your first big step." },
};
function pMoney(L, d, n, T) {
  const rows = [["Credit score range", L.credit, MEAN.credit], ["Saved for down payment", L.downPayment, MEAN.downPayment], ["Income", L.income, MEAN.income],
    ["Monthly debt payments", L.debts, MEAN.debts], ["Pre-approval", L.preApproval || L.preApprovalStatus, MEAN.preApproval], ["Interest in buyer programs", L.assistance, {}]]
    .filter((r) => r[1]).map(([a, b, m]) => `<tr><td style="font-weight:600">${a}</td><td style="font-family:Archivo,sans-serif;font-weight:800">${esc(b)}</td><td style="color:#333">${esc(m[b] || "")}</td></tr>`).join("");
  const mid = Math.round((d.budget[0] + d.budget[1]) / 2 / 5000) * 5000;
  const oh = d.state === "OH";
  const help = oh
    ? `<p class="kick" style="color:#FF8A8A">Ohio down payment help</p><p style="margin:8px 0 0;font-family:Archivo,sans-serif;font-weight:800;font-size:20px;line-height:1.2">3% to 3.5% of the price, from OHFA</p>
<p style="margin:8px 0 0;font-size:14px;line-height:1.5;color:#E5E1DB">The Ohio Housing Finance Agency offers 3% help on conventional loans and 3.5% on FHA, VA and USDA loans, for eligible first-time buyers.</p>
<p style="margin:12px 0 0;font-size:14px"><a href="https://myohiohome.org/qualify/default.aspx" style="color:#fff">See if you qualify</a> · <a href="https://myohiohome.org/downpaymentassistance.aspx" style="color:#fff">How the help works</a></p>`
    : `<p class="kick" style="color:#FF8A8A">Down payment help</p><p style="margin:8px 0 0;font-family:Archivo,sans-serif;font-weight:800;font-size:20px;line-height:1.2">Ask about ${esc(STATES[d.state] || "your state")}'s first-time buyer programs</p>
<p style="margin:8px 0 0;font-size:14px;line-height:1.5;color:#E5E1DB">Most states have a housing finance agency that helps first-time buyers with the down payment. I can point you to the right one.</p>`;
  return frame("Section 2 · Your money", nameOf(L), n, T, `${h1("Where your finances stand today", Number.isFinite(parseInt(L.readinessScore, 10)) ? `Your readiness score is ${parseInt(L.readinessScore, 10)} of 100. The steps in this guide move that number up.` : "Here is what your answers tell a lender, and what to do about each one.")}
<table style="margin-top:22px;font-size:14px;line-height:1.4"><thead><tr><th>Item</th><th>Your answer</th><th>What it means</th></tr></thead><tbody>${rows}</tbody></table>
<div class="grid2" style="margin-top:24px;gap:16px"><div style="background:${INK};color:#fff;border-radius:14px;padding:20px 22px">${help}</div>
<div class="sand" style="border-radius:14px;padding:20px 22px"><p class="kick">Quick math at ${money(mid)}</p>
<div class="grid2" style="margin-top:10px;gap:10px"><div><p style="margin:0;font-family:Archivo,sans-serif;font-weight:900;font-size:26px">${money(mid * 0.035)}</p><p class="small" style="margin:2px 0 0">3.5% down (FHA)</p></div>
<div><p style="margin:0;font-family:Archivo,sans-serif;font-weight:900;font-size:26px">${money(mid * 0.03)}</p><p class="small" style="margin:2px 0 0">3% down (conventional)</p></div></div>
<p style="margin:12px 0 0;font-size:14px;line-height:1.5;color:#333">Plan for closing costs too, often 2% to 5% of the price. With under 20% down, expect mortgage insurance in the monthly payment.</p>
${oh ? `<p style="margin:10px 0 0;font-size:14px"><a href="https://tos.ohio.gov/homebuyerplus/">Ohio Homebuyer Plus savings accounts</a></p>` : ""}</div></div>`);
}

function pPayment(L, d, n, T) {
  const prices = [d.budget[0], Math.round((d.budget[0] + d.budget[1]) / 2 / 5000) * 5000, d.budget[1]];
  const pays = prices.map((P) => payment(P, d.rate.rate30, d.taxPct));
  const mx = Math.max(...pays.map((p) => p.total));
  const cols = prices.map((P, i) => {
    const p = pays[i], hl = i === 1;
    const seg = [["Principal & interest", p.pi, INK], ["Property tax", p.tax, RED], ["Mortgage insurance", p.mip, "#8A847C"], ["Home insurance", p.ins, "#D6D2CC"]];
    return `<div style="border:${hl ? "3px solid " + RED : "1px solid #E4E0DA"};border-radius:14px;padding:16px 16px 14px;display:flex;flex-direction:column">
<p style="margin:0;font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:${MUTED};font-weight:700">Home price</p>
<p style="margin:2px 0 0;font-family:Archivo,sans-serif;font-weight:900;font-size:24px">${money(P)}</p>
<div style="height:236px;display:flex;flex-direction:column;justify-content:flex-end;margin:12px 0 10px"><div style="width:70px;margin:0 auto;border-radius:6px;overflow:hidden;display:flex;flex-direction:column">${seg.map(([, v, c]) => `<div style="height:${Math.round(v / mx * 230)}px;background:${c}"></div>`).join("")}</div></div>
<p style="margin:0;text-align:center;font-family:Archivo,sans-serif;font-weight:900;font-size:30px;color:${hl ? RED : INK}">${money(p.total)}<span style="font-size:14px;font-weight:700;color:${MUTED}"> /mo</span></p>
<div style="margin-top:10px;border-top:1px solid #E4E0DA;padding-top:8px">${seg.map(([nm, v, c]) => `<div style="display:flex;justify-content:space-between;font-size:13px;padding:3px 0"><span style="display:flex;gap:6px;align-items:center"><span style="width:10px;height:10px;background:${c};border-radius:2px;border:1px solid #CFCAC3"></span>${nm}</span><b>${money(v)}</b></div>`).join("")}</div></div>`;
  }).join("");
  const save = pays[1].total - payment(prices[1], d.rate.rate30 - 0.5, d.taxPct).total;
  return frame("Section 2 · Your money", nameOf(L), n, T, `${h1("What your budget costs each month", "An estimate for an FHA loan with 3.5% down, at this week's average rate. Your lender's quote will differ.")}
<div style="margin-top:16px;align-self:flex-start;display:inline-flex;gap:10px;align-items:center;background:${INK};color:#fff;border-radius:999px;padding:8px 16px">
<span style="font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:#FF8A8A;font-weight:700">Today's rate</span><span style="font-family:Archivo,sans-serif;font-weight:900;font-size:18px">${d.rate.rate30}%</span>
<span style="font-size:13px;color:#E5E1DB">30-year fixed average, week of ${esc(d.rate.asOf)}</span></div>
<div class="grid3" style="margin-top:18px">${cols}</div>
<div class="grid2" style="margin-top:18px;gap:16px"><div class="sand" style="padding:14px 16px;font-size:13px;line-height:1.5;color:#333"><p style="margin:0 0 4px;font-weight:800;color:${INK}">How this estimate is built</p>
Property tax ${d.taxPct}% of the price a year (${esc(d.taxSource)}, Census). Home insurance ${INS_PCT}% a year (Ohio average, NerdWallet). FHA fees: ${FHA_UF}% added to the loan, plus ${FHA_MIP}% a year. HOA dues are not included.</div>
<div class="sand" style="padding:14px 16px;font-size:13px;line-height:1.5;color:#333"><p style="margin:0 0 4px;font-weight:800;color:${INK}">If rates drop</p>
Every half point lower saves about <b>${money(save)} a month</b> at ${money(prices[1])}. Rates change weekly; <a href="https://www.freddiemac.com/pmms">see this week's average</a>.</div></div>`);
}

function pCash(L, d, n, T) {
  const oh = d.state === "OH";
  const prices = [d.budget[0], Math.round((d.budget[0] + d.budget[1]) / 2 / 5000) * 5000, d.budget[1]];
  const rows = prices.map((P) => {
    const dn = P * 0.035, cc = P * CLOSING_PCT / 100, help = oh ? P * 0.035 : 0;
    return `<tr><td style="font-family:Archivo,sans-serif;font-weight:800">${money(P)}</td><td class="num">${money(dn)}</td><td class="num">${money(cc)}</td><td class="num" style="font-weight:800">${money(dn + cc)}</td>${oh ? `<td class="num" style="color:${DK};font-weight:800">−${money(help)}</td><td class="num" style="font-family:Archivo,sans-serif;font-weight:900;font-size:16px">${money(dn + cc - help)}</td>` : ""}</tr>`;
  }).join("");
  const P = prices[1], need = P * 0.065, help = oh ? P * 0.035 : 0;
  const ways = [
    oh ? ["bank", "Ohio down payment help", "OHFA offers 3.5% of the price on FHA loans. Ask the lender how it is repaid or forgiven.", "https://myohiohome.org/downpaymentassistance.aspx"] : ["bank", "State down payment help", "Ask about your state housing finance agency's first-time buyer program.", ""],
    ["house", "Builder or seller credits", "On an FHA loan the seller can pay up to 6% of the price toward your costs." + (isNewBuild(L) ? " Builders often offer credits with their own lender." : ""), ""],
    ["dollar", "Lender credits", "A slightly higher rate can buy down your closing costs. Compare 2 or 3 Loan Estimates side by side.", ""],
    oh ? ["key", "Ohio Homebuyer Plus", "A state savings account for your home fund that earns a boosted rate.", "https://tos.ohio.gov/homebuyerplus/"] : ["key", "Gift funds", "Family can gift money toward your down payment with a signed gift letter.", ""],
  ];
  const saved = L.downPayment ? `You have saved ${String(L.downPayment).replace(/^\$/, "$").toLowerCase()}` : "Every dollar saved helps";
  return frame("Section 2 · Your money", nameOf(L), n, T, `${h1("Cash to close: what you bring to the table", "Down payment plus closing costs" + (oh ? ", and how much Ohio's help can take off. Estimates for an FHA loan in Ohio." : ". Estimates for an FHA loan."))}
<div style="margin-top:18px;display:flex;gap:18px;align-items:stretch"><div style="flex:1;background:${INK};color:#fff;border-radius:14px;padding:18px 20px">
<p class="kick" style="color:#FF8A8A">At ${money(P)}</p><div style="margin-top:12px;display:flex;flex-direction:column;gap:10px">
<div><div style="display:flex;justify-content:space-between;font-size:13px;color:#E5E1DB"><span>Cash needed</span><b style="color:#fff">${money(need)}</b></div><div style="height:14px;background:#fff;border-radius:999px;margin-top:4px"></div></div>
${oh ? `<div><div style="display:flex;justify-content:space-between;font-size:13px;color:#E5E1DB"><span>Ohio help may cover</span><b style="color:#FF8A8A">${money(help)}</b></div><div style="height:14px;width:${Math.round(help / need * 100)}%;background:${RED};border-radius:999px;margin-top:4px"></div></div>` : ""}
<div><div style="display:flex;justify-content:space-between;font-size:13px;color:#E5E1DB"><span>Left for you</span><b style="color:#fff">${money(need - help)}</b></div><div style="height:14px;width:${Math.round((need - help) / need * 100)}%;background:#8A847C;border-radius:999px;margin-top:4px"></div></div></div></div>
<div class="sand" style="width:250px;border-radius:14px;padding:18px 20px;font-size:14px;line-height:1.5;color:#333"><p style="margin:0;font-family:Archivo,sans-serif;font-weight:800;font-size:17px;color:${INK}">${esc(saved)}</p>
<p style="margin:6px 0 0">Credits from the ${isNewBuild(L) ? "builder" : "seller"} and down payment help can shrink the gap a lot.</p></div></div>
<table style="margin-top:18px;font-size:14px"><thead><tr><th>Price</th><th class="num">3.5% down</th><th class="num">Closing costs*</th><th class="num">Total</th>${oh ? '<th class="num">Ohio help</th><th class="num">Left for you</th>' : ""}</tr></thead><tbody>${rows}</tbody></table>
<p class="small" style="margin:6px 0 0">*Estimated at ${CLOSING_PCT}% of the price, including prepaid taxes and insurance. Closing costs often run 2% to 5%. Your lender's Loan Estimate gives the real number.</p>
<h2 class="h2" style="margin-top:18px">Ways to bring less cash</h2>
<div class="grid2" style="gap:10px">${ways.map(([i, t, x, u]) => `<div class="sand" style="display:flex;gap:12px;align-items:flex-start;padding:12px 14px">${icon(i)}<div><p style="margin:0;font-weight:800;font-size:14px">${t}</p><p style="margin:3px 0 0;font-size:13px;line-height:1.45;color:#333">${x}${u ? ` <a href="${u}">Learn more</a>` : ""}</p></div></div>`).join("")}</div>`);
}

function pRoad(L, d, n, T) {
  const steps = [["Make your plan with Will", "About an hour", "We go over this guide, your budget and the areas you like."],
    ["Get pre-approved", "1 to 2 weeks", "Send your documents to a lender and get your letter."],
    [isNewBuild(L) ? "Tour homes and builder communities" : "Tour homes", "1 to 3 months", (isNewBuild(L) ? "Bring me to every first builder visit. " : "") + "Use the tour checklist in this guide."],
    ["Make an offer", "1 to 3 days", "We agree on price, credits, contingencies and dates."],
    ["Inspection", "About 7 to 10 days", "A licensed inspector checks the home; we ask for repairs or credits."],
    ["Appraisal and final loan approval", "2 to 4 weeks", "The lender confirms the home's value and signs off on your loan."],
    ["Final walk-through", "1 to 2 days before closing", "Make sure everything works and agreed repairs are done."],
    ["Closing day: keys!", "About 30 to 45 days after your offer is accepted", "Sign, pay your cash to close, and move in."]];
  const sp = steps.map(([t, du, x], i) => {
    const last = i === steps.length - 1;
    return `<div style="display:flex;gap:16px"><div style="display:flex;flex-direction:column;align-items:center;width:40px;flex:none">
<div style="width:36px;height:36px;border-radius:999px;background:${last ? RED : INK};color:#fff;display:flex;align-items:center;justify-content:center;font-family:Archivo,sans-serif;font-weight:900;font-size:16px">${i + 1}</div>
${last ? "" : '<div style="flex:1;width:3px;background:#E4E0DA;min-height:22px"></div>'}</div>
<div style="flex:1;padding-bottom:14px"><div style="display:flex;justify-content:space-between;gap:12px;align-items:baseline"><p style="margin:6px 0 0;font-family:Archivo,sans-serif;font-weight:800;font-size:17px">${t}</p><p style="margin:0;font-size:12px;font-weight:700;color:${DK};text-align:right;white-space:nowrap">${du}</p></div>
<p style="margin:3px 0 0;font-size:14px;line-height:1.45;color:#333">${x}</p></div></div>`;
  }).join("");
  return frame("Section 3 · The process", nameOf(L), n, T, `${h1("From pre-approval to keys", "The whole buying process on one page, with roughly how long each step takes.")}
<div style="margin-top:20px">${sp}</div>
${isNewBuild(L) ? `<div style="margin-top:6px;border-left:6px solid ${RED};background:${SAND};padding:12px 16px;border-radius:0 12px 12px 0;font-size:14px;line-height:1.5;color:#333"><b style="color:${INK}">Buying a home that isn't built yet?</b> Add the build time the builder quotes, often several months, between the offer and the final walk-through.</div>` : ""}`);
}

const PLANS = {
  fast: ["As soon as possible", [["Weeks 1–2", "Get pre-approved", ["Call 2 or 3 lenders this week", "Send the documents below", "Get your pre-approval letter"]], ["Weeks 2–6", "Shop", ["Set up listing alerts", "Tour the best matches with me", "Decide fast on the right one"]], ["Weeks 4–8", "Offer and contract", ["Price, contingencies, dates", "Inspection", "Appraisal"]], ["Weeks 8–12", "Close", ["Final loan approval", "Final walk-through", "Sign, get your keys"]]]],
  "3-6": ["3 to 6 months", [["Month 1", "Get ready", ["Pull your free credit reports", "Pay on time; no new loans", "Gather your documents"]], ["Months 1–2", "Get pre-approved", ["Talk to 2 or 3 lenders", "Ask about down payment help", "Get your letter"]], ["Months 2–4", "Shop", ["Listing alerts and tours", "Use the tour checklist", "Compare your top picks"]], ["Months 4–5", "Offer and contract", ["Price, credits, dates", "Inspection and appraisal", "Pick a closing date"]], ["Months 5–6", "Close and move in", ["Final approval", "Walk-through", "Keys!"]]]],
  "6-12": ["6 to 12 months", [["Months 1–2", "Get ready", ['Pull free credit reports at <a href="https://www.annualcreditreport.com">annualcreditreport.com</a>', "Pay on time; no new cards or car loans", "Start an automatic savings transfer"]], ["Months 3–4", "Get pre-approved", ["Talk to 2 or 3 lenders", "Send the documents below", "Get your pre-approval letter"]], ["Months 5–8", "Shop", ["Tour homes with me", "Compare new builds and resales", "Check the must-haves on every visit"]], ["Months 8–10", "Offer and contract", ["Price, contingencies, closing date", "Inspection, even on a new build", "Pick upgrades within budget"]], ["Months 10–12", "Close and move in", ["Appraisal and final loan approval", "Final walk-through", "Sign, get your keys"]]]],
  long: ["More than a year", [["Now – month 3", "Build your base", ["Check your credit and fix errors", "Pay down a card or loan", "Start saving every month"]], ["Months 4–8", "Learn the market", ["Visit open houses for ideas", "Watch prices in your areas", "Ask about down payment help"]], ["Months 9–12", "Get pre-approved", ["Talk to 2 or 3 lenders", "Get your letter", "Set up listing alerts"]], ["Year 2", "Shop and buy", ["Tour with me", "Offer, inspection, appraisal", "Close and move in"]]]],
};
function pTimeline(L, d, n, T) {
  const t = String(L.timeline || L.timelineToPurchase || "");
  const plan = /asap|soon|0.?3|0–3/i.test(t) ? PLANS.fast : /3.?.?6/.test(t) && !/12/.test(t) ? PLANS["3-6"] : /6.?.?12/.test(t) ? PLANS["6-12"] : PLANS.long;
  const cols = plan[1].map(([m, ti, items], i) => `<div style="display:flex;flex-direction:column"><div style="height:10px;background:${i === 0 ? RED : INK};border-radius:999px"></div>
<p style="margin:12px 0 0;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:${DK};font-weight:700">${m}</p><p style="margin:4px 0 0;font-family:Archivo,sans-serif;font-weight:800;font-size:17px;line-height:1.15">${ti}</p>
<ul style="margin:10px 0 0;padding-left:16px;font-size:13px;line-height:1.45;color:#333">${items.map((x) => `<li style="margin:0 0 6px">${x}</li>`).join("")}</ul></div>`).join("");
  const docs = ["Last 2 years of W-2s" + (has(L.income, /self/i) ? " or tax returns" : ""), "Pay stubs from the last 30 days", "2 months of bank statements, every page", "Photo ID", "Records for any other income", "A short note on any credit issue"];
  return frame("Section 3 · The process", nameOf(L), n, T, `${h1("Your " + plan[0].toLowerCase() + " plan", "Built around the timeline you gave us. Each step gets you closer to the keys.")}
<div style="margin-top:28px;display:grid;grid-template-columns:repeat(${plan[1].length},minmax(0,1fr));gap:14px">${cols}</div>
<div class="grid2" style="margin-top:30px;gap:24px"><div><h2 class="h2">Pre-approval checklist</h2><ul style="list-style:none;margin:0;padding:0;font-size:14px;line-height:1.4">${docs.map((x) => `<li style="display:flex;gap:8px;align-items:flex-start;margin:0 0 8px"><span style="width:16px;height:16px;border:2px solid ${INK};border-radius:3px;flex:none;margin-top:2px"></span><span>${x}</span></li>`).join("")}</ul></div>
<div><h2 class="h2">What goes in an offer</h2><ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.5;color:#333">
<li style="margin:0 0 6px"><b>Price</b> and any help you ask for with closing costs</li><li style="margin:0 0 6px"><b>Earnest money</b>, the deposit that shows you are serious</li>
<li style="margin:0 0 6px"><b>Contingencies</b> for financing, inspection and appraisal</li><li style="margin:0 0 6px"><b>Dates</b> for closing and move-in</li></ul></div></div>`);
}

function pMistakes(L, d, n, T) {
  const mis = [["car", "New car or other loans", "A new payment raises your debt and can cancel your approval."], ["briefcase", "Changing jobs", "Lenders check your job again right before closing. Talk to them first."],
    ["sofa", "Big buys on credit", "Furniture and appliances can wait until after you get the keys."], ["card", "Opening or closing cards", "Either can drop your credit score at the worst time."],
    ["bank", "Cash with no paper trail", "Large deposits need records. Keep every bank statement."], ["search", "Skipping the inspection", isNewBuild(L) ? "Even new builds. Inspect before drywall and again at the end." : "It's your best protection against costly surprises."],
    isNewBuild(L) ? ["house", "Builder visit without your agent", "You may lose your right to have your own agent there."] : ["house", "Falling for the first house", "Tour a few and compare with the checklist before you offer."],
    ["dollar", "Only one lender", "Compare 2 or 3 Loan Estimates. Rates and fees vary a lot."]];
  const ml = mis.map(([i, t, x]) => `<div style="border:1px solid #E4E0DA;border-radius:14px;padding:16px;display:flex;gap:14px;align-items:flex-start">
<div style="width:44px;height:44px;border-radius:12px;background:#FFF0F0;display:flex;align-items:center;justify-content:center;flex:none;position:relative">${icon(i, RED, 24)}<svg width="18" height="18" viewBox="0 0 24 24" style="position:absolute;right:-5px;top:-5px"><circle cx="12" cy="12" r="11" fill="${RED}"/><path d="M8 8l8 8M16 8l-8 8" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/></svg></div>
<div><p style="margin:0;font-family:Archivo,sans-serif;font-weight:800;font-size:16px">${t}</p><p style="margin:4px 0 0;font-size:14px;line-height:1.45;color:#333">${x}</p></div></div>`).join("");
  return frame("Section 3 · The process", nameOf(L), n, T, `${h1("8 mistakes to avoid before closing", "From pre-approval to closing day, keep your money and credit exactly as they are. When in doubt, call me or your lender first.")}
<div class="grid2" style="margin-top:22px;gap:12px">${ml}</div>
<div style="margin-top:20px;background:${INK};color:#fff;border-radius:14px;padding:16px 20px;display:flex;gap:14px;align-items:center">${icon("check", "#fff", 26, 2.5)}<p style="margin:0;font-size:15px;line-height:1.5">The safest plan: pay every bill on time, keep saving, and change nothing else until you have your keys.</p></div>`);
}

function pCity(L, d, c, n, T) {
  const a = c.area;
  const st = STATES[c.state] || c.state;
  if (!a || !a.ok) {
    return frame("Section 4 · Your city", nameOf(L), n, T, `${h1(esc(c.city) + ", " + esc(c.state))}<p class="sub">I couldn't find Census figures for this city by name. I'll pull them for you by hand.</p>`);
  }
  const s = a.stats, ss = a.stateStats || {};
  const stats = [["Typical home value", s.medianHomeValue && money(s.medianHomeValue), ss.medianHomeValue && st + " " + money(ss.medianHomeValue)], ["Typical rent", s.medianRent && money(s.medianRent) + " / mo", ss.medianRent && st + " " + money(ss.medianRent)],
    ["Average commute", s.commuteMinutes && s.commuteMinutes + " min", ss.commuteMinutes && st + " " + ss.commuteMinutes + " min"], ["Homes lived in by owners", s.ownerOccupiedPct && s.ownerOccupiedPct + "%", "of occupied homes"],
    ["Typical year built", s.medianYearBuilt, "half are older"], ["Yearly property tax", s.medianRealEstateTaxes && money(s.medianRealEstateTaxes), s.taxRatePct && "about " + s.taxRatePct + "% of value"]]
    .filter((x) => x[1]).map(([x, y, z], i) => `<div style="border-top:4px solid ${i === 0 ? RED : INK};padding-top:10px"><p class="small" style="margin:0">${x}</p><p style="margin:4px 0 0;font-family:Archivo,sans-serif;font-weight:800;font-size:24px">${esc(y)}</p><p class="small" style="margin:2px 0 0">${esc(z || "")}</p></div>`).join("");
  const v = s.medianHomeValue || 0, top = Math.max(d.budget[1] * 1.15, v * 1.2, 1);
  const verdict = !v ? "" : v < d.budget[0] * 0.8 ? "well above the typical home" : v > d.budget[1] ? "below the typical home" : "right around the typical home";
  const explain = !v ? "" : v < d.budget[0] * 0.8 ? `Many homes here are older and priced lower, so your ${k(d.budget[0])} to ${k(d.budget[1])} range points to the newer and larger homes in and around ${esc(c.city)}.` : v > d.budget[1] ? `Prices here run above your range, so we'll look at smaller homes, condos, or nearby towns with more fit.` : `Your range fits the middle of this market, so you'll have plenty to choose from.`;
  const gs = `https://www.greatschools.org/best-schools/${slug(st)}/${slug(c.city)}/`;
  const links = [["school", "Schools on GreatSchools", gs, "Ratings and parent reviews for every school in town"], ["pin", "Find the schools for an address", "https://www.greatschools.org/school-district-boundaries-map/", "District boundary map; check each home you like"]];
  if (c.state === "OH") links.push(["link", "Ohio School Report Cards", "https://reportcard.education.ohio.gov/", "The state's own results for each district and school"]);
  return frame("Section 4 · Your city", nameOf(L), n, T, `<div style="display:flex;gap:24px;align-items:flex-end"><div style="flex:1">${h1(esc(c.city) + " at a glance", esc(a.censusName || c.city + ", " + st))}</div>${c.photo ? `<img src="${esc(c.photo)}" alt="" style="width:170px;height:120px;object-fit:cover;border-radius:12px;display:block">` : ""}</div>
<div class="grid3" style="margin-top:22px;gap:14px 18px">${stats}</div>
${v ? `<div class="sand" style="margin-top:22px;border-radius:14px;padding:18px 22px"><p style="margin:0;font-family:Archivo,sans-serif;font-weight:800;font-size:19px">Your budget here: ${verdict}</p>
<p style="margin:6px 0 14px;font-size:14px;line-height:1.5;color:#333">${explain}</p>
<div style="position:relative;height:14px;background:#E4E0DA;border-radius:999px"><div style="position:absolute;left:0;top:0;bottom:0;width:${(v / top * 100).toFixed(1)}%;background:${INK};border-radius:999px"></div>
<div style="position:absolute;left:${(d.budget[0] / top * 100).toFixed(1)}%;width:${((d.budget[1] - d.budget[0]) / top * 100).toFixed(1)}%;top:-4px;bottom:-4px;background:${RED};border-radius:4px"></div></div>
<div style="display:flex;justify-content:space-between;margin-top:8px;font-size:12px;color:${MUTED}"><span>Typical home ${k(v)}</span><span style="color:${DK};font-weight:700">Your range ${k(d.budget[0])}–${k(d.budget[1])}</span></div></div>` : ""}
<h2 class="h2" style="margin-top:24px">Schools: check by address</h2>
<div style="display:grid;grid-template-columns:repeat(${links.length},minmax(0,1fr));gap:10px">${links.map(([i, t, u, x]) => `<a href="${u}" style="display:flex;gap:12px;align-items:flex-start;text-decoration:none;color:${INK};border:1px solid #E4E0DA;border-radius:12px;padding:12px 14px">${icon(i)}<span><span style="display:block;font-weight:700;font-size:14px;color:${RED};text-decoration:underline">${t}</span><span class="small" style="display:block;margin-top:2px">${x}</span></span></a>`).join("")}</div>
<p class="small" style="margin:14px 0 0">City figures: ${esc(a.source || "U.S. Census Bureau")}. School zones can change; confirm the assigned schools for any home before you make an offer. Facts only; this guide does not describe areas by who lives there.</p>`);
}

function pTodo(L, d, c, n, T) {
  const list = (c.todo || []).slice(0, 10);
  if (!list.length) return "";
  const rows = list.map((p, i) => `<div style="display:flex;gap:14px;align-items:center;padding:11px 0;border-bottom:1px solid #E4E0DA">
<p style="margin:0;width:34px;flex:none;font-family:Archivo,sans-serif;font-weight:900;font-size:24px;line-height:1;color:${RED}">${String(i + 1).padStart(2, "0")}</p>
<div style="flex:1"><p style="margin:0;font-weight:700;font-size:15px">${esc(clean(p.name))}</p><p style="margin:2px 0 0;font-size:13px;color:#333">${esc(p.type || "")}</p></div>
<span style="flex:none;font-size:13px;white-space:nowrap"><b style="color:${RED}">★ ${p.rating}</b> · ${Number(p.reviews).toLocaleString("en-US")} reviews</span>
<a href="${esc(maps(clean(p.name) + " " + p.address))}" style="flex:none;font-size:13px;font-weight:700;display:flex;align-items:center;gap:4px">${icon("pin", RED, 16)}Map</a></div>`).join("");
  return frame("Section 5 · Life in " + esc(c.city), nameOf(L), n, T, `${h1("Top 10 things to do in " + esc(c.city), "Ranked by Google rating and number of reviews, all in or right around " + esc(c.city) + ". Tap Map to open any of them.")}
<div style="margin-top:16px">${rows}</div><p class="small" style="margin:12px 0 0">Ratings (★) and review counts from Google Maps, ${esc(d.dateLong)}.</p>`);
}

function pEat(L, d, c, n, T) {
  const r = (c.restaurants || []).slice(0, 10), rn = new Set(r.map((p) => p.name)), b = (c.bars || []).filter((p) => !rn.has(p.name)).slice(0, 10);
  if (!r.length && !b.length) return "";
  const shown = new Set((c.todo || []).slice(0, 10).map((p) => p.name));
  const parks = (c.parks || []).filter((p) => !shown.has(p.name) && !rn.has(p.name)).slice(0, 4);
  const row = (p, i) => `<li style="display:flex;gap:8px;align-items:center;padding:7px 0;border-bottom:1px solid #E4E0DA"><span style="width:22px;flex:none;font-family:Archivo,sans-serif;font-weight:900;font-size:16px;color:${RED}">${i + 1}</span>
<span style="flex:1;min-width:0"><a href="${esc(maps(clean(p.name) + " " + p.address))}" style="color:${INK};font-weight:700;font-size:14px;text-decoration:none">${esc(clean(p.name))}</a><br><span style="font-size:12px;color:${MUTED}">${esc(p.type || "")}</span></span>${stars(p.rating, p.reviews)}</li>`;
  const pk = parks.map((p) => `<a href="${esc(maps(clean(p.name) + " " + p.address))}" class="sand" style="display:flex;gap:10px;align-items:center;text-decoration:none;color:${INK};padding:9px 12px">${icon("tree", RED, 18)}<span style="flex:1;min-width:0"><span style="display:block;font-weight:700;font-size:13px">${esc(clean(p.name))}</span><span style="display:block;font-size:12px;color:${MUTED}">${esc(p.type || "Park")}</span></span>${stars(p.rating, p.reviews)}</a>`).join("");
  return frame("Section 5 · Life in " + esc(c.city), nameOf(L), n, T, `${h1("Where locals eat, drink and play", "Ranked by Google rating and number of reviews. Tap any name to open it in Google Maps.")}
<div class="grid2" style="margin-top:16px;gap:26px"><div><h2 class="h2">Top 10 restaurants</h2><ul style="list-style:none;margin:0;padding:0">${r.map(row).join("")}</ul></div>
<div><h2 class="h2">Top 10 bars and pubs</h2><ul style="list-style:none;margin:0;padding:0">${b.map(row).join("")}</ul></div></div>
${parks.length ? `<h2 class="h2" style="margin-top:20px">Parks and recreation</h2><div class="grid2" style="gap:8px 12px">${pk}</div>` : ""}
<p class="small" style="margin:12px 0 0">Ratings (★) and review counts from Google Maps, ${esc(d.dateLong)}. They change often; tap a name for today's.</p>`);
}

function pTour(L, d, n, T) {
  const items = [];
  String(L.mustHave || L.mustHaveFeatures || "").split(/,\s*/).filter(Boolean).forEach((m) => items.push(m + " (your must-have)"));
  if (wfh(L)) items.push("A room for working from home");
  items.push("Kitchen", L.bathrooms ? `Bathrooms (you want ${L.bathrooms})` : "Bathrooms", L.bedrooms ? `Bedrooms (you want ${L.bedrooms})` : "Bedrooms", "Storage and garage", "Natural light", "Street noise and traffic", "Internet providers at this address");
  if (isNewBuild(L)) items.push("New build: warranty and finish date", "HOA fees and rules");
  else items.push("Age of roof, furnace and water heater", "HOA fees, if any");
  items.push("How it feels to you");
  const list = items.slice(0, 14);
  const dots = [1, 2, 3, 4, 5].map((x) => `<span style="width:18px;height:18px;border:2px solid ${INK};border-radius:999px;display:inline-flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;color:${MUTED}">${x}</span>`).join("");
  const fld = (l, w) => `<div style="flex:${w}"><p class="small" style="margin:0;letter-spacing:.1em;text-transform:uppercase;font-weight:700">${l}</p><div style="border-bottom:2px solid ${INK};height:26px"></div></div>`;
  return frame("Section 6 · On tour", nameOf(L), n, T, `<div style="display:flex;justify-content:space-between;align-items:flex-end;gap:20px"><div>${h1("Home tour checklist")}<p style="margin:6px 0 0;font-size:15px;color:#333">Print one for each home. Rate 1 (no) to 5 (love it).</p></div>${icon("house", RED, 56, 1.6)}</div>
<div style="margin-top:16px;display:flex;gap:16px">${fld("Address", 3)}${fld("Price", 1.2)}${fld("Date", 1)}</div>
<div style="margin-top:10px">${list.map((t) => `<div style="display:grid;grid-template-columns:250px 130px 1fr;gap:12px;align-items:center;padding:9px 0;border-bottom:1px solid #E4E0DA"><span style="font-size:14px;font-weight:600">${esc(t)}</span><span style="display:flex;gap:6px">${dots}</span><span style="border-bottom:1px solid #B9B3AB;height:18px"></span></div>`).join("")}</div>
<div style="margin-top:14px;display:flex;gap:20px;align-items:center"><div style="background:${INK};color:#fff;border-radius:12px;padding:10px 16px;font-weight:800;font-size:14px">Overall score: ______ / ${list.length * 5}</div>
<div style="font-size:14px;font-weight:700">See it again? <span style="display:inline-block;width:16px;height:16px;border:2px solid ${INK};border-radius:3px;vertical-align:-3px;margin:0 4px 0 10px"></span>Yes <span style="display:inline-block;width:16px;height:16px;border:2px solid ${INK};border-radius:3px;vertical-align:-3px;margin:0 4px 0 14px"></span>No</div></div>
<p class="small" style="margin:14px 0 6px;letter-spacing:.1em;text-transform:uppercase;font-weight:700">Notes</p><div style="border-bottom:1px solid #B9B3AB;height:26px"></div>`);
}

function pNext(L, d, n, T) {
  const steps = [["This week", "Pull your free credit reports and look for errors."], ["This month", "Set up an automatic savings transfer toward your down payment."],
    ["Next", d.state === "OH" ? "Check OHFA eligibility and pick 2 or 3 lenders to call." : "Ask about down payment help and pick 2 or 3 lenders to call."],
    ["Then", isNewBuild(L) ? "Get pre-approved, then we book your first builder tours together." : "Get pre-approved, then we start touring together."],
    ["Anytime", "Text me homes or communities you like. I will pull the details."]];
  if (/pre-approved/i.test(L.preApproval || "")) steps[2] = ["Next", "Send me your pre-approval letter so we can start touring."];
  return frame("Section 7 · Next steps", nameOf(L), n, T, `${h1("Your next steps")}
<div style="margin-top:10px">${steps.map(([a, b]) => `<div style="display:flex;gap:16px;align-items:flex-start;padding:12px 0;border-bottom:1px solid #E4E0DA"><span style="width:22px;height:22px;border:2.5px solid ${INK};border-radius:4px;flex:none;margin-top:2px"></span><div><p class="kick" style="letter-spacing:.1em">${a}</p><p style="margin:3px 0 0;font-size:16px;line-height:1.4">${b}</p></div></div>`).join("")}</div>
<div style="margin-top:auto;margin-bottom:22px;background:${INK};color:#fff;border-radius:16px;padding:24px 26px;display:flex;gap:22px;align-items:center"><div style="flex:1">
<p class="kick" style="color:#FF8A8A;letter-spacing:.16em">Your agent</p><p style="margin:8px 0 0;font-family:Archivo,sans-serif;font-weight:900;font-size:32px;line-height:1">Will Gagnon</p>
<p style="margin:6px 0 0;font-size:14px;color:#E5E1DB">REALTOR® · Red 1 Realty · Working Smarter For You</p>
<p style="margin:12px 0 0;font-size:15px;line-height:1.7"><a href="tel:6145714697" style="color:#fff;font-weight:700">Call or text ${PHONE}</a><br><a href="mailto:${EMAIL}" style="color:#fff">${EMAIL}</a></p></div>
<a href="${SIGNUP}" style="flex:none;background:#fff;border-radius:12px;padding:12px;display:flex;flex-direction:column;align-items:center;gap:6px;text-decoration:none;width:150px">
<img src="{{QR}}" alt="QR code to sign up for listing alerts" style="width:126px;height:126px;image-rendering:pixelated;display:block"><span style="font-size:12px;font-weight:800;color:${INK};text-align:center;line-height:1.3">Scan to sign up for new listing alerts</span></a></div>
<p class="small" style="margin:0 0 4px">This guide is for planning only and is not a loan approval or financial advice. Loan programs, rates and limits change; your lender confirms what you qualify for. Equal Housing Opportunity.</p>`);
}

/* ---------------- data + assembly ---------------- */
async function json(handler, url, env, ctx) {
  try { const r = await handler(new Request(url), env, ctx); return await r.json(); } catch (e) { return { ok: false, error: String(e) }; }
}
async function coverPhoto(env, places) {
  for (const p of places || []) {
    if (!p.photo || !p.photo.name || !env.GOOGLE_PLACES_API_KEY) continue;
    try {
      const r = await fetch(`https://places.googleapis.com/v1/${p.photo.name}/media?maxWidthPx=1400&skipHttpRedirect=true&key=${env.GOOGLE_PLACES_API_KEY}`);
      const j = await r.json();
      if (j.photoUri) return { url: j.photoUri, author: p.photo.author, place: clean(p.name) };
    } catch (e) { /* try the next place */ }
  }
  return null;
}
async function asset(env, origin, path, type) {
  const r = await env.ASSETS.fetch(new Request(origin + path));
  const b = new Uint8Array(await r.arrayBuffer());
  let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(s)}`;
}

export async function buildGuideHtml(lead, env, ctx, origin) {
  const cities = citiesFor(lead);
  const base = origin || SITE;
  const rate = await json(handleRates, base + "/api/rates", env, ctx);
  const data = { cities, budget: budgetRange(lead), state: (cities[0] && cities[0].state) || "OH",
    rate: rate.ok ? rate : { rate30: 7.0, asOf: "recent weeks (live rate unavailable)" } };
  const tz = { timeZone: "America/New_York" };
  data.dateLong = new Date().toLocaleDateString("en-US", { ...tz, month: "long", day: "numeric", year: "numeric" });
  await Promise.all(cities.map(async (c, i) => {
    const q = `city=${encodeURIComponent(c.city)}&state=${encodeURIComponent(c.state)}`;
    c.area = await json(handleArea, `${base}/api/area?${q}`, env, ctx);
    if (i === 0) {
      const [todo, rest, bars, parks] = await Promise.all(["todo", "restaurants", "bars", "parks"].map((kd) => json(handlePlaces, `${base}/api/places?${q}&kind=${kd}`, env, ctx)));
      c.todo = todo.places || []; c.restaurants = rest.places || []; c.bars = bars.places || []; c.parks = parks.places || [];
    }
  }));
  const first = cities[0];
  const tax = first && first.area && first.area.stats && first.area.stats.taxRatePct;
  const stTax = first && first.area && first.area.stateStats && first.area.stateStats.taxRatePct;
  data.taxPct = tax || stTax || 1.4;
  data.taxSource = tax ? `${first.city}'s typical tax bill ÷ typical home value` : stTax ? "the state's typical tax bill ÷ typical home value" : "a typical rate";
  data.cover = first ? await coverPhoto(env, [...(first.parks || []).slice(0, 3), ...(first.todo || [])]) : null;
  if (first && data.cover) first.photo = data.cover.url;

  const pages = [];
  const add = (fn) => pages.push(fn);
  add((n, T) => pCover(lead, data));
  add((n, T) => pGoals(lead, data, n, T));
  add((n, T) => pMoney(lead, data, n, T));
  add((n, T) => pPayment(lead, data, n, T));
  add((n, T) => pCash(lead, data, n, T));
  add((n, T) => pRoad(lead, data, n, T));
  add((n, T) => pTimeline(lead, data, n, T));
  add((n, T) => pMistakes(lead, data, n, T));
  cities.forEach((c, i) => {
    add((n, T) => pCity(lead, data, c, n, T));
    if (i === 0 && c.todo && c.todo.length) add((n, T) => pTodo(lead, data, c, n, T));
    if (i === 0 && ((c.restaurants && c.restaurants.length) || (c.bars && c.bars.length))) add((n, T) => pEat(lead, data, c, n, T));
  });
  add((n, T) => pTour(lead, data, n, T));
  add((n, T) => pNext(lead, data, n, T));
  const T = pages.length;
  const body = pages.map((fn, i) => fn(i + 1, T)).join("\n");
  const [logo, qr] = await Promise.all([asset(env, base, "/img/red1-logo.png", "image/png"), asset(env, base, "/img/qr-signup.png", "image/png")]);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home Buyer Guide · ${esc(nameOf(lead))}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Archivo:wght@700;800;900&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>${CSS}.logo{background:url(${logo}) left center/contain no-repeat;flex:none}</style></head><body>${body.replaceAll("{{QR}}", qr)}</body></html>`;
}

async function toPdf(env, html) {
  const browser = await puppeteer.launch(env.BROWSER);
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 816, height: 1056 });
    await page.setContent(html, { waitUntil: "networkidle0", timeout: 45000 });
    await page.evaluateHandle("document.fonts.ready");
    return await page.pdf({ preferCSSPageSize: true, printBackground: true, width: "8.5in", height: "11in", margin: { top: 0, right: 0, bottom: 0, left: 0 } });
  } finally {
    await browser.close();
  }
}

export async function handleGuide(req, env, ctx) {
  const url = new URL(req.url);
  const origin = url.origin;
  if (url.pathname === "/api/guide/sample") {
    const html = await buildGuideHtml(SAMPLE_LEAD, env, ctx, origin);
    if (url.searchParams.get("format") === "html") return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    const cacheKey = new Request(origin + "/cache/guide-sample-v2");
    const hit = await caches.default.match(cacheKey);
    if (hit) return hit;
    if (!env.BROWSER) return Response.json({ ok: false, error: "browser_binding_missing" }, { status: 503 });
    const pdf = await toPdf(env, html);
    const res = new Response(pdf, { headers: { "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="Sample-Home Buyer Guide.pdf"', "Cache-Control": "public, max-age=86400" } });
    ctx.waitUntil(caches.default.put(cacheKey, res.clone()));
    return res;
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!env.GUIDE_SECRET) return Response.json({ ok: false, error: "setup_needed", detail: "Add GUIDE_SECRET in Cloudflare." }, { status: 503 });
  if (req.headers.get("X-Guide-Key") !== env.GUIDE_SECRET) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  let lead;
  try { lead = await req.json(); } catch (e) { return Response.json({ ok: false, error: "bad_json" }, { status: 400 }); }
  const html = await buildGuideHtml(lead || {}, env, ctx, origin);
  if (url.searchParams.get("format") === "html") return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  if (!env.BROWSER) return Response.json({ ok: false, error: "browser_binding_missing" }, { status: 503 });
  const pdf = await toPdf(env, html);
  const first = citiesFor(lead || {})[0];
  return new Response(pdf, { headers: { "Content-Type": "application/pdf", "X-Last-Name": encodeURIComponent(lastNameOf(lead || {})),
    "X-City": encodeURIComponent(first ? first.city : ""), "X-State": first ? first.state : "" } });
}
