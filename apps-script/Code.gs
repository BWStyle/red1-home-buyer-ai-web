// Home Buyer AI Leads - Google Apps Script for the "Home Buyer AI Leads" Sheet (Extensions > Apps Script).
// Red 1 Realty, Will Gagnon.
//
// 1. Saves every lead from the Home Buyer AI apps as a row.
// 2. About a minute later, builds the buyer's own Red 1 Home Buyer Guide (PDF) on homebuyer.willgagnon.com
//    and saves it to Google Drive, folder "Home Buyer AI Guides", named "Lastname-Home Buyer Guide-MM-DD-YYYY".
// 3. Emails Will a new-lead alert with buttons to open the guide in Drive and to review the buyer email.
// 4. The review page has the email to the buyer, ready to edit, with the guide attached.
//    Nothing goes to a buyer until Will presses Send on that page.
//
// Setup (once):
//   a. Paste this over the old code and save.
//   b. Run setup from the toolbar and approve the permissions (Drive, email, triggers, outside requests).
//      It makes the Drive folder and a private key, and the log shows the key.
//   c. In Cloudflare, add that key to the red1-home-buyer-ai-web worker as a Secret named GUIDE_SECRET.
//   d. Deploy > Manage deployments > edit (pencil) > Version: New version > Deploy. Same deployment, same URL.
//   e. Run testGuideForRow to build a guide for the test lead in row 6 and get the alert.

var ALERT_TO = 'willgagnonrealtor@gmail.com';     // where new-lead alerts go
var REPLY_TO = 'willgagnonrealtor@gmail.com';     // buyers' replies go here
var FROM_NAME = 'Will Gagnon, Red 1 Realty';
var WEB_APP_URL = 'https://script.google.com/macros/s/AKfycbxqxJA0LhKnE9PRRTyGi8HhXDqkGAxXRH3gkipIqLOBMLiVGjXgueyNlCVhtVA25us/exec';
var SITE = 'https://homebuyer.willgagnon.com';
var PHONE = '614-571-4697';
var FOLDER_NAME = 'Home Buyer AI Guides';
var TZ = 'America/New_York';
var TEST_ROW = 6;                                  // the "Test Will" lead (Elyria, OH)
var EXTRA = ['reviewToken', 'alertSentAt', 'guideUrl', 'guideFileId', 'guideCity', 'guideState', 'guideMadeAt', 'guideError', 'guideSentAt'];
// Only these answers go to the guide builder. Never email or phone.
var GUIDE_FIELDS = ['fullName', 'firstName', 'lastName', 'readinessScore', 'readinessTier', 'timeline', 'timelineToPurchase',
  'budget', 'budgetRange', 'budgetMin', 'budgetMax', 'preApproval', 'preApprovalStatus', 'credit', 'downPayment', 'income',
  'debts', 'assistance', 'firstTime', 'primaryReason', 'homeType', 'propertyType', 'bedrooms', 'bathrooms', 'mustHave',
  'mustHaveFeatures', 'workFromHome', 'areas', 'preferredAreas', 'otherAreas', 'communityType'];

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
  var row, lead = {};
  try {
    var sh = sheet_();
    var p = (e && e.parameter) || {};
    for (var k in p) lead[k] = p[k];
    var first = ['timestamp','leadTemperature','readinessScore','readinessTier','fullName',
      'email','phone','preferredContact','consent','timeline','budget','preApproval',
      'credit','downPayment','income','debts','assistance','firstTime','primaryReason',
      'homeType','bedrooms','bathrooms','mustHave','workFromHome','areas',
      'communityType','notes','source'];
    var headers = sh.getLastRow() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0] : [];
    if (!headers.length) headers = first.slice();
    Object.keys(lead).concat(EXTRA).forEach(function (h) { if (headers.indexOf(h) < 0) headers.push(h); });
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    lead.reviewToken = Utilities.getUuid();
    sh.appendRow(headers.map(function (h) { return lead[h] || ''; }));
    row = sh.getLastRow();
    queueGuide_(row);
  } finally {
    lock.releaseLock();
  }
  // The lead is saved. The guide is built about a minute from now, then Will gets the alert.
  // If that can't be scheduled, he gets the alert now, without the guide.
  try { scheduleGuides_(); } catch (err) {
    console.error('could not schedule the guide for row ' + row + ': ' + err);
    try { setCell_(row, 'guideError', 'Not scheduled: ' + err); alertWill_(row); } catch (err2) { console.error(err2); }
  }
  return ContentService.createTextOutput('{"ok":true}').setMimeType(ContentService.MimeType.JSON);
}

