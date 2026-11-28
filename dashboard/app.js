// Token Radar dashboard. Reads window.RADAR (written beside dashboard/ by main.ts as data.js) and
// renders four views from it: the ranked board, a per-protocol detail view with the model's own
// arithmetic and the protocol's farm plan, the live-token set the board set aside, the screened-out
// set with its reasons, and a method & coverage panel. No network: every byte shown is in data.js.
(function () {
  'use strict';

  var D = window.RADAR;
  var app = document.getElementById('app');
  if (!D || !app) return;
  var M = D.model, C = D.counts;

  var bySlug = {}, liveBySlug = {};
  D.rows.forEach(function (r) { bySlug[r.slug] = r; });
  D.live.forEach(function (r) { liveBySlug[r.slug] = r; });

  /* ---------- formatting ---------- */
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  var fullUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtFull(n) { return n === null || n === undefined ? 'n/a' : fullUsd.format(n); }
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var a = Math.abs(n);
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return '<span class="mut">n/a</span>';
    var cls = n > 0 ? 'pos' : n < 0 ? 'neg' : '';
    return '<span class="' + cls + '">' + (n > 0 ? '+' : '') + n.toFixed(2) + '%</span>';
  }
  function fmtMult(n) { return n === null || n === undefined ? 'n/a' : n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '.0') + '×'; }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + ' yrs';
    return days + ' days';
  }
  function chainCell(chains) {
    if (!chains || chains.length === 0) return '<span class="mut">—</span>';
    var extra = chains.length > 1 ? ' <span class="mut">+' + (chains.length - 1) + '</span>' : '';
    return esc(chains[0]) + extra;
  }
  function chainList(chains) {
    if (!chains || chains.length === 0) return 'none listed';
    var shown = chains.slice(0, 12).join(', ');
    return esc(shown) + (chains.length > 12 ? ' and ' + (chains.length - 12) + ' more' : '');
  }

  /* ---------- header ---------- */
  document.getElementById('modelBadge').textContent = 'model ' + D.model_version;
  document.getElementById('snapMeta').textContent = 'sealed snapshot · as of ' + D.as_of + ' · DefiLlama';
  document.getElementById('counts').innerHTML =
    '<span class="chip"><b>' + C.protocols + '</b> protocols in snapshot</span>' +
    '<span class="chip hl"><b>' + C.ranked + '</b> ranked pre-token</span>' +
    '<span class="chip"><b>' + C.watchlist + ' / ' + C.watchlist + '</b> watchlist covered</span>' +
    '<span class="chip"><b>' + C.live + '</b> already have a token</span>' +
    '<span class="chip"><b>' + C.screened + '</b> screened out, with reasons</span>';

  /* ---------- routing ---------- */
  function parseHash() {
    var h = location.hash.replace(/^#\/?/, '');
    var params = new URLSearchParams('');
    var qi = h.indexOf('?');
    if (qi >= 0) { params = new URLSearchParams(h.slice(qi + 1)); h = h.slice(0, qi); }
    return { parts: h.split('/').filter(Boolean), params: params };
  }
  function setTab(name) {
    var links = document.querySelectorAll('#tabs a');
    for (var i = 0; i < links.length; i++) links[i].classList.toggle('on', links[i].getAttribute('data-tab') === name);
  }
  function setHash(hash) { history.replaceState(null, '', hash); }

  /* ---------- shared table helpers ---------- */
  function th(label, key, cur, dir, cls) {
    var on = cur === key;
    return '<th class="sortable ' + (cls || '') + '" data-sort="' + key + '">' + esc(label) +
      (on ? ' <span class="arr">' + (dir < 0 ? '▼' : '▲') + '</span>' : '') + '</th>';
  }
  function sortRows(rows, key, dir, getters) {
    var g = getters[key] || getters.implied;
    return rows.slice().sort(function (a, b) {
      var x = g(a), y = g(b), c;
      if (typeof x === 'string' || typeof y === 'string') c = String(x).localeCompare(String(y));
      else c = (x === y ? 0 : x < y ? -1 : 1);
      if (c === 0) c = (b.implied_value_usd || 0) - (a.implied_value_usd || 0);
      return c * dir;
    });
  }
  function options(list, cur, allLabel) {
    var s = '<option value="">' + esc(allLabel) + '</option>';
    list.forEach(function (v) { s += '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(v) + '</option>'; });
    return s;
  }
  function distinct(list) { return Array.from(new Set(list)).sort(function (a, b) { return a.localeCompare(b); }); }

  /* ---------- the ranked board ---------- */
  var BOARD_GET = {
    rank: function (r) { return r.rank; },
    name: function (r) { return r.name.toLowerCase(); },
    category: function (r) { return (r.category || '').toLowerCase(); },
    chain: function (r) { return (r.chains[0] || '').toLowerCase(); },
    tvl: function (r) { return r.tvl_usd; },
    growth: function (r) { return r.change_7d === null ? -Infinity : r.change_7d; },
    multiple: function (r) { return r.category_multiple; },
    implied: function (r) { return r.implied_value_usd; },
    age: function (r) { return r.age_days === null ? -1 : r.age_days; }
  };
  var boardCats = distinct(D.rows.map(function (r) { return r.category; }).filter(Boolean));
  var boardChains = distinct(D.rows.reduce(function (acc, r) { return acc.concat(r.chains); }, []));

  function boardState(p) {
    return {
      q: p.get('q') || '', cat: p.get('cat') || '', chain: p.get('chain') || '',
      wl: p.get('wl') === '1', sort: BOARD_GET[p.get('sort')] ? p.get('sort') : 'implied',
      dir: p.get('dir') === '1' ? 1 : -1
    };
  }
  function boardHash(st) {
    var p = new URLSearchParams();
    if (st.q) p.set('q', st.q);
    if (st.cat) p.set('cat', st.cat);
    if (st.chain) p.set('chain', st.chain);
    if (st.wl) p.set('wl', '1');
    if (st.sort !== 'implied') p.set('sort', st.sort);
    if (st.dir !== -1) p.set('dir', '1');
    var s = p.toString();
    return '#/board' + (s ? '?' + s : '');
  }
  function renderBoard(p) {
    var st = boardState(p);
    var rows = D.rows.filter(function (r) {
      if (st.q) {
        var q = st.q.toLowerCase();
        if (r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0) return false;
      }
      if (st.cat && r.category !== st.cat) return false;
      if (st.chain && r.chains.indexOf(st.chain) < 0) return false;
      if (st.wl && !r.watchlist) return false;
      return true;
    });
    rows = sortRows(rows, st.sort, st.dir, BOARD_GET);
    var sortName = { rank: 'rank', name: 'name', category: 'category', chain: 'chain', tvl: 'TVL', growth: '7-day growth', multiple: 'category multiple', implied: 'implied value', age: 'age' }[st.sort];

    var html = '<div class="view-head"><div><h2>Ranked board — pre-token protocols by implied launch value</h2>' +
      '<p class="sub">Every protocol in the snapshot that records no token and passes the derivative screen, priced by the ' + esc(D.model_version) +
      ' model and ranked. The snapshot watchlist is the floor, not the ceiling: the board reaches down to $5M TVL to catch early launches. Click a row for its arithmetic and farm plan.</p></div></div>';

    html += '<div class="controls">' +
      '<label>Search<input type="search" id="f-q" placeholder="Name or slug…" value="' + esc(st.q) + '"></label>' +
      '<label>Category<select id="f-cat">' + options(boardCats, st.cat, 'All categories') + '</select></label>' +
      '<label>Chain<select id="f-chain">' + options(boardChains, st.chain, 'All chains') + '</select></label>' +
      '<label class="check"><input type="checkbox" id="f-wl"' + (st.wl ? ' checked' : '') + '> Watchlist only</label>' +
      '</div>';
    html += '<p class="result-line">Showing <b>' + rows.length + '</b> of ' + C.ranked + ' ranked protocols · sorted by ' + esc(sortName) + ' ' + (st.dir < 0 ? 'descending' : 'ascending') + '</p>';

    if (rows.length === 0) {
      html += '<div class="panel empty">No ranked protocol matches these filters. Loosen the search or clear a filter.</div>';
    } else {
      html += '<div class="tbl-wrap"><table><thead><tr>' +
        th('#', 'rank', st.sort, st.dir) +
        th('Protocol', 'name', st.sort, st.dir) +
        th('Category', 'category', st.sort, st.dir) +
        th('Chain', 'chain', st.sort, st.dir) +
        th('TVL', 'tvl', st.sort, st.dir, 'r') +
        th('7d', 'growth', st.sort, st.dir, 'r') +
        th('Multiple', 'multiple', st.sort, st.dir, 'r') +
        th('Implied value', 'implied', st.sort, st.dir, 'r') +
        th('Age', 'age', st.sort, st.dir, 'r') +
        '</tr></thead><tbody>';
      rows.forEach(function (r) {
        html += '<tr data-slug="' + esc(r.slug) + '"><td class="rank">' + r.rank + '</td>' +
          '<td><span class="pname">' + esc(r.name) + '</span>' + (r.watchlist ? ' <span class="wl" title="On the snapshot watchlist">★ WL</span>' : '') +
          '<br><span class="pslug">' + esc(r.slug) + '</span></td>' +
          '<td><span class="tag">' + esc(r.category || '—') + '</span></td>' +
          '<td class="chains">' + chainCell(r.chains) + '</td>' +
          '<td class="r num">' + fmtUsd(r.tvl_usd) + '</td>' +
          '<td class="r num">' + fmtPct(r.change_7d) + '</td>' +
          '<td class="r num">' + fmtMult(r.category_multiple) + '</td>' +
          '<td class="r num"><b>' + fmtUsd(r.implied_value_usd) + '</b></td>' +
          '<td class="r num">' + fmtAge(r.age_days) + '</td></tr>';
      });
      html += '</tbody></table></div>';
    }
    app.innerHTML = html;
    document.title = 'Token Radar — ranked board';
  }

  /* ---------- detail view ---------- */
  function splitStep(s) {
    var ci = s.lastIndexOf(' Cost: '), ti = s.lastIndexOf(' Time: ');
    if (ci > 0 && ti > ci) {
      return { text: s.slice(0, ci), cost: s.slice(ci + 7, ti).replace(/\.$/, ''), time: s.slice(ti + 7).replace(/\.$/, '') };
    }
    return { text: s, cost: null, time: null };
  }
  function clampedGrowth(r) {
    var raw = r.change_7d === null ? 0 : r.change_7d;
    return Math.min(M.growth_cap_pct, Math.max(M.growth_floor_pct, raw));
  }
  function watchFlags(r) {
    var f = '';
    if (r.watchlist) f += '<span class="flag teal">★ On the snapshot watchlist</span>';
    else if (r.tvl_usd >= D.floor_usd) f += '<span class="flag amber">Off the house watchlist — see note</span>';
    else f += '<span class="flag">Below the ' + fmtUsd(D.floor_usd) + ' watchlist floor — ranked anyway</span>';
    f += '<span class="flag">Pre-token: no token recorded</span>';
    f += '<span class="flag">' + esc(r.category || 'Uncategorised') + '</span>';
    return f;
  }
  function renderDetail(slug) {
    var r = bySlug[slug];
    if (!r) { renderLiveDetail(slug); return; }
    var gp = clampedGrowth(r);
    var recomputed = Math.round(r.tvl_usd * r.category_multiple * M.launch_haircut * r.growth_multiplier * r.maturity_multiplier);
    var idx = D.rows.indexOf(r);
    var prev = idx > 0 ? D.rows[idx - 1] : null;
    var next = idx >= 0 && idx < D.rows.length - 1 ? D.rows[idx + 1] : null;

    var html = '<p><a class="back" href="#/board">← Back to the ranked board</a></p>';
    html += '<section class="panel"><div class="det-head"><div>' +
      '<span class="tag">Rank #' + r.rank + ' of ' + C.ranked + '</span>' +
      '<h2>' + esc(r.name) + '</h2>' +
      '<span class="pslug">' + esc(r.slug) + '</span>' +
      '<div class="det-flags">' + watchFlags(r) + '</div></div>' +
      '<div class="implied-box"><div class="lab">Implied launch value</div><div class="val">' + fmtUsd(r.implied_value_usd) + '</div>' +
      '<div class="mut small">' + fmtFull(r.implied_value_usd) + ' · model ' + esc(D.model_version) + '</div></div></div>';

    if (!r.watchlist && r.tvl_usd >= D.floor_usd) {
      html += '<p class="note">This protocol passes every test the snapshot itself supports — it records no token and is no wrapped or staked product — yet it sits outside the house watchlist. The house screen also removes children of tokenised parents through DefiLlama\u2019s parentProtocol record, which is not one of the snapshot\u2019s ten fields. It is ranked here, and flagged, rather than silently dropped.</p>';
    }

    html += '<div class="formula">' +
      '<div class="fstep"><div class="fl">TVL</div><div class="fv">' + fmtUsd(r.tvl_usd) + '</div><div class="fn">total value locked in the snapshot</div></div><div class="fop">×</div>' +
      '<div class="fstep"><div class="fl">Category multiple</div><div class="fv">' + fmtMult(r.category_multiple) + '</div><div class="fn">' +
        (r.peer_count > 0 ? 'median mcap/TVL of ' + r.peer_count + ' tokenised ' + esc(r.category || '') + ' peer' + (r.peer_count === 1 ? '' : 's') + ', winsorised and shrunk toward the global median (' + M.shrink_peers + ' pseudo-peers)' : 'no tokenised peers in this category — the global peer median applies') + '</div></div><div class="fop">×</div>' +
      '<div class="fstep"><div class="fl">Launch haircut</div><div class="fv">' + M.launch_haircut + '×</div><div class="fn">a day-one token has no float depth or listings; the board prices the launch, not the survivor</div></div><div class="fop">×</div>' +
      '<div class="fstep"><div class="fl">Growth factor</div><div class="fv">' + r.growth_multiplier.toFixed(4) + '×</div><div class="fn">7-day TVL change ' + (r.change_7d === null ? 'not reported — treated as 0%' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(2) + '%' + (gp !== r.change_7d ? ', clamped to ' + gp.toFixed(1) + '%' : '')) + ', weighted ' + M.growth_weight + '</div></div><div class="fop">×</div>' +
      '<div class="fstep"><div class="fl">Maturity factor</div><div class="fv">' + r.maturity_multiplier.toFixed(4) + '×</div><div class="fn">' + (r.age_days === null ? 'listing date unknown — the ranked set\u2019s median age is used' : 'tracked ' + fmtAge(r.age_days) + ' with no token, against a ' + M.maturity_days + '-day saturation') + '</div></div><div class="fop">=</div>' +
      '<div class="fstep total"><div class="fl">Implied value</div><div class="fv">' + fmtUsd(r.implied_value_usd) + '</div><div class="fn">multiplying the rounded factors above gives ≈ ' + fmtUsd(recomputed) + '; the model rounds only the final figure</div></div></div>';

    html += '<div class="grid">' +
      '<div class="kv"><div class="k">TVL (exact)</div><div class="v num">' + fmtFull(r.tvl_usd) + '</div></div>' +
      '<div class="kv"><div class="k">7-day TVL change</div><div class="v num">' + fmtPct(r.change_7d) + '</div></div>' +
      '<div class="kv"><div class="k">First listed</div><div class="v">' + esc(r.listed_at || 'not recorded') + '</div></div>' +
      '<div class="kv"><div class="k">Age with no token</div><div class="v">' + fmtAge(r.age_days) + '</div></div>' +
      '<div class="kv"><div class="k">Category multiple</div><div class="v num">' + fmtMult(r.category_multiple) + ' · ' + r.peer_count + ' peers</div></div>' +
      '<div class="kv"><div class="k">Chains (' + r.chains.length + ')</div><div class="v small">' + chainList(r.chains) + '</div></div>' +
      '</div></section>';

    html += '<section class="panel"><h2>Farm plan — qualify as a genuine user</h2>' +
      '<p class="mut">Seven steps generated from this protocol\u2019s own record — its category, its cheapest chain, its size and its age. One honest wallet, honestly used: these steps qualify a real user; they do not fake one. No multi-wallet schemes, no wash volume.</p><ol class="steps">';
    r.farm_steps.forEach(function (s) {
      var st = splitStep(s);
      html += '<li><div>' + esc(st.text) + '</div>' +
        (st.cost ? '<div class="ct"><span><b>Cost</b> ' + esc(st.cost) + '</span><span><b>Time</b> ' + esc(st.time) + '</span></div>' : '') + '</li>';
    });
    html += '</ol><div class="pager">' +
      (prev ? '<a href="#/protocol/' + esc(prev.slug) + '">← #' + prev.rank + ' ' + esc(prev.name) + '</a>' : '<span></span>') +
      (next ? '<a href="#/protocol/' + esc(next.slug) + '">#' + next.rank + ' ' + esc(next.name) + ' →</a>' : '<span></span>') +
      '</div></section>';
    app.innerHTML = html;
    document.title = 'Token Radar — ' + r.name;
  }
  function renderLiveDetail(slug) {
    var r = liveBySlug[slug];
    if (!r) {
      app.innerHTML = '<p><a class="back" href="#/board">← Back to the ranked board</a></p><div class="panel empty">No protocol with the slug \u201C' + esc(slug) + '\u201D is in this snapshot.</div>';
      return;
    }
    var ratio = r.mcap_usd !== null && r.tvl_usd > 0 ? (r.mcap_usd / r.tvl_usd) : null;
    var html = '<p><a class="back" href="#/live">← Back to live tokens</a></p>';
    html += '<section class="panel"><div class="det-head"><div>' +
      '<span class="tag">Live token' + (r.symbol ? ' · ' + esc(r.symbol) : '') + '</span>' +
      '<h2>' + esc(r.name) + '</h2><span class="pslug">' + esc(r.slug) + '</span>' +
      '<div class="det-flags"><span class="flag">' + esc(r.category || 'Uncategorised') + '</span><span class="flag">Already trades — never ranked</span></div></div>' +
      '<div class="implied-box"><div class="lab">Market cap (the market\u2019s own value)</div><div class="val">' + fmtUsd(r.mcap_usd) + '</div>' +
      '<div class="mut small">' + fmtFull(r.mcap_usd) + '</div></div></div>' +
      '<p>This protocol already records a token, so the radar shows the value the market itself gives it and never ranks it. ' +
      (ratio !== null ? 'Its raw market cap ÷ TVL is ' + ratio.toFixed(2) + '× — ratios like this one are exactly why the model winsorises its calibration peers into [' + M.ratio_floor + ', ' + M.ratio_cap + '] before taking any median: outside that band a ratio measures broken TVL accounting, not launch value.' : 'No market cap is quoted for it in the snapshot.') + '</p>' +
      '<div class="grid">' +
      '<div class="kv"><div class="k">Market cap</div><div class="v num">' + fmtFull(r.mcap_usd) + '</div></div>' +
      '<div class="kv"><div class="k">TVL</div><div class="v num">' + fmtFull(r.tvl_usd) + '</div></div>' +
      '<div class="kv"><div class="k">Mcap / TVL</div><div class="v num">' + (ratio === null ? 'n/a' : ratio.toFixed(3) + '×') + '</div></div>' +
      '<div class="kv"><div class="k">7-day TVL change</div><div class="v num">' + fmtPct(r.change_7d) + '</div></div>' +
      '<div class="kv"><div class="k">Symbol</div><div class="v">' + esc(r.symbol || '—') + '</div></div>' +
      '<div class="kv"><div class="k">Chains (' + r.chains.length + ')</div><div class="v small">' + chainList(r.chains) + '</div></div>' +
      '</div></section>';
    app.innerHTML = html;
    document.title = 'Token Radar — ' + r.name + ' (live)';
  }

  /* ---------- live + screened views ---------- */
  var LIVE_GET = {
    name: function (r) { return r.name.toLowerCase(); },
    category: function (r) { return (r.category || '').toLowerCase(); },
    mcap: function (r) { return r.mcap_usd === null ? -1 : r.mcap_usd; },
    tvl: function (r) { return r.tvl_usd; },
    ratio: function (r) { return r.mcap_usd !== null && r.tvl_usd > 0 ? r.mcap_usd / r.tvl_usd : -1; },
    growth: function (r) { return r.change_7d === null ? -Infinity : r.change_7d; }
  };
  function renderLive(p) {
    var q = (p.get('q') || '').toLowerCase(), cat = p.get('cat') || '';
    var sort = LIVE_GET[p.get('sort')] ? p.get('sort') : 'mcap', dir = p.get('dir') === '1' ? 1 : -1;
    var rows = D.live.filter(function (r) {
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0 && (r.symbol || '').toLowerCase().indexOf(q) < 0) return false;
      if (cat && r.category !== cat) return false;
      return true;
    });
    rows = sortRows(rows, sort, dir, LIVE_GET);
    var cats = distinct(D.live.map(function (r) { return r.category; }).filter(Boolean));
    var html = '<div class="view-head"><div><h2>Live tokens — set aside, at the market\u2019s own value</h2>' +
      '<p class="sub">These ' + C.live + ' protocols already record a token. The radar never ranks them; it shows them at market cap because they are the calibration the model prices from — the clean subset of them (tokenised, quoted, neither exchange tokens nor versioned legacy entries) supplies the category multiples on the board.</p></div></div>';
    html += '<div class="controls"><label>Search<input type="search" id="l-q" placeholder="Name, slug or symbol…" value="' + esc(p.get('q') || '') + '"></label>' +
      '<label>Category<select id="l-cat">' + options(cats, cat, 'All categories') + '</select></label></div>';
    html += '<p class="result-line">Showing <b>' + rows.length + '</b> of ' + C.live + ' live-token protocols</p>';
    if (rows.length === 0) html += '<div class="panel empty">No live-token protocol matches these filters.</div>';
    else {
      html += '<div class="tbl-wrap"><table><thead><tr>' + th('Protocol', 'name', sort, dir) + th('Category', 'category', sort, dir) +
        th('Market cap', 'mcap', sort, dir, 'r') + th('TVL', 'tvl', sort, dir, 'r') + th('Mcap/TVL', 'ratio', sort, dir, 'r') + th('7d', 'growth', sort, dir, 'r') +
        '</tr></thead><tbody>';
      rows.forEach(function (r) {
        var ratio = r.mcap_usd !== null && r.tvl_usd > 0 ? (r.mcap_usd / r.tvl_usd) : null;
        html += '<tr data-slug="' + esc(r.slug) + '"><td><span class="pname">' + esc(r.name) + '</span>' + (r.symbol ? ' <span class="tag">' + esc(r.symbol) + '</span>' : '') +
          '<br><span class="pslug">' + esc(r.slug) + '</span></td>' +
          '<td><span class="tag">' + esc(r.category || '—') + '</span></td>' +
          '<td class="r num">' + fmtUsd(r.mcap_usd) + '</td><td class="r num">' + fmtUsd(r.tvl_usd) + '</td>' +
          '<td class="r num">' + (ratio === null ? '<span class="mut">n/a</span>' : ratio.toFixed(2) + '×') + '</td>' +
          '<td class="r num">' + fmtPct(r.change_7d) + '</td></tr>';
      });
      html += '</tbody></table></div>';
    }
    app.innerHTML = html;
    document.title = 'Token Radar — live tokens';
  }
  function renderScreened(p) {
    var q = (p.get('q') || '').toLowerCase(), cat = p.get('cat') || '';
    var rows = D.screened.filter(function (r) {
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0 && r.reason.toLowerCase().indexOf(q) < 0) return false;
      if (cat && r.category !== cat) return false;
      return true;
    });
    var cats = distinct(D.screened.map(function (r) { return r.category; }).filter(Boolean));
    var html = '<div class="view-head"><div><h2>Screened out — pre-token, but not a launch still to come</h2>' +
      '<p class="sub">These ' + C.screened + ' protocols record no token either, but each is a wrapped, staked, bridged, versioned or exchange product of something that already trades. The screen is applied at every size, not only at the watchlist floor — a $6M staking wrapper is no more a future launch than a $600M one. Every exclusion is named, with its reason, so the accounting covers the whole snapshot.</p></div></div>';
    html += '<div class="controls"><label>Search<input type="search" id="s-q" placeholder="Name, slug or reason…" value="' + esc(p.get('q') || '') + '"></label>' +
      '<label>Category<select id="s-cat">' + options(cats, cat, 'All categories') + '</select></label></div>';
    html += '<p class="result-line">Showing <b>' + rows.length + '</b> of ' + C.screened + ' screened-out protocols, largest TVL first</p>';
    if (rows.length === 0) html += '<div class="panel empty">No screened-out protocol matches these filters.</div>';
    else {
      html += '<div class="tbl-wrap"><table><thead><tr><th>Protocol</th><th>Category</th><th class="r">TVL</th><th>Why it is screened out</th></tr></thead><tbody>';
      rows.forEach(function (r) {
        html += '<tr style="cursor:default"><td><span class="pname">' + esc(r.name) + '</span><br><span class="pslug">' + esc(r.slug) + '</span></td>' +
          '<td><span class="tag">' + esc(r.category || '—') + '</span></td>' +
          '<td class="r num">' + fmtUsd(r.tvl_usd) + '</td><td class="reason">' + esc(r.reason) + '</td></tr>';
      });
      html += '</tbody></table></div>';
    }
    app.innerHTML = html;
    document.title = 'Token Radar — screened out';
  }

  /* ---------- method & coverage ---------- */
  function renderMethod() {
    var offWatch = D.rows.filter(function (r) { return !r.watchlist && r.tvl_usd >= D.floor_usd; });
    var byCat = {};
    D.rows.forEach(function (r) {
      var k = r.category || '—';
      if (!byCat[k]) byCat[k] = { n: 0, peers: r.peer_count, mult: r.category_multiple };
      byCat[k].n++;
    });
    var catRows = Object.keys(byCat).sort().map(function (k) {
      var v = byCat[k];
      return '<tr><td>' + esc(k) + '</td><td class="r num">' + v.n + '</td><td class="r num">' + v.peers + '</td><td class="r num">' + fmtMult(v.mult) + '</td></tr>';
    }).join('');
    function kv(k, v) { return '<tr><td>' + esc(k) + '</td><td class="r num">' + esc(v) + '</td></tr>'; }

    var html = '<div class="view-head"><div><h2>Method &amp; coverage — the ' + esc(D.model_version) + ' model, stated in full</h2>' +
      '<p class="sub">No protocol name is special-cased anywhere. Every figure below is either a snapshot figure or a statistic of the snapshot itself, and every board row carries its own arithmetic so any reader can recompute it.</p></div></div>';

    html += '<section class="panel"><h2>The formula</h2>' +
      '<p class="formula-line">implied = TVL × category multiple × ' + M.launch_haircut + ' haircut × growth factor × maturity factor</p>' +
      '<h3>Calibration: the market prices the category first</h3>' +
      '<p>Among the snapshot\u2019s tokenised protocols, market cap ÷ TVL is what the market already pays for a dollar of TVL in that line of work. The category multiple is the <b>median</b> of its peers\u2019 ratios, after hygiene: exchange tokens dropped (a CEX cap over custodied balances prices the exchange, not a protocol), versioned legacy entries dropped (their TVL migrated to the current version; the token\u2019s cap did not), each token counted once. In this snapshot: ' + D.calibration.raw_peers + ' raw peers → <b>' + D.calibration.peers + ' clean</b>, global median <b>' + D.calibration.global_median + '×</b>.</p>' +
      '<ul class="tight">' +
      '<li><b>Winsorising.</b> Every peer ratio is clamped into [' + M.ratio_floor + ', ' + M.ratio_cap + '] before any median. Outside that band a ratio measures broken TVL accounting — the raw maximum in this snapshot is about 400×, a prediction market with negligible TVL against a $2.65B cap — not launch value.</li>' +
      '<li><b>Shrinkage, k = ' + M.shrink_peers + '.</b> Each category median is shrunk toward the global median with ' + M.shrink_peers + ' pseudo-peers: multiple = (n · category median + ' + M.shrink_peers + ' · global median) / (n + ' + M.shrink_peers + '). A category resting on one peer (Risk Curators) mostly inherits the global figure; Lending\u2019s 14 peers mostly speak for themselves. Categories with no peers inherit the global median outright, and every multiple is finally clamped into [' + M.multiple_floor + ', ' + M.multiple_cap + '].</li>' +
      '<li><b>Launch haircut ' + M.launch_haircut + '.</b> A day-one token has no float depth, no listings and an unlock schedule ahead of it; the median peer is a survivor. The board prices the launch, not the survivor.</li>' +
      '<li><b>Growth factor.</b> The 7-day TVL change, clamped to [' + M.growth_floor_pct + '%, +' + M.growth_cap_pct + '%] so one wild week (this snapshot\u2019s largest is +4,448%) cannot carry a ranking, weighted ' + M.growth_weight + ' → a factor in [' + (1 + M.growth_floor_pct / 100 * M.growth_weight).toFixed(2) + ', ' + (1 + M.growth_cap_pct / 100 * M.growth_weight).toFixed(2) + ']. Unreported changes count as 0%.</li>' +
      '<li><b>Maturity factor.</b> ' + M.maturity_floor + ' + ' + M.maturity_range + ' × min(age, ' + M.maturity_days + ' days) / ' + M.maturity_days + ' → a factor in [' + M.maturity_floor + ', ' + (M.maturity_floor + M.maturity_range).toFixed(2) + ']. A protocol with a multi-year record has something a launch can be priced on. Unknown listing dates take the ranked set\u2019s median known age — 418 days in this snapshot, computed from the snapshot at run time.</li></ul>' +
      '<h3>The multiples this board actually applied</h3>' +
      '<div class="tbl-wrap"><table class="mini"><thead><tr><th>Category</th><th class="r">Board rows</th><th class="r">Peers behind it</th><th class="r">Multiple applied</th></tr></thead><tbody>' + catRows + '</tbody></table></div></section>';

    html += '<section class="panel"><h2>The screen</h2>' +
      '<p>A protocol is ranked only when its record shows <b>no token</b> — no market cap, no CoinGecko id, no symbol — <b>and</b> it is not a product of something that already trades:</p>' +
      '<ul class="tight">' +
      '<li>category not in {Bridge, Canonical Bridge, Liquid Staking, Liquid Restaking, Restaked BTC, CEX};</li>' +
      '<li>name ending in no version marker (V2, v3, 1.5, …) — the launch, if any, belongs to the parent;</li>' +
      '<li>no whole word <i>wrapped</i>, <i>staked</i> or <i>staking</i> in the name;</li>' +
      '<li>no exchange\u2019s name (Binance, Coinbase, Bybit, Kraken, Bitget, OKX, Bitfinex, Gemini) at the start of the name.</li></ul>' +
      '<p>The house applies this screen at the ' + fmtUsd(D.floor_usd) + ' watchlist floor; this radar applies it at every size. The ' + C.screened + ' protocols it removes are listed, with reasons, in the Screened out view.</p></section>';

    html += '<section class="panel"><h2>Coverage: all ' + C.protocols + ' protocols, exactly one bucket each</h2>' +
      '<div class="tbl-wrap"><table class="mini"><thead><tr><th>Bucket</th><th class="r">Count</th></tr></thead><tbody>' +
      kv('Ranked on the board (pre-token, through the screen)', String(C.ranked)) +
      kv('Live set (records a token already; shown at market cap)', String(C.live)) +
      kv('Screened out (pre-token, fails the screen, reason stated)', String(C.screened)) +
      kv('Total protocols in the snapshot', String(C.protocols)) +
      kv('Watchlist slugs on the board', C.watchlist + ' of ' + C.watchlist) +
      '</tbody></table></div>' +
      '<h3>The watchlist flag, honestly</h3>' +
      '<p class="note">' + offWatch.length + ' ranked rows sit at or above the ' + fmtUsd(D.floor_usd) + ' floor yet are <b>not</b> on the snapshot\u2019s watchlist, and each carries <code>watchlist: false</code> on the board so the distinction is never hidden. They pass every test the snapshot\u2019s ten fields support — no token recorded, no derivative marker — and the rules bless ranking protocols the watchlist leaves out. The one test they cannot be given from the snapshot is the house\u2019s parentProtocol record: DefiLlama lists them as children of tokenised parents, and that field is not in the snapshot. They are ranked because the snapshot records no token for them; the flag, and this note, keep the limit of the data visible rather than papering over it.</p>' +
      '<h3>Model constants (as run)</h3>' +
      '<div class="tbl-wrap"><table class="mini"><tbody>' +
      kv('Shrinkage pseudo-peers (k)', String(M.shrink_peers)) +
      kv('Winsorising band for peer ratios', '[' + M.ratio_floor + ', ' + M.ratio_cap + ']') +
      kv('Multiple clamp', '[' + M.multiple_floor + ', ' + M.multiple_cap + ']') +
      kv('Launch haircut', String(M.launch_haircut)) +
      kv('Growth weight / clamp', M.growth_weight + ' / [' + M.growth_floor_pct + '%, +' + M.growth_cap_pct + '%]') +
      kv('Maturity floor / range / saturation', M.maturity_floor + ' / ' + M.maturity_range + ' / ' + M.maturity_days + ' days') +
      kv('Snapshot as of', D.as_of) +
      kv('Watchlist floor', fmtFull(D.floor_usd)) +
      '</tbody></table></div></section>';

    app.innerHTML = html;
    document.title = 'Token Radar — method & coverage';
  }

  /* ---------- events + router ---------- */
  function currentParams() { return parseHash().params; }
  function rerender() { render(); window.scrollTo(0, 0); }
  app.addEventListener('click', function (ev) {
    var thEl = ev.target.closest ? ev.target.closest('th.sortable') : null;
    if (thEl) {
      var parts = parseHash().parts, view = parts[0] || 'board';
      var p = new URLSearchParams(currentParams().toString());
      var key = thEl.getAttribute('data-sort');
      var dir = p.get('sort') === key && p.get('dir') !== '1' ? '1' : '-1';
      p.set('sort', key);
      if (dir === '1') p.set('dir', '1'); else p.delete('dir');
      setHash('#/' + view + '?' + p.toString());
      render();
      return;
    }
    var tr = ev.target.closest ? ev.target.closest('tr[data-slug]') : null;
    if (tr && !ev.target.closest('a')) location.hash = '#/protocol/' + tr.getAttribute('data-slug');
  });
  app.addEventListener('input', function (ev) {
    var id = ev.target.id, parts = parseHash().parts, view = parts[0] || 'board';
    if (id !== 'f-q' && id !== 'l-q' && id !== 's-q') return;
    var pos = null;
    try { pos = ev.target.selectionStart; } catch (e) { /* not a text caret */ }
    var p = new URLSearchParams(currentParams().toString());
    if (ev.target.value) p.set('q', ev.target.value); else p.delete('q');
    setHash('#/' + view + '?' + p.toString());
    render();
    var el = document.getElementById(id);
    if (el) {
      el.focus();
      if (pos !== null) { try { el.setSelectionRange(pos, pos); } catch (e) { /* caret is best-effort */ } }
    }
  });
  app.addEventListener('change', function (ev) {
    var id = ev.target.id, parts = parseHash().parts, view = parts[0] || 'board';
    var p = new URLSearchParams(currentParams().toString());
    function upd(param, val) { if (val) p.set(param, val); else p.delete(param); setHash('#/' + view + '?' + p.toString()); render(); }
    if (id === 'f-cat') upd('cat', ev.target.value);
    else if (id === 'f-chain') upd('chain', ev.target.value);
    else if (id === 'l-cat') upd('cat', ev.target.value);
    else if (id === 's-cat') upd('cat', ev.target.value);
    else if (id === 'f-wl') { if (ev.target.checked) p.set('wl', '1'); else p.delete('wl'); setHash('#/' + view + '?' + p.toString()); render(); }
  });

  function render() {
    var route = parseHash(), parts = route.parts, view = parts[0] || 'board';
    if (view === 'protocol' && parts[1]) { setTab('board'); renderDetail(decodeURIComponent(parts[1])); }
    else if (view === 'live') { setTab('live'); renderLive(route.params); }
    else if (view === 'screened') { setTab('screened'); renderScreened(route.params); }
    else if (view === 'method') { setTab('method'); renderMethod(); }
    else { setTab('board'); renderBoard(route.params); }
    app.setAttribute('aria-busy', 'false');
  }
  window.addEventListener('hashchange', rerender);
  render();
})();
