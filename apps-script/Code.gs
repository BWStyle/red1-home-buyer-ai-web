// Home Buyer AI Leads - Google Apps Script for the "Home Buyer AI Leads" Sheet (Extensions > Apps Script).
// Red 1 Realty, Will Gagnon.
//
// 1. Saves every lead from the Home Buyer AI apps as a row (same as before).
// 2. Emails Will a new-lead alert with a preview of the buyer's report.
// 3. The alert's "Review and send" button opens a page where Will can add a note and send the report
//    to the buyer with one click. Nothing goes to a buyer until Will presses Send.
//
// Setup: paste this over the old code, save, then Deploy > Manage deployments > edit (pencil) >
// Version: New version > Deploy. Keep the SAME deployment so the web app URL doesn't change.
// Then run testAlertForLastRow once from the editor to approve email permission.

var ALERT_TO = 'willgagnonrealtor@gmail.com';     // where new-lead alerts go
var REPLY_TO = 'willgagnonrealtor@gmail.com';     // buyers' replies go here
var FROM_NAME = 'Will Gagnon, Red 1 Realty';
var WEB_APP_URL = 'https://script.google.com/macros/s/AKfycbxqxJA0LhKnE9PRRTyGi8HhXDqkGAxXRH3gkipIqLOBMLiVGjXgueyNlCVhtVA25us/exec';
var SITE = 'https://homebuyer.willgagnon.com';
var PHONE = '614-571-4697';
var EXTRA = ['reviewToken', 'alertSentAt', 'reportSentAt'];

/* ---------------- Web app ---------------- */

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === 'review') return reviewPage_(p.row, p.t);
  return save_(e);
}
function doPost(e) { return save_(e); }

function save_(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var row, headers, lead = {};
  try {
    var sh = sheet_();
    var p = (e && e.parameter) || {};
    for (var k in p) lead[k] = p[k];
    var first = ['timestamp','leadTemperature','readinessScore','readinessTier','fullName',
      'email','phone','preferredContact','consent','timeline','budget','preApproval',
      'credit','downPayment','income','debts','assistance','firstTime','primaryReason',
      'homeType','bedrooms','bathrooms','mustHave','workFromHome','areas',
      'communityType','notes','source'];
    headers = sh.getLastRow() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0] : [];
    if (!headers.length) headers = first.slice();
    Object.keys(lead).concat(EXTRA).forEach(function (h) { if (headers.indexOf(h) < 0) headers.push(h); });
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    lead.reviewToken = Utilities.getUuid();
    sh.appendRow(headers.map(function (h) { return lead[h] || ''; }));
    row = sh.getLastRow();
  } finally {
    lock.releaseLock();
  }
  // The lead is saved. A problem with the alert email never loses it.
  try { alertWill_(row); } catch (err) { console.error('alert failed for row ' + row + ': ' + err); }
  return ContentService.createTextOutput('{"ok":true}').setMimeType(ContentService.MimeType.JSON);
}

/* ---------------- New-lead alert to Will ---------------- */