/* ---------------- Guide queue (runs on a timer) ---------------- */

function queueGuide_(row) {
  var props = PropertiesService.getScriptProperties();
  var q = JSON.parse(props.getProperty('guideQueue') || '[]');
  if (q.indexOf(row) < 0) q.push(row);
  props.setProperty('guideQueue', JSON.stringify(q));
}

function scheduleGuides_() {
  var on = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'processGuideQueue'; });
  if (!on) ScriptApp.newTrigger('processGuideQueue').timeBased().after(30 * 1000).create();
}

// Builds the guide for each new lead, saves it to Drive, then sends Will the alert.
function processGuideQueue() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'processGuideQueue') ScriptApp.deleteTrigger(t);
  });
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var props = PropertiesService.getScriptProperties(), batch;
  try {
    var q = JSON.parse(props.getProperty('guideQueue') || '[]');
    batch = q.slice(0, 5);
    props.setProperty('guideQueue', JSON.stringify(q.slice(5)));
  } finally {
    lock.releaseLock();
  }
  batch.forEach(function (row) {
    try { makeGuide_(row); } catch (err) { setCell_(row, 'guideError', String(err.message || err)); }
    try {
      var lead = readRow_(row);
      if (lead && !lead.alertSentAt) alertWill_(row);
    } catch (err) { console.error('alert failed for row ' + row + ': ' + err); }
  });
  if (JSON.parse(props.getProperty('guideQueue') || '[]').length) scheduleGuides_();
}

