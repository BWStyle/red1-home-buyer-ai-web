/* Home Buyer AI neighborhood reports (Red 1 Realty).
   Shared by the results screen (index.html) and the printable page (areas.html).
   Facts only: prices, rent, commute, housing age. Never who lives in an area (fair housing). */
(function(){
"use strict";

var STATES = {AL:"Alabama",AK:"Alaska",AZ:"Arizona",AR:"Arkansas",CA:"California",CO:"Colorado",CT:"Connecticut",DE:"Delaware",DC:"District of Columbia",FL:"Florida",GA:"Georgia",HI:"Hawaii",ID:"Idaho",IL:"Illinois",IN:"Indiana",IA:"Iowa",KS:"Kansas",KY:"Kentucky",LA:"Louisiana",ME:"Maine",MD:"Maryland",MA:"Massachusetts",MI:"Michigan",MN:"Minnesota",MS:"Mississippi",MO:"Missouri",MT:"Montana",NE:"Nebraska",NV:"Nevada",NH:"New Hampshire",NJ:"New Jersey",NM:"New Mexico",NY:"New York",NC:"North Carolina",ND:"North Dakota",OH:"Ohio",OK:"Oklahoma",OR:"Oregon",PA:"Pennsylvania",RI:"Rhode Island",SC:"South Carolina",SD:"South Dakota",TN:"Tennessee",TX:"Texas",UT:"Utah",VT:"Vermont",VA:"Virginia",WA:"Washington",WV:"West Virginia",WI:"Wisconsin",WY:"Wyoming",PR:"Puerto Rico"};

// The Central Ohio choices on the "Which areas" question, as cities.
var LISTED = {
  "Dublin":[["Dublin","OH"]], "Hilliard":[["Hilliard","OH"]], "Worthington":[["Worthington","OH"]],
  "Upper Arlington":[["Upper Arlington","OH"]], "Westerville":[["Westerville","OH"]],
  "Powell / Lewis Center":[["Powell","OH"],["Lewis Center","OH"]], "Grove City":[["Grove City","OH"]],
  "Gahanna / New Albany":[["Gahanna","OH"],["New Albany","OH"]], "Columbus city":[["Columbus","OH"]]
};
var MAX = 10;

var CSS = ".area-card{border:1px solid #e4e4e4;border-radius:14px;padding:16px;margin:0 0 12px;background:#fff;break-inside:avoid;page-break-inside:avoid}"+
".area-h{display:flex;align-items:baseline;justify-content:space-between;gap:8px;border-bottom:3px solid #BB0000;padding-bottom:6px;margin-bottom:10px}"+
".area-h h3{margin:0;font-size:19px}"+
".area-fit{background:#fff5f5;border-left:4px solid #BB0000;padding:8px 10px;border-radius:6px;margin:0 0 10px;font-size:14.5px;line-height:1.4}"+
".area-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:0 0 12px}"+
".area-grid div{background:#f6f6f6;border-radius:10px;padding:10px}"+
".area-grid dt{font-size:12px;color:#5d5d5d;font-weight:700}"+
".area-grid dd{margin:2px 0 0;font-size:18px;font-weight:800}"+
".area-grid small{display:block;font-size:11.5px;color:#5d5d5d;margin-top:2px;line-height:1.3}"+
".area-links{display:flex;flex-wrap:wrap;gap:8px}"+
".area-links a{font-size:13.5px;font-weight:700;color:#BB0000;border:1.5px solid #e4e4e4;border-radius:99px;padding:6px 10px;text-decoration:none}"+
".area-ref{margin:10px 0 0}.area-src{margin-top:4px}"+
"@media print{.area-links a{border:0;padding:0 6px 0 0}}";
(function(){ var st=document.createElement("style"); st.textContent=CSS; document.head.appendChild(st); })();

function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];}); }

function asState(tok){
  var t = String(tok||"").replace(/\./g,"").trim().toLowerCase(); if(!t) return "";
  for(var a in STATES){ if(t===a.toLowerCase() || t===STATES[a].toLowerCase()) return a; }
  return "";
}
// "Naperville IL" or "Kansas City Missouri" -> {city, state}. A city alone keeps state "".
function splitTrailingState(tok){
  var words = tok.trim().split(/\s+/);
  for(var k=Math.min(3, words.length-1); k>=1; k--){
    var st = asState(words.slice(-k).join(" "));
    if(st) return {city: words.slice(0,-k).join(" "), state: st};
  }
  return {city: tok.trim(), state: ""};
}