function alertWill_(row) {
  var lead = readRow_(row);
  if (!lead || !lead.email) return;
  if (!lead.reviewToken) {                       // rows saved before this script have no token yet
    lead.reviewToken = Utilities.getUuid();
    setCell_(row, 'reviewToken', lead.reviewToken);
  }
  var name = lead.fullName || ((lead.firstName || '') + ' ' + (lead.lastName || '')).trim() || 'New lead';
  var hot = lead.leadTemperature === 'HOT';
  var score = lead.readinessScore ? ' · ' + lead.readinessScore + '/100 ' + (lead.readinessTier || '') : '';
  var reviewUrl = WEB_APP_URL + '?action=review&row=' + row + '&t=' + encodeURIComponent(lead.reviewToken);
  var sheetUrl = SpreadsheetApp.getActiveSpreadsheet().getUrl() + '#gid=' + sheet_().getSheetId() + '&range=A' + row;

  var facts = [
    ['Name', name], ['Email', lead.email], ['Phone', lead.phone || lead.mobile],
    ['Best way to reach', lead.preferredContact], ['Timeline', lead.timeline],
    ['Budget', budgetText_(lead)], ['Pre-approval', lead.preApproval],
    ['Home type', lead.homeType], ['Areas', lead.areas || lead.preferredAreas],
    ['Notes', lead.notes || lead.additionalInfo], ['Came from', lead.source],
  ];
  var html =
    '<div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;color:#111">' +
    '<div style="background:#000;color:#fff;padding:14px 18px;border-radius:10px 10px 0 0">' +
    '<b style="font-size:17px">New Home Buyer AI lead</b>' + (hot ? ' <span style="background:#BB0000;padding:2px 8px;border-radius:99px;font-size:12px">HOT</span>' : '') +
    '<div style="font-size:13px;color:#ccc">' + esc_(name + score) + '</div></div>' +
    '<div style="border:1px solid #e4e4e4;border-top:0;padding:18px;border-radius:0 0 10px 10px">' +
    '<table style="border-collapse:collapse;width:100%;font-size:14px">' +
    facts.filter(function (f) { return f[1]; }).map(function (f) {
      return '<tr><td style="padding:5px 10px 5px 0;color:#5d5d5d;white-space:nowrap;vertical-align:top">' + esc_(f[0]) +
        '</td><td style="padding:5px 0">' + esc_(f[1]) + '</td></tr>';
    }).join('') + '</table>' +
    '<p style="margin:18px 0 6px"><a href="' + reviewUrl + '" style="display:inline-block;background:#BB0000;color:#fff;text-decoration:none;font-weight:bold;padding:12px 18px;border-radius:8px">Review and send report to ' + esc_(lead.email) + '</a></p>' +
    '<p style="font-size:12.5px;color:#5d5d5d;margin:6px 0 0">Nothing goes to the buyer until you press Send on that page. ' +
    '<a href="' + sheetUrl + '" style="color:#BB0000">Open this lead in the Sheet</a></p>' +
    '<hr style="border:0;border-top:1px solid #e4e4e4;margin:20px 0">' +
    '<p style="font-size:13px;color:#5d5d5d;margin:0 0 10px">Preview of the report the buyer will get:</p>' +
    reportHtml_(lead) + '</div></div>';

  MailApp.sendEmail({
    to: ALERT_TO,
    subject: (hot ? 'HOT lead: ' : 'New lead: ') + name + score,
    htmlBody: html,
    name: 'Home Buyer AI',
  });
  setCell_(row, 'alertSentAt', new Date());
}

/* ---------------- Review page and send ---------------- */

function reviewPage_(row, token) {
  var lead = checkToken_(row, token);
  var body;
  if (!lead) {
    body = '<h2>This link isn\'t valid anymore.</h2><p>Open the lead in the Sheet instead.</p>';
  } else if (lead.reportSentAt) {
    body = '<h2>Already sent</h2><p>The report went to ' + esc_(lead.email) + ' on ' + esc_(String(lead.reportSentAt)) + '.</p>' + reportHtml_(lead);
  } else {
    body =
      '<h2 style="margin:0 0 6px">Send the report to ' + esc_(lead.email) + '?</h2>' +
      '<p style="color:#5d5d5d;margin:0 0 14px">It goes from your Gmail, and replies come to ' + esc_(REPLY_TO) + '.</p>' +
      '<label for="note" style="font-weight:bold;font-size:14px">Add a personal note (optional)</label>' +
      '<textarea id="note" rows="4" style="width:100%;box-sizing:border-box;font:inherit;padding:10px;border:1.5px solid #e4e4e4;border-radius:10px;margin:6px 0 12px" placeholder="Great talking with you..."></textarea>' +
      '<button id="send" style="background:#BB0000;color:#fff;border:0;border-radius:10px;padding:14px 18px;font-weight:bold;font-size:16px;width:100%;cursor:pointer">Send report to ' + esc_(lead.email) + '</button>' +
      '<p id="msg" style="font-weight:bold;margin:12px 0"></p>' +
      '<p style="color:#5d5d5d;font-size:13px;margin:18px 0 8px">Preview:</p>' + reportHtml_(lead) +
      '<script>document.getElementById("send").onclick=function(){var b=this;b.disabled=true;b.textContent="Sending...";' +
      'google.script.run.withSuccessHandler(function(m){document.getElementById("msg").textContent=m;b.textContent="Sent";})' +
      '.withFailureHandler(function(err){document.getElementById("msg").textContent="Not sent: "+err.message;b.disabled=false;b.textContent="Try again";})' +
      '.sendReport(' + Number(row) + ',' + JSON.stringify(String(token)) + ',document.getElementById("note").value);};</script>';
  }
  return HtmlService.createHtmlOutput(
    '<div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;padding:16px;color:#111">' + body + '</div>')
    .setTitle('Home Buyer AI report review')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// Called from the review page. Sends the buyer's report once, after Will presses Send.
function sendReport(row, token, note) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var lead = checkToken_(row, token);
    if (!lead) throw new Error('this link is no longer valid');
    if (lead.reportSentAt) return 'Already sent on ' + lead.reportSentAt + '.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email || '')) throw new Error('the lead has no valid email');
    var first = firstName_(lead);
    var noteHtml = String(note || '').trim()
      ? '<p style="font-size:15px;line-height:1.5;white-space:pre-wrap">' + esc_(String(note).trim()) + '</p>' : '';
    MailApp.sendEmail({
      to: lead.email,
      replyTo: REPLY_TO,
      name: FROM_NAME,
      subject: (first ? first + ', your' : 'Your') + ' home buying plan from Will Gagnon',
      htmlBody: '<div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;color:#111">' + noteHtml + reportHtml_(lead) + '</div>',
    });
    setCell_(Number(row), 'reportSentAt', new Date());
    return 'Sent to ' + lead.email + '.';
  } finally {
    lock.releaseLock();
  }
}