// Builds this row's guide PDF on homebuyer.willgagnon.com and saves it in the Drive folder.
function makeGuide_(row) {
  var lead = readRow_(row);
  if (!lead) throw new Error('row ' + row + ' is empty');
  var key = PropertiesService.getScriptProperties().getProperty('GUIDE_SECRET');
  if (!key) throw new Error('setup is not finished: run setup and add the key in Cloudflare');
  var answers = {};
  GUIDE_FIELDS.forEach(function (f) { if (lead[f]) answers[f] = lead[f]; });
  var res = UrlFetchApp.fetch(SITE + '/api/guide', {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(answers),
    headers: { 'X-Guide-Key': key }, muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  if (code === 401) throw new Error('the key in Cloudflare (GUIDE_SECRET) does not match this script');
  if (code !== 200) throw new Error('the guide site answered ' + code + ': ' + res.getContentText().slice(0, 200));
  var h = res.getHeaders();
  var city = decodeURIComponent(h['X-City'] || h['x-city'] || '');
  var state = h['X-State'] || h['x-state'] || '';
  var name = lastName_(lead) + '-Home Buyer Guide-' + Utilities.formatDate(new Date(), TZ, 'MM-dd-yyyy');
  var file = folder_().createFile(res.getBlob().setName(name + '.pdf').setContentType('application/pdf'));
  file.setName(name);
  if (lead.guideFileId) { try { DriveApp.getFileById(lead.guideFileId).setTrashed(true); } catch (e) {} } // replace an older guide
  setCell_(row, 'guideFileId', file.getId());
  setCell_(row, 'guideUrl', file.getUrl());
  setCell_(row, 'guideCity', city);
  setCell_(row, 'guideState', state);
  setCell_(row, 'guideMadeAt', new Date());
  setCell_(row, 'guideError', '');
  return file;
}

function folder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('guideFolderId');
  if (id) { try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  var it = DriveApp.getFoldersByName(FOLDER_NAME);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
  props.setProperty('guideFolderId', folder.getId());
  return folder;
}

/* ---------------- New-lead alert to Will ---------------- */

function alertWill_(row) {
  var lead = readRow_(row);
  if (!lead || !lead.email) return;
  if (!lead.reviewToken) {                       // rows saved before this script have no token yet
    lead.reviewToken = Utilities.getUuid();
    setCell_(row, 'reviewToken', lead.reviewToken);
  }
  var name = fullName_(lead) || 'New lead';
  var hot = lead.leadTemperature === 'HOT';
  var score = lead.readinessScore ? ' · ' + lead.readinessScore + '/100 ' + (lead.readinessTier || '') : '';
  var sheetUrl = SpreadsheetApp.getActiveSpreadsheet().getUrl() + '#gid=' + sheet_().getSheetId() + '&range=A' + row;

  var facts = [
    ['Name', name], ['Email', lead.email], ['Phone', lead.phone || lead.mobile],
    ['Best way to reach', lead.preferredContact], ['Timeline', lead.timeline],
    ['Budget', budgetText_(lead)], ['Pre-approval', lead.preApproval],
    ['Home type', lead.homeType], ['Areas', lead.areas || lead.preferredAreas],
    ['Notes', lead.notes || lead.additionalInfo], ['Came from', lead.source],
  ];
  var guide = lead.guideUrl
    ? '<p style="margin:18px 0 6px"><a href="' + lead.guideUrl + '" style="display:inline-block;background:#141414;color:#fff;text-decoration:none;font-weight:bold;padding:12px 18px;border-radius:8px">Open ' + esc_(lastName_(lead)) + '\'s guide in Drive</a></p>'
    : '<p style="margin:18px 0 6px;color:#8A0000"><b>The guide wasn\'t built:</b> ' + esc_(lead.guideError || 'unknown reason') + ' You can try again from the review page.</p>';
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
    }).join('') + '</table>' + guide +
    '<p style="margin:10px 0 6px"><a href="' + reviewUrl_(row, lead.reviewToken) + '" style="display:inline-block;background:#BB0000;color:#fff;text-decoration:none;font-weight:bold;padding:12px 18px;border-radius:8px">Review the email to ' + esc_(lead.email) + '</a></p>' +
    '<p style="font-size:12.5px;color:#5d5d5d;margin:6px 0 0">Nothing goes to the buyer until you press Send on that page. ' +
    '<a href="' + sheetUrl + '" style="color:#BB0000">Open this lead in the Sheet</a></p></div></div>';

  MailApp.sendEmail({
    to: ALERT_TO,
    subject: (hot ? 'HOT lead: ' : 'New lead: ') + name + score,
    htmlBody: html,
    name: 'Home Buyer AI',
  });
  setCell_(row, 'alertSentAt', new Date());
}

function reviewUrl_(row, token) {
  return WEB_APP_URL + '?action=review&row=' + row + '&t=' + encodeURIComponent(token);
}

/* ---------------- Review page: the buyer email, ready to edit ---------------- */

function draftFor_(lead) {
  var first = firstName_(lead), city = lead.guideCity;
  var oh = (lead.guideState || 'OH') === 'OH';
  var newBuild = /new construction/i.test(String(lead.homeType || lead.propertyType || ''));
  var parts = ['your timeline'];
  if (oh) parts.push('down payment help in Ohio');
  parts.push(city ? 'a guide to ' + city + ' with schools, parks and places to eat' : 'what each step costs');
  var list = parts.length > 2 ? parts.slice(0, -1).join(', ') + ', and ' + parts[parts.length - 1] : parts.join(' and ');
  return {
    subject: 'Your home buying plan' + (city ? ' for ' + city : ''),
    body: (first ? 'Hi ' + first + ',' : 'Hi,') + '\n\n' +
      'I put together your personal home buying plan, with ' + list + '. It\'s attached as a PDF.\n\n' +
      'The first step is small: pull your free credit reports this week and check them for errors.\n\n' +
      'When you\'re ready to talk about pre-approval' + (newBuild ? ' or new construction' : '') + ', call or text me at ' + PHONE + '.\n\n' +
      'Will',
  };
}

