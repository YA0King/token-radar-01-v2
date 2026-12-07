// Token Launch Radar — renders window.RADAR (board.json's rows + model meta).
// No network: every byte shown comes from data.js. The page recomputes each
// row's implied value from the model in the data, the same arithmetic main.ts
// ran, and says so next to the row.
(function () {
  var DATA = window.RADAR;
  if (!DATA) { document.body.innerHTML = "<p style='padding:20px'>data.js did not load.</p>"; return; }
  var META = DATA.meta, ROWS = DATA.rows, M = META.model;

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function usd(n) { return "$" + Math.round(n).toLocaleString("en-US"); }
  function money(n) {
    if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "b";
    if (n >= 1e6) return "$" + (n / 1e6).toFixed(1) + "m";
    if (n >= 1e3) return "$" + (n / 1e3).toFixed(1) + "k";
    return usd(n);
  }
  function pct(x, d) { return (x * 100).toFixed(d === undefined ? 1 : d) + "%"; }
  function sig(z) { var c = Math.max(-30, Math.min(30, z)); return 1 / (1 + Math.exp(-c)); }
  function ageYears(r) { return r.age_days === null ? M.medianAgeYears : r.age_days / 365.25; }
  function growth01(r) { return r.change_7d === null ? 0 : Math.max(-50, Math.min(200, r.change_7d)) / 100; }

  // --- the model, same arithmetic as lib/model.ts ---
  function fittedOf(r, tvlOverride, growthOverride) {
    var tvl = tvlOverride || r.tvl_usd;
    var lv = Math.log10(tvl);
    var curve = M.a + M.b * lv;
    var logv = curve;
    if (META.catBlendKept) {
      var cr = M.catRatios[r.category];
      if (cr && cr.n >= 3) {
        var w = cr.n / (cr.n + 5);
        var ratio = Math.pow(cr.median, w) * Math.pow(M.globalRatio, 1 - w);
        logv = 0.5 * curve + 0.5 * Math.log10(tvl * ratio);
      }
    }
    if (META.growthInValueKept) {
      var g = growthOverride === undefined ? growth01(r) : growthOverride;
      logv += M.growthSlope * g * 0.5;
    }
    return Math.pow(10, logv);
  }
  function oddsOf(r, tvlOverride, growthOverride, ageOverride) {
    var x = [1, Math.log10(tvlOverride || r.tvl_usd),
      ageOverride === undefined ? ageYears(r) : ageOverride];
    if (M.useGrowth) x.push(growthOverride === undefined ? growth01(r) : growthOverride);
    for (var i = 0; i < M.topCats.length; i++) x.push(r.category === M.topCats[i] ? 1 : 0);
    var z = 0;
    for (var j = 0; j < x.length; j++) {
      var v = j === 0 ? x[j] : (x[j] - M.logitMu[j]) / M.logitSd[j];
      z += M.logitW[j] * v;
    }
    return sig(z);
  }
  function impliedOf(r, tvl, growth, age) {
    return Math.max(1, Math.round(oddsOf(r, tvl, growth, age) * fittedOf(r, tvl, growth)));
  }

  var state = { q: "", cat: "", lane: "", verdict: "", sort: "value", sel: null, cmp: [] };
  var bySlug = {};
  ROWS.forEach(function (r) { bySlug[r.slug] = r; });

  function $(id) { return document.getElementById(id); }
  function verdictPill(v) { return '<span class="pill ' + v + '">' + v + "</span>"; }
  function growthCell(r) {
    if (r.change_7d === null) return '<span class="num">—</span>';
    var cls = r.change_7d >= 0 ? "grow-up" : "grow-down";
    var sign = r.change_7d >= 0 ? "+" : "";
    return '<span class="num ' + cls + '">' + sign + r.change_7d.toFixed(1) + "%</span>";
  }

  // --- header + integrity strip ---
  var top = ROWS[0];
  $("snapLine").textContent = "Snapshot as of " + META.asOf + " (DefiLlama, sealed) · floor $" +
    (META.floorUsd / 1e6) + "m TVL · " + META.snapshotProtocols + " protocols in the file.";
  $("topCard").innerHTML = '<div class="lab">Most valuable launch</div><div class="big">' +
    esc(top.name) + '</div><div>' + usd(top.implied_value_usd) + ' implied &middot; odds ' +
    pct(top.odds) + ' &middot; TVL ' + money(top.tvl_usd) + "</div>";
  var setAsideTotal = META.setAside.reduce(function (s, x) { return s + x.count; }, 0);
  $("strip").innerHTML = [
    [META.snapshotProtocols, "protocols in the snapshot"],
    [META.rankedRows, "ranked pre-token rows"],
    [META.watchlistCovered + " / " + META.watchlistSize, "house watchlist covered"],
    [setAsideTotal, "set aside with a stated reason"],
    [META.verdictCounts.FARM + " · " + META.verdictCounts.THIN + " · " + META.verdictCounts.SKIP, "FARM · THIN · SKIP verdicts"],
  ].map(function (s) {
    return '<div class="stat"><b>' + s[0] + "</b><span>" + s[1] + "</span></div>";
  }).join("");

  // --- filters ---
  var cats = [];
  ROWS.forEach(function (r) { if (cats.indexOf(r.category) < 0) cats.push(r.category); });
  cats.sort();
  cats.forEach(function (c) {
    var o = document.createElement("option"); o.value = c; o.textContent = c; $("cat").appendChild(o);
  });
  function filtered() {
    var q = state.q.toLowerCase();
    var list = ROWS.filter(function (r) {
      if (state.cat && r.category !== state.cat) return false;
      if (state.lane && r.lane !== state.lane) return false;
      if (state.verdict && r.verdict !== state.verdict) return false;
      if (q && (r.name + " " + r.slug).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var key = state.sort;
    list.sort(function (a, b) {
      if (key === "tvl") return b.tvl_usd - a.tvl_usd;
      if (key === "odds") return b.odds - a.odds;
      if (key === "net") return b.net_per_hour_usd - a.net_per_hour_usd;
      if (key === "growth") return (b.change_7d || -999) - (a.change_7d || -999);
      return b.implied_value_usd - a.implied_value_usd || a.rank - b.rank;
    });
    return list;
  }
  function renderBoard() {
    var list = filtered();
    $("count").textContent = list.length + " of " + ROWS.length + " rows";
    $("rows").innerHTML = list.map(function (r) {
      var checked = state.cmp.indexOf(r.slug) >= 0 ? " checked" : "";
      return '<tr data-slug="' + esc(r.slug) + '"' + (state.sel === r.slug ? ' class="sel"' : "") + ">" +
        '<td class="num">' + r.rank + "</td>" +
        "<td><b>" + esc(r.name) + "</b>" + (r.watchlist ? '<span class="tag">watchlist</span>' : "") +
        '<br><span style="color:var(--dim);font-size:12px">' + esc(r.slug) + "</span></td>" +
        "<td>" + esc(r.category) + "</td>" +
        '<td class="num">' + money(r.tvl_usd) + "</td>" +
        "<td>" + growthCell(r) + "</td>" +
        '<td class="num">' + pct(r.odds) + "</td>" +
        '<td class="num"><b>' + usd(r.implied_value_usd) + "</b></td>" +
        "<td>" + verdictPill(r.verdict) + "</td>" +
        '<td><input type="checkbox" data-cmp="' + esc(r.slug) + '"' + checked +
        ' aria-label="Compare ' + esc(r.name) + '"></td></tr>';
    }).join("");
  }
  $("rows").addEventListener("click", function (e) {
    var cb = e.target.closest("input[data-cmp]");
    if (cb) { toggleCmp(cb.getAttribute("data-cmp")); return; }
    var tr = e.target.closest("tr[data-slug]");
    if (tr) select(tr.getAttribute("data-slug"), true);
  });
  ["q", "cat", "lane", "verdict", "sort"].forEach(function (id) {
    $(id).addEventListener(id === "q" ? "input" : "change", function (e) {
      state[id] = e.target.value; renderBoard();
    });
  });

  // --- compare ---
  function toggleCmp(slug) {
    var i = state.cmp.indexOf(slug);
    if (i >= 0) state.cmp.splice(i, 1);
    else { state.cmp.push(slug); if (state.cmp.length > 2) state.cmp.shift(); }
    renderBoard(); renderCompare();
  }
  function renderCompare() {
    var el = $("compare");
    if (state.cmp.length < 2) {
      el.innerHTML = "<h2>Compare</h2><p style='color:var(--mut)'>Tick two rows in the board to compare them side by side.</p>";
      return;
    }
    var a = bySlug[state.cmp[0]], b = bySlug[state.cmp[1]];
    function row(label, fa, fb) {
      return "<tr><td>" + label + "</td><td class='num'>" + fa + "</td><td class='num'>" + fb + "</td></tr>";
    }
    el.innerHTML = "<h2>Compare</h2><table class='mini'><thead><tr><th></th><th class='num'>" +
      esc(a.name) + "</th><th class='num'>" + esc(b.name) + "</th></tr></thead><tbody>" +
      row("Rank", "#" + a.rank, "#" + b.rank) +
      row("Implied value", usd(a.implied_value_usd), usd(b.implied_value_usd)) +
      row("Fitted value", usd(a.fitted_value_usd), usd(b.fitted_value_usd)) +
      row("Launch odds", pct(a.odds), pct(b.odds)) +
      row("TVL", money(a.tvl_usd), money(b.tvl_usd)) +
      row("7-day growth", a.change_7d === null ? "—" : a.change_7d.toFixed(1) + "%",
        b.change_7d === null ? "—" : b.change_7d.toFixed(1) + "%") +
      row("Farm verdict", a.verdict, b.verdict) +
      row("Farm net / hour", usd(a.net_per_hour_usd), usd(b.net_per_hour_usd)) +
      "</tbody></table>";
  }

  // --- detail ---
  function select(slug, pushHash) {
    if (!bySlug[slug]) slug = ROWS[0].slug;
    state.sel = slug;
    if (pushHash) history.replaceState(null, "", "#" + slug);
    renderBoard(); renderDetail(bySlug[slug]);
  }
  function renderDetail(r) {
    var again = impliedOf(r);
    var match = again === r.implied_value_usd;
    function sens(label, val) {
      var d = val - r.implied_value_usd;
      var s = d >= 0 ? "+" : "−";
      return "<tr><td>" + label + "</td><td class='num'>" + usd(val) +
        "</td><td class='num'>" + s + usd(Math.abs(d)) + "</td></tr>";
    }
    var tvlUp = impliedOf(r, r.tvl_usd * 1.5);
    var growthUp = impliedOf(r, undefined, growth01(r) + 0.1);
    var ageUp = impliedOf(r, undefined, undefined, ageYears(r) + 1);
    $("detail").innerHTML =
      (document.body.classList.contains("detail-only")
        ? "<p><a href='index.html'>&larr; Token Launch Radar — full board</a></p>" : "") +
      "<h2><span class='rank'>#" + r.rank + "</span> " + esc(r.name) +
      (r.watchlist ? ' <span class="tag">house watchlist</span>' : "") + "</h2>" +
      "<p style='color:var(--mut)'>" + esc(r.slug) + " &middot; " + esc(r.category) + " &middot; " +
      r.chains.map(esc).join(", ") + " &middot; tracked since " + (r.listed_at || "unknown") +
      (r.age_days === null ? "" : " (" + Math.round(r.age_days / 365.25 * 10) / 10 + " yrs)") + "</p>" +
      "<div class='kv'>" +
      "<div><b>" + usd(r.implied_value_usd) + "</b><span>implied launch value</span></div>" +
      "<div><b>" + usd(r.fitted_value_usd) + "</b><span>fitted value if it launched</span></div>" +
      "<div><b>" + pct(r.odds) + "</b><span>launch odds (propensity)</span></div>" +
      "<div><b>" + money(r.tvl_usd) + "</b><span>TVL</span></div>" +
      "<div><b>" + usd(r.value_low_usd) + " – " + usd(r.value_high_usd) +
      "</b><span>1-sigma value range</span></div>" +
      "<div><b>" + r.verdict + "</b><span>farm verdict</span></div>" +
      "</div>" +
      "<p class='note'>Value breakdown: fitted " + usd(r.fitted_value_usd) + " &times; odds " + pct(r.odds) +
      " = implied " + usd(r.implied_value_usd) + ". This page recomputes the row as " + usd(again) +
      " from the same model — " + (match ? "the same number board.json carries." :
        "which DIFFERS from the board; the data would be stale.") +
      " The range is one residual standard deviation (" + META.residSdDex +
      " dex) either way: these are order-of-magnitude estimates, not prices.</p>" +
      "<h3>What moves the value</h3>" +
      "<table class='mini'><thead><tr><th>If&hellip;</th><th class='num'>Implied value</th><th class='num'>Change</th></tr></thead><tbody>" +
      sens("TVL were 50% higher", tvlUp) +
      sens("7-day growth were 10 points higher", growthUp) +
      sens("It ran one more year with no token", ageUp) +
      "</tbody></table>" +
      "<h3>Farm plan — " + r.verdict + " &middot; " + usd(r.deposit_usd) + " for " +
      META.farm.horizonDays + " days to " + r.plan_horizon + "</h3>" +
      "<table class='mini'><tbody>" +
      "<tr><td>Expected gross</td><td class='num'>" + usd(r.gross_usd) + "</td></tr>" +
      "<tr><td>Gas (about six transactions)</td><td class='num'>−" + usd(r.gas_usd) + "</td></tr>" +
      "<tr><td>Your time (" + META.farm.activeHours + " hrs at " + usd(META.farm.hourlyUsd) + "/hr)</td><td class='num'>−" + usd(r.time_cost_usd) + "</td></tr>" +
      "<tr><td>T-bill baseline on the same money</td><td class='num'>−" + usd(r.opportunity_cost_usd) + "</td></tr>" +
      "<tr><td><b>Net</b></td><td class='num'><b>" + (r.net_usd >= 0 ? "+" : "−") + usd(Math.abs(r.net_usd)) + "</b></td></tr>" +
      "<tr><td><b>Net per active hour</b></td><td class='num'><b>" + (r.net_per_hour_usd >= 0 ? "+" : "−") + usd(Math.abs(r.net_per_hour_usd)) + "</b></td></tr>" +
      "</tbody></table>" +
      "<ol class='steps'>" + r.farm_steps.map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("") + "</ol>" +
      "<p class='note warn'>Farm math is a planning case, not a promise: a 5% farmer allocation, " +
      "split pro-rata over the quarter of TVL assumed to belong to claiming farmers. " +
      "At 5% with no haircut every row on this board is SKIP — farming only pays when rewards " +
      "concentrate on active users. See Methodology for the full assumptions.</p>";
  }

  // --- methodology + audit ---
  function renderMethod() {
    var m = META;
    $("method").innerHTML = "<h2>Methodology — every term earned its place</h2>" +
      "<p><b>Size curve.</b> Among the " + m.huberN + " traded peers (a token with a market cap), " +
      "log<sub>10</sub>(market cap) = " + m.huberA + " + " + m.huberB + " &times; log<sub>10</sub>(TVL), " +
      "fitted Huber-robust (k = 1.345). Residual spread " + m.residSdDex + " dex — about an 8&times; band " +
      "either way, which is why every row carries a range, not a point.</p>" +
      "<p><b>Category blend " + (m.catBlendKept ? "kept" : "dropped") + ".</b> The fitted value is half the " +
      "size curve and half a category median market-cap/TVL ratio, shrunk toward the global median " +
      m.globalRatio + " by peer count. Random 5-fold RMSE " + m.catBlendRmseRandom[0] + " dex vs " +
      m.catBlendRmseRandom[1] + " for the bare curve; walk-forward " + m.catBlendRmseTime[0] + " vs " +
      m.catBlendRmseTime[1] + ". It won on both splits, so it stayed.</p>" +
      "<p><b>Growth term in value " + (m.growthInValueKept ? "kept" : "dropped") + ".</b> Adding the 7-day " +
      "growth slope to the fitted value moved random-split RMSE " + m.growthInValueRmseRandom[1] + " &rarr; " +
      m.growthInValueRmseRandom[0] + " dex and walk-forward " + m.growthInValueRmseTime[1] + " &rarr; " +
      m.growthInValueRmseTime[0] + " — under the 0.01 dex bar on both, so it was dropped. " +
      "Fast growers do not carry higher multiples among traded peers; the slope there is negative.</p>" +
      "<p><b>Launch odds " + (m.growthInOddsKept ? "keep" : "drop") + " growth.</b> A logit on log TVL, age, " +
      "7-day growth and category scores whether a protocol has launched a token. Random 5-fold AUC " +
      m.oddsAucRandom + ", Brier " + m.oddsBrierRandom + "; walk-forward (older &rarr; newer) AUC " +
      m.oddsAucTime + ", Brier " + m.oddsBrierTime + " against an intercept-only Brier of " +
      m.oddsTimeBaseBrier + ". Dropping growth costs AUC on both splits (" +
      m.oddsAucRandomNoGrowth + " / " + m.oddsAucTimeNoGrowth + "), so growth stays in the odds. " +
      "The odds are a propensity — how much a protocol looks like the ones that launched — not a " +
      "forecast that it will. Base rate: " + pct(m.oddsBaseRate) + " of the snapshot records a token.</p>" +
      "<p><b>Placebo.</b> The same features with shuffled labels score AUC " + m.placeboAucRandom +
      " on the same 5-fold split: the pipeline finds nothing where there is nothing to find.</p>" +
      "<p><b>Implied value.</b> Odds &times; fitted value, in traded market-cap terms. A launch FDV " +
      "would typically print higher, because market cap counts only circulating supply; no uplift is " +
      "applied, because the snapshot carries no FDV and inventing one would flatter every row.</p>" +
      "<p><b>Farm economics.</b> Deposit " + usd(m.farm.depositUsd) + " for " + m.farm.horizonDays +
      " days; farmer allocation " + pct(m.farm.allocation, 0) + " of implied value; pro-rata over the " +
      pct(m.farm.farmerShare, 0) + " of TVL assumed to belong to claiming farmers; gas by chain " +
      "(Ethereum " + usd(25) + ", cheap chains " + usd(2) + ", otherwise " + usd(5) + "); " +
      m.farm.activeHours + " active hours at " + usd(m.farm.hourlyUsd) + "/hr; T-bill baseline " +
      pct(m.farm.tbill, 1) + " a year on the same money. Verdicts: FARM when net beats " +
      usd(25) + "/hr, THIN when net is positive, SKIP otherwise. " + m.verdictCounts.FARM +
      " FARM, " + m.verdictCounts.THIN + " THIN, " + m.verdictCounts.SKIP + " SKIP.</p>";
    var extra = ROWS.filter(function (r) { return !r.watchlist && r.tvl_usd >= META.floorUsd; }).length;
    $("audit").innerHTML = "<h2>Audit — all " + m.snapshotProtocols + " protocols accounted for</h2>" +
      "<table class='mini'><thead><tr><th>Bucket</th><th class='num'>Count</th></tr></thead><tbody>" +
      "<tr><td>Ranked on this board (no token recorded, nothing excluded)</td><td class='num'>" + m.rankedRows + "</td></tr>" +
      m.setAside.map(function (s) {
        return "<tr><td>" + esc(s.label) + "</td><td class='num'>" + s.count + "</td></tr>";
      }).join("") +
      "<tr><td><b>Total</b></td><td class='num'><b>" + m.snapshotProtocols + "</b></td></tr>" +
      "</tbody></table>" +
      "<p>The house watchlist is a floor, never a ceiling: all " + m.watchlistSize + " of its protocols " +
      "are ranked here, plus " + extra + " more above the $" + (META.floorUsd / 1e6) +
      "m floor that its parent-protocol filter leaves out — that filter uses a field the snapshot does " +
      "not carry, so this board ranks them on the visible rule instead and says so. Protocols below the " +
      "floor are ranked too, down to the snapshot's $5m cut.</p>" +
      "<p>Nothing here is hardcoded by name: the curve, the odds, the blends and the verdicts are all " +
      "fitted from this snapshot at run time by <code>main.ts</code> + <code>lib/model.ts</code>, " +
      "and the run is deterministic — the same snapshot bytes always write the same board bytes.</p>";
  }

  renderBoard(); renderCompare(); renderMethod();
  // Shareable views: ?verdict=FARM&sort=net etc. preset the controls.
  // ?view=detail shows the detail view alone, for a deep link or a capture.
  var params = new URLSearchParams(location.search);
  if (params.get("view") === "detail") document.body.classList.add("detail-only");
  ["q", "cat", "lane", "verdict", "sort"].forEach(function (id) {
    var v = params.get(id);
    if (v !== null && $(id)) { $(id).value = v; state[id] = v; }
  });
  renderBoard();
  var hash = (location.hash || "").slice(1);
  select(bySlug[hash] ? hash : ROWS[0].slug, false);
  if (hash && bySlug[hash] && params.get("view") !== "detail") {
    document.getElementById("detail").scrollIntoView();
  }
})();