// Turns what a buyer typed into a list of cities.
// Handles "Naperville, IL, Aurora, IL", "Naperville IL; Aurora IL", one per line, and
// "Naperville, Aurora, Plainfield IL" (a state carries over to nearby cities typed without one).
function parse(text){
  var out = [];
  String(text||"").split(/[\n;|]+/).forEach(function(chunk){
    chunk.split(",").forEach(function(raw){
      var tok = raw.trim(); if(!tok) return;
      var st = asState(tok), last = out[out.length-1];
      if(st && last && !last.state && last.city){ last.state = st; return; }
      var c = splitTrailingState(tok);
      if(c.city) out.push(c);
    });
  });
  for(var i=0;i<out.length;i++){
    if(out[i].state) continue;
    for(var j=i+1;j<out.length;j++){ if(out[j].state){ out[i].state=out[j].state; break; } }
    if(!out[i].state && i>0) out[i].state = out[i-1].state;
  }
  var seen = {}, res = [];
  out.forEach(function(c){
    var k = (c.city+"|"+c.state).toLowerCase();
    if(!seen[k] && c.city.length<=60){ seen[k]=1; res.push(c); }
  });
  return res.slice(0, MAX);
}

// Cities for a set of answers: the listed Central Ohio choices plus whatever was typed under Other.
function fromAnswers(areas, otherText){
  var res = [], seen = {};
  (areas||[]).forEach(function(a){ (LISTED[a]||[]).forEach(function(c){ res.push({city:c[0], state:c[1]}); }); });
  if((areas||[]).indexOf("Other")>-1) res = res.concat(parse(otherText));
  return res.filter(function(c){ var k=(c.city+"|"+c.state).toLowerCase(); if(seen[k]) return false; seen[k]=1; return true; }).slice(0, MAX);
}

function label(c){ return c.city + (c.state ? ", "+c.state : ""); }
function reportUrl(cities, origin){
  return (origin||location.origin) + "/areas?a=" + encodeURIComponent(cities.map(label).join("; "));
}

var money = function(n){ return n==null ? "n/a" : "$"+Math.round(n).toLocaleString("en-US"); };
var whole = function(n){ return n==null ? "n/a" : Math.round(n).toLocaleString("en-US"); };

// Budget answer -> [low, high] for a plain price check.
var BUDGET = {"Under $200,000":[0,200000],"$200,000 – $275,000":[200000,275000],"$275,000 – $350,000":[275000,350000],"$350,000 – $450,000":[350000,450000],"Over $450,000":[450000,Infinity]};
function priceLine(value, budget){
  var b = BUDGET[budget]; if(!b || value==null) return "";
  if(value < b[0]) return "The median home value here is below your "+esc(budget)+" range, so your budget may go further.";
  if(value > b[1]) return "The median home value here is above your "+esc(budget)+" range. Condos, townhomes or smaller homes may fit best.";
  return "The median home value here falls inside your "+esc(budget)+" range.";
}
function vsState(v, s, fmt){
  if(v==null || s==null || !s) return "";
  var d = Math.round((v-s)/s*100);
  if(Math.abs(d)<3) return "about the same as the state";
  return (d>0? d+"% above" : (-d)+"% below")+" the state ("+fmt(s)+")";
}

function cardShell(c, i){
  return '<article class="area-card" id="area-'+i+'"><div class="area-h"><h3>'+esc(label(c))+'</h3></div>'+
         '<p class="fine area-load">Building this report...</p></article>';
}