function reviewPage_(row, token) {
  var lead = checkToken_(row, token), body;
  var box = 'width:100%;box-sizing:border-box;font:inherit;font-size:16px;padding:10px;border:1.5px solid #e4e4e4;border-radius:10px;margin:6px 0 14px';
  var btn = 'border:0;border-radius:10px;padding:14px 18px;font-weight:bold;font-size:16px;width:100%;cursor:pointer;color:#fff;';
  if (!lead) {
    body = '<h2>This link isn\'t valid anymore.</h2><p>Open the lead in the Sheet instead.</p>';
  } else if (lead.guideSentAt) {
    body = '<h2>Already sent</h2><p>The guide went to ' + esc_(lead.email) + ' on ' + esc_(String(lead.guideSentAt)) + '.</p>' +
      (lead.guideUrl ? '<p><a href="' + lead.guideUrl + '" style="color:#BB0000;font-weight:bold">Open the guide in Drive</a></p>' : '');
  } else if (!lead.guideFileId) {
    body = '<h2 style="margin:0 0 6px">' + esc_(fullName_(lead)) + '\'s guide isn\'t built yet</h2>' +
      (lead.guideError ? '<p style="color:#8A0000">Last try: ' + esc_(lead.guideError) + '</p>' : '') +
      '<button id="make" style="' + btn + 'background:#141414">Build the guide now</button><p id="msg" style="font-weight:bold;margin:12px 0"></p>' +
      '<script>document.getElementById("make").onclick=function(){var b=this;b.disabled=true;b.textContent="Building, about 30 seconds...";' +
      'google.script.run.withSuccessHandler(function(){location.reload();})' +
      '.withFailureHandler(function(err){document.getElementById("msg").textContent="Not built: "+err.message;b.disabled=false;b.textContent="Try again";})' +
      '.rebuildGuide(' + Number(row) + ',' + JSON.stringify(String(token)) + ');};</script>';
  } else {
    var d = draftFor_(lead);
    body =
      '<h2 style="margin:0 0 6px">Email ' + esc_(fullName_(lead)) + ' the guide</h2>' +
      '<p style="margin:0 0 14px"><a href="' + lead.guideUrl + '" target="_blank" style="color:#BB0000;font-weight:bold">Open the guide in Drive</a> to check it first.</p>' +
      '<p style="margin:0;color:#5d5d5d;font-size:14px">To: <b style="color:#111">' + esc_(lead.email) + '</b> · replies go to ' + esc_(REPLY_TO) + '</p>' +
      '<label for="subj" style="display:block;font-weight:bold;font-size:14px;margin-top:14px">Subject</label>' +
      '<input id="subj" style="' + box + '" value="' + esc_(d.subject) + '">' +
      '<label for="body" style="font-weight:bold;font-size:14px">Message</label>' +
      '<textarea id="body" rows="12" style="' + box + '">' + esc_(d.body) + '</textarea>' +
      '<p style="margin:0 0 14px;font-size:14px;color:#5d5d5d">Attached: ' + esc_(lastName_(lead)) + '-Home Buyer Guide.pdf</p>' +
      '<button id="send" style="' + btn + 'background:#BB0000">Send to ' + esc_(lead.email) + '</button>' +
      '<p id="msg" style="font-weight:bold;margin:12px 0"></p>' +
      '<p style="font-size:13px;color:#5d5d5d">Want a fresh guide first? <a href="#" id="redo" style="color:#BB0000">Rebuild it</a> (replaces the one in Drive).</p>' +
      '<script>var R=' + Number(row) + ',T=' + JSON.stringify(String(token)) + ';' +
      'document.getElementById("send").onclick=function(){var b=this;b.disabled=true;b.textContent="Sending...";' +
      'google.script.run.withSuccessHandler(function(m){document.getElementById("msg").textContent=m;b.textContent="Sent";})' +
      '.withFailureHandler(function(err){document.getElementById("msg").textContent="Not sent: "+err.message;b.disabled=false;b.textContent="Try again";})' +
      '.sendGuide(R,T,document.getElementById("subj").value,document.getElementById("body").value);};' +
      'document.getElementById("redo").onclick=function(e){e.preventDefault();document.getElementById("msg").textContent="Rebuilding, about 30 seconds...";' +
      'google.script.run.withSuccessHandler(function(){location.reload();})' +
      '.withFailureHandler(function(err){document.getElementById("msg").textContent="Not rebuilt: "+err.message;}).rebuildGuide(R,T);};</script>';
  }
  return HtmlService.createHtmlOutput(
    '<div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;padding:16px;color:#111">' + body + '</div>')
    .setTitle('Home Buyer Guide review')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// Called from the review page. Sends the buyer the email with the guide attached, once, after Will presses Send.
function sendGuide(row, token, subject, message) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var lead = checkToken_(row, token);
    if (!lead) throw new Error('this link is no longer valid');
    if (lead.guideSentAt) return 'Already sent on ' + lead.guideSentAt + '.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email || '')) throw new Error('the lead has no valid email');
    if (!lead.guideFileId) throw new Error('the guide is not built yet');
    subject = String(subject || '').trim();
    message = String(message || '').trim();
    if (!subject || !message) throw new Error('add a subject and a message');
    var pdf = DriveApp.getFileById(lead.guideFileId).getBlob().setName(lastName_(lead) + '-Home Buyer Guide.pdf');
    MailApp.sendEmail({
      to: lead.email,
      replyTo: REPLY_TO,
      name: FROM_NAME,
      subject: subject,
      body: message,
      htmlBody: '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.55;color:#111;max-width:620px">' +
        message.split(/\n{2,}/).map(function (p) { return '<p>' + esc_(p).replace(/\n/g, '<br>') + '</p>'; }).join('') + '</div>',
      attachments: [pdf],
    });
    setCell_(Number(row), 'guideSentAt', new Date());
    return 'Sent to ' + lead.email + ' with the guide attached.';
  } finally {
    lock.releaseLock();
  }
}