/* ---------------- The buyer's report ---------------- */

var TIER_TEXT = {
  'Ready to shop': "You're in great shape. The next move is lining up showings and getting your offer strategy ready.",
  'Almost there': "You're close. A couple of moves now will put you in a strong spot to write an offer.",
  'Getting ready': 'You have a solid start. A 3–6 month game plan can get you to the closing table.',
  'Building the foundation': 'Everyone starts somewhere. With a clear plan, homeownership may be closer than you think.',
};

function stepsFor_(a) {
  var s = [];
  if (a.preApproval === 'Not yet' || a.preApproval === "I'm pre-qualified (quick estimate)" || a.preApproval === 'No')
    s.push('<b>Get a full pre-approval.</b> It tells you exactly what you can spend, and sellers take your offer seriously. Will can connect you with trusted local lenders.');
  if (a.credit === "I don't know") s.push('<b>Check your credit for free.</b> Pull your reports at AnnualCreditReport.com so there are no surprises when a lender looks.');
  else if (a.credit === 'Below 580' || a.credit === '580 – 619') s.push('<b>Boost your credit score.</b> Pay every bill on time and get card balances under 30% of their limits. Even 20–40 points can lower your rate and open more loan options.');
  if (a.downPayment === 'Nothing saved yet' || a.downPayment === 'Under $5,000' || a.assistance === 'Yes, tell me what I may qualify for')
    s.push('<b>Look into down payment assistance.</b> The Ohio Housing Finance Agency and some local programs help first-time buyers with down payment and closing costs. Will can walk you through what may fit.');
  if (a.income === 'Self-employed / 1099') s.push('<b>Gather 2 years of tax returns.</b> Lenders usually average self-employed income over two years, so have your returns and a year-to-date profit and loss ready.');
  if (a.income === 'W-2 job, less than 2 years' || a.income === 'Between jobs') s.push("<b>Keep your job steady.</b> Lenders like to see stable income. Avoid switching jobs while you're getting ready to buy if you can.");
  if (a.debts === 'Over $1,200' || a.debts === '$700 – $1,200') s.push('<b>Pay down a monthly payment.</b> Lowering your monthly debts raises how much home you qualify for. Hold off on any new car loans or credit cards.');
  s.push('<b>Know your true monthly cost.</b> Budget for taxes, insurance and any HOA fee, not just the loan payment, so your new home feels comfortable.');
  if (/0–3 months|3–6 months|3-6 months|0-3 months/.test(a.timeline || ''))
    s.push('<b>Set up a custom home search.</b> Will can send new listings that match what you told us the moment they hit the market.');
  else s.push("<b>Book a free planning call.</b> Will can map out a month-by-month plan so you're ready when the right home comes along.");
  return s.slice(0, 5);
}

function areaLink_(a) {
  if (a.areaReportUrl && a.areaReportUrl.indexOf(SITE) === 0) return a.areaReportUrl;
  var txt = String(a.areas || a.preferredAreas || '')
    .replace(/Other:\s*/g, '').replace(/Not sure yet,?\s*/g, '')
    .replace(/\s*\/\s*/g, ', ').replace(/Columbus city/g, 'Columbus OH').trim();
  return txt ? SITE + '/areas?a=' + encodeURIComponent(txt) : '';
}

