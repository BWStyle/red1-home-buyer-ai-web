// Home Buyer AI - Cloudflare Worker for Red 1 Realty.
// Serves the web app from ./public and handles POST /api/lead, which forwards each submission to:
//   1. the "Home Buyer AI Leads" Google Sheet (Apps Script web app)
//   2. GoHighLevel, when the GHL_WEBHOOK_URL secret is set (npx wrangler secret put GHL_WEBHOOK_URL)
// Either destination can fail without losing the other.
// It also answers GET /api/area (neighborhood report facts from the U.S. Census; see area.js).

import { handleArea } from "./area.js";
import { handlePlaces } from "./places.js";
import { handleRates } from "./rates.js";
import { handleGuide } from "./guide.js";

const DEFAULT_SHEETS_URL =
  "https://script.google.com/macros/s/AKfycbxqxJA0LhKnE9PRRTyGi8HhXDqkGAxXRH3gkipIqLOBMLiVGjXgueyNlCVhtVA25us/exec";

const FIELDS = [
  "firstName", "lastName", "email", "phone", "preferredContact", "readinessScore", "readinessTier",
  "firstTime", "timeline", "primaryReason", "budget", "preApproval", "credit", "downPayment", "income",
  "debts", "assistance", "homeType", "bedrooms", "bathrooms", "mustHave", "workFromHome", "areas",
  "communityType", "notes", "submittedAt", "page", "otherAreas", "areaReportUrl",
];

const clean = (v, max = 1500) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

async function withTimeout(url, init, ms = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, redirect: "follow" });
  } finally {
    clearTimeout(t);
  }
}

async function handleLead(req, env) {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "bad_json" }, { status: 400 });
  }

  // Honeypot: bots fill the hidden "company" field. Pretend success, send nothing.
  if (clean(body.company)) return Response.json({ ok: true });

  const lead = {};
  for (const f of FIELDS) lead[f] = clean(body[f]);
  lead.consent = body.consent === true ? "Yes" : "No";

  if (!lead.firstName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email) || lead.phone.replace(/\D/g, "").length < 10) {
    return Response.json({ ok: false, error: "missing_contact" }, { status: 422 });
  }

  const score = Number(lead.readinessScore) || 0;
  const hot = score >= 70 && /0–3 months|3–6 months/.test(lead.timeline);
  const fullName = `${lead.firstName} ${lead.lastName}`.trim();

  const sheetsUrl = env.SHEETS_URL || DEFAULT_SHEETS_URL;
  const sheetParams = new URLSearchParams({
    ...lead,
    timestamp: new Date().toLocaleString("en-US", { timeZone: "America/New_York" }),
    fullName,
    mobile: lead.phone,
    mustHaveFeatures: lead.mustHave,
    preferredAreas: lead.areas,
    budgetRange: lead.budget,
    preApprovalStatus: lead.preApproval,
    timelineToPurchase: lead.timeline,
    leadTemperature: hot ? "HOT" : "nurture",
    source: "Home Buyer AI App",
  });
  const sheetJob = withTimeout(`${sheetsUrl}?${sheetParams.toString()}`, { method: "GET" });

  const ghlJob = env.GHL_WEBHOOK_URL
    ? withTimeout(env.GHL_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: lead.firstName,
          last_name: lead.lastName,
          full_name: fullName,
          email: lead.email,
          phone: lead.phone,
          source: "Home Buyer AI App",
          tags: ["home-buyer-ai", "first-time-buyer", hot ? "hot-lead" : "nurture"],
          sms_email_consent: lead.consent,
          lead_temperature: hot ? "HOT" : "nurture",
          ...lead,
        }),
      })
    : Promise.resolve(null);

  const [sheet, ghl] = await Promise.allSettled([sheetJob, ghlJob]);
  const sheetOk = sheet.status === "fulfilled" && !!sheet.value && sheet.value.ok;
  const ghlOk = ghl.status === "fulfilled" ? (ghl.value === null ? null : ghl.value.ok) : false;
  const sheetStatus = sheet.status === "fulfilled" && sheet.value ? sheet.value.status : String(sheet.reason);
  console.log(JSON.stringify({ lead: lead.email, score, hot, sheetOk, sheetStatus, ghlOk }));

  if (!sheetOk && ghlOk !== true) {
    return Response.json({ ok: false, error: "delivery_failed", sheetStatus }, { status: 502 });
  }
  return Response.json({ ok: true, sheet: sheetOk, ghl: ghlOk });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === "/api/lead") return handleLead(req, env);
    if (url.pathname === "/api/area") return handleArea(req, env, ctx);
    if (url.pathname === "/api/places") return handlePlaces(req, env, ctx);
    if (url.pathname === "/api/rates") return handleRates(req, env, ctx);
    if (url.pathname === "/api/guide" || url.pathname === "/api/guide/sample") return handleGuide(req, env, ctx);
    return env.ASSETS.fetch(req);
  },
};