// Called from the review page: builds the guide again (new rates, places and answers).
function rebuildGuide(row, token) {
  if (!checkToken_(row, token)) throw new Error('this link is no longer valid');
  makeGuide_(Number(row));
  return 'ok';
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
function fullName_(a) {
  return String(a.fullName || ((a.firstName || '') + ' ' + (a.lastName || ''))).trim();
}
function firstName_(a) {
  return String(a.firstName || fullName_(a).split(/\s+/)[0] || '').trim();
}
function lastName_(a) {
  var n = String(a.lastName || fullName_(a).split(/\s+/).slice(-1)[0] || 'Buyer').trim();
  return n.replace(/[\/\\:*?"<>|]/g, '') || 'Buyer';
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

// Run once. Approves the permissions, makes the Drive folder, and makes the private key for Cloudflare.
function setup() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('GUIDE_SECRET');
  if (!key) { key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''); props.setProperty('GUIDE_SECRET', key); }
  var f = folder_();
  ScriptApp.getProjectTriggers();                 // asks for the trigger permission
  UrlFetchApp.fetch(SITE + '/api/rates', { muteHttpExceptions: true });  // asks for the outside-request permission
  console.log('Drive folder: ' + f.getName() + ' ' + f.getUrl());
  console.log('Copy this key into Cloudflare as the Secret GUIDE_SECRET: ' + key);
}

// Builds the guide for TEST_ROW (the "Test Will" lead), saves it to Drive and sends you the alert.
function testGuideForRow() {
  makeGuide_(TEST_ROW);
  alertWill_(TEST_ROW);
  console.log('Guide saved: ' + readRow_(TEST_ROW).guideUrl);
}