function reportHtml_(a) {
  var first = firstName_(a);
  var score = Number(a.readinessScore) || 0;
  var tier = a.readinessTier || '';
  var color = score >= 80 ? '#1d7a3a' : score >= 60 ? '#3c7a1d' : score >= 40 ? '#b26a00' : '#BB0000';
  var told = [
    ['When', a.timeline], ['Price range', budgetText_(a)], ['Home type', a.homeType],
    ['Bedrooms / baths', [a.bedrooms, a.bathrooms].filter(String).join(' / ')],
    ['Must-haves', a.mustHave || a.mustHaveFeatures], ['Areas', String(a.areas || a.preferredAreas || '').replace(/Other:\s*/g, '')],
  ].filter(function (r) { return r[1]; });
  var link = areaLink_(a);
  return '' +
    '<div style="border:1px solid #e4e4e4;border-radius:12px;overflow:hidden">' +
    '<div style="background:#000;color:#fff;padding:14px 18px"><b>Home Buyer AI</b> <span style="color:#ccc;font-size:13px">· Will Gagnon, Red 1 Realty</span></div>' +
    '<div style="padding:18px">' +
    '<h2 style="margin:0 0 10px;font-size:21px">' + (first ? esc_(first) + ', here\'s' : "Here's") + ' your home buying plan</h2>' +
    (score ? '<p style="margin:0 0 6px;font-size:15px">Readiness score: <b style="font-size:26px;color:' + color + '">' + score + '</b> / 100 · <b style="color:' + color + '">' + esc_(tier) + '</b></p>' +
      '<p style="margin:0 0 14px;color:#444;line-height:1.5">' + esc_(TIER_TEXT[tier] || '') + '</p>' : '') +
    '<h3 style="margin:16px 0 8px;font-size:17px">Your next steps</h3><ol style="padding-left:20px;margin:0;line-height:1.5">' +
    stepsFor_(a).map(function (x) { return '<li style="margin-bottom:8px">' + x + '</li>'; }).join('') + '</ol>' +
    (told.length ? '<h3 style="margin:16px 0 8px;font-size:17px">What you told us</h3><table style="border-collapse:collapse;font-size:14px">' +
      told.map(function (r) { return '<tr><td style="padding:4px 12px 4px 0;color:#5d5d5d;vertical-align:top">' + esc_(r[0]) + '</td><td style="padding:4px 0">' + esc_(r[1]) + '</td></tr>'; }).join('') + '</table>' : '') +
    (link ? '<p style="margin:16px 0 0"><a href="' + link + '" style="display:inline-block;background:#BB0000;color:#fff;text-decoration:none;font-weight:bold;padding:11px 16px;border-radius:8px">See your neighborhood reports</a></p>' +
      '<p style="font-size:12.5px;color:#5d5d5d;margin:6px 0 0">Home values, rent, commute times and more for each area you picked.</p>' : '') +
    '<div style="background:#000;color:#fff;border-radius:10px;padding:14px;margin-top:18px">' +
    '<b>Will Gagnon, REALTOR®</b><br><span style="color:#ccc;font-size:13px">Red 1 Realty · Working Smarter For You</span><br>' +
    '<a href="tel:+16145714697" style="color:#fff">' + PHONE + '</a> · <a href="mailto:' + REPLY_TO + '" style="color:#fff">' + REPLY_TO + '</a></div>' +
    '<p style="font-size:11.5px;color:#5d5d5d;margin:12px 0 0">Your score is an educational estimate, not a loan approval. A lender makes the final call on what you qualify for. Equal Housing Opportunity.</p>' +
    '</div></div>';
}

/* ---------------- Helpers ---------------- */

function sheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName('Leads') || ss.insertSheet('Leads');
}
function headers_() {
  var sh = sheet_();
  return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
}
function readRow_(row) {
  row = Number(row);
  var sh = sheet_();
  if (!row || row < 2 || row > sh.getLastRow()) return null;
  var h = headers_(), v = sh.getRange(row, 1, 1, h.length).getValues()[0], o = {};
  h.forEach(function (k, i) { o[k] = v[i] instanceof Date ? v[i].toLocaleString() : String(v[i] == null ? '' : v[i]); });
  return o;
}
function setCell_(row, name, value) {
  var sh = sheet_(), h = headers_(), col = h.indexOf(name) + 1;
  if (!col) { col = h.length + 1; sh.getRange(1, col).setValue(name).setFontWeight('bold'); }
  sh.getRange(row, col).setValue(value);
}
function checkToken_(row, token) {
  var lead = readRow_(row);
  return lead && token && lead.reviewToken && lead.reviewToken === String(token) ? lead : null;
}
function firstName_(a) {
  return String(a.firstName || String(a.fullName || '').split(' ')[0] || '').trim();
}
function budgetText_(a) {
  if (a.budget) return a.budget;
  if (a.budgetMin || a.budgetMax) return [a.budgetMin, a.budgetMax].filter(String).map(function (n) {
    return /^\d+$/.test(n) ? '$' + Number(n).toLocaleString('en-US') : n; }).join(' – ');
  return '';
}
function esc_(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
}

/* ---------------- Run these from the editor ---------------- */

// Sends the new-lead alert for the newest row, so you can see it work and approve email permission.
function testAlertForLastRow() {
  alertWill_(sheet_().getLastRow());
}