function cardBody(d, c, opts){
  var s = d.stats||{}, ss = d.stateStats||{};
  var where = d.city+", "+(d.state||"");
  var q = encodeURIComponent(where);
  var rows = [
    ["Median home value", money(s.medianHomeValue), vsState(s.medianHomeValue, ss.medianHomeValue, money)],
    ["Median rent", s.medianRent==null?"n/a":money(s.medianRent)+"/mo", vsState(s.medianRent, ss.medianRent, money)],
    ["Average commute", s.commuteMinutes==null?"n/a":Math.round(s.commuteMinutes)+" min", ss.commuteMinutes==null?"":"state average "+Math.round(ss.commuteMinutes)+" min"],
    ["Homes owned, not rented", s.ownerOccupiedPct==null?"n/a":Math.round(s.ownerOccupiedPct)+"%", ""],
    ["Typical home built", s.medianYearBuilt==null?"n/a":String(s.medianYearBuilt), "median year"],
    ["Population", whole(s.population), whole(s.housingUnits)+" homes and apartments"]
  ];
  var h = '<div class="area-h"><h3>'+esc(where)+'</h3>'+(d.stateName?'<span class="fine">'+esc(d.stateName)+'</span>':'')+'</div>';
  if(d.note) h += '<p class="fine">'+esc(d.note)+'</p>';
  if(c && c.city && d.city && d.city.toLowerCase()!==c.city.toLowerCase())
    h += '<p class="fine">Closest match for “'+esc(label(c))+'”.</p>';
  if(d.alsoMatched && d.alsoMatched.length && !(c&&c.state))
    h += '<p class="fine">Meant a different '+esc(d.city)+'? Type it with the state, like “'+esc(d.city)+' TX”.</p>';
  var pl = priceLine(s.medianHomeValue, opts && opts.budget);
  if(pl) h += '<p class="area-fit">'+pl+'</p>';
  h += '<dl class="area-grid">'+rows.map(function(r){
    return '<div><dt>'+esc(r[0])+'</dt><dd>'+esc(r[1])+'</dd>'+(r[2]?'<small>'+esc(r[2])+'</small>':'')+'</div>';
  }).join("")+'</dl>';
  h += '<div class="area-links">'+
    '<a href="https://www.greatschools.org/search/search.page?q='+q+'" target="_blank" rel="noopener">Schools near '+esc(d.city)+'</a>'+
    (d.state==="OH" ? '<a href="https://reportcard.education.ohio.gov/" target="_blank" rel="noopener">Ohio school report cards</a>' : '')+
    '<a href="https://www.google.com/maps/search/?api=1&query='+encodeURIComponent("parks in "+where)+'" target="_blank" rel="noopener">Parks</a>'+
    '<a href="https://www.google.com/maps/search/?api=1&query='+encodeURIComponent("grocery stores in "+where)+'" target="_blank" rel="noopener">Groceries</a>'+
    '<a href="https://www.google.com/maps/search/?api=1&query='+encodeURIComponent("libraries in "+where)+'" target="_blank" rel="noopener">Libraries</a>'+
    '</div>';
  if(d.state && d.state!=="OH")
    h += '<p class="fine area-ref">Buying outside Central Ohio? Will can connect you with a trusted local agent in '+esc(d.city)+' and stay in your corner.</p>';
  return h;
}

// Card with the quick links only, for when the numbers aren't available.
function linksOnly(c, note){
  var where = label(c), q = encodeURIComponent(where);
  return '<div class="area-h"><h3>'+esc(where)+'</h3></div><p class="fine">'+esc(note)+'</p>'+
    '<div class="area-links">'+
    '<a href="https://www.greatschools.org/search/search.page?q='+q+'" target="_blank" rel="noopener">Schools near '+esc(c.city)+'</a>'+
    (c.state==="OH" ? '<a href="https://reportcard.education.ohio.gov/" target="_blank" rel="noopener">Ohio school report cards</a>' : '')+
    '<a href="https://www.google.com/maps/search/?api=1&query='+encodeURIComponent("parks in "+where)+'" target="_blank" rel="noopener">Parks</a>'+
    '<a href="https://www.google.com/maps/search/?api=1&query='+encodeURIComponent("grocery stores in "+where)+'" target="_blank" rel="noopener">Groceries</a>'+
    '<a href="https://www.google.com/maps/search/?api=1&query='+encodeURIComponent("libraries in "+where)+'" target="_blank" rel="noopener">Libraries</a>'+
    '</div>';
}

function fetchArea(c){
  var u = "/api/area?city="+encodeURIComponent(c.city)+(c.state?"&state="+encodeURIComponent(c.state):"");
  return fetch(u).then(function(r){ return r.json().catch(function(){ return {ok:false,error:"data_unavailable"}; }); });
}

// Renders one card per city into el. opts.budget = the buyer's budget answer (optional).
function render(el, cities, opts){
  if(!el) return;
  if(!cities || !cities.length){ el.innerHTML = ""; return; }
  el.innerHTML = cities.map(cardShell).join("") +
    '<p class="fine area-src">Source: U.S. Census Bureau, American Community Survey 5-year estimates (latest release). '+
    'These reports share housing, price and commute facts only. Red 1 Realty follows fair housing law. Equal Housing Opportunity.</p>';
  cities.forEach(function(c, i){
    var card = el.querySelector("#area-"+i);
    fetchArea(c).then(function(d){
      if(d && d.ok){ card.innerHTML = cardBody(d, c, opts); return; }
      if(d && d.error==="not_found"){
        card.innerHTML = '<div class="area-h"><h3>'+esc(label(c))+'</h3></div><p class="fine">We couldn\'t find “'+esc(label(c))+'”. Check the spelling, or add the state, like “Naperville IL”.</p>';
        return;
      }
      card.innerHTML = linksOnly(c, d && d.error==="setup_needed"
        ? "Home prices, rent and commute numbers for this area are coming soon. Will can send them to you today."
        : "Home prices, rent and commute numbers couldn't load just now. Try again in a minute.");
    }).catch(function(){
      card.innerHTML = linksOnly(c, "Home prices, rent and commute numbers couldn't load just now. Check your connection and try again.");
    });
  });
}

window.HBAReports = {parse:parse, fromAnswers:fromAnswers, render:render, reportUrl:reportUrl, label:label};
})();
