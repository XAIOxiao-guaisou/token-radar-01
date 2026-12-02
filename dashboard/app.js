(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var rows = DATA.rows || [];
  var live = DATA.live || [];
  var model = DATA.model || {};
  var MIN_PEERS = model.min_peers || 5;

  var state = { q: '', category: 'all', tab: 'board', sort: 'implied', dir: -1, selected: null, hashDetail: false };
  var watchlist = {};
  (DATA.watchlist || []).forEach(function (s) { watchlist[s] = true; });

  var stars = {};
  var seenAlerts = {};
  var reminders = { tvl: 0, implied: 0, rank: 0, muted: false };
  var checkedSteps = {};
  var returnRow = null;
  function snapshotLabel() {
    var d = fmtDateShort(DATA.as_of || '');
    return d ? d + ' snapshot' : 'this snapshot';
  }
  var medianImplied = (function () {
    var vals = rows.map(function (r) { return r.implied_value_usd; }).sort(function (a, b) { return a - b; });
    return vals.length ? vals[Math.floor(vals.length / 2)] : 0;
  })();

  var $ = function (id) { return document.getElementById(id); };
  var els = {};
  ['meta', 'model', 'top10', 'sectors', 'exec', 'q', 'category', 'sort', 'count', 'detail', 'source',
    'tab-board', 'tab-live', 'th-value', 'live-note', 'clear-filters', 'alerts', 'rem-state',
    'rem-tvl', 'rem-implied', 'rem-rank'].forEach(function (id) {
    els[id.replace(/-([a-z])/g, function (m, c) { return c.toUpperCase(); })] = $(id);
  });
  els.tbody = $('rows');
  els.table = $('board');
  var sortHeads = {};
  var sortThs = document.querySelectorAll('#board thead th[data-sort]');
  sortThs.forEach(function (th) {
    sortHeads[th.getAttribute('data-sort')] = th;
    th.setAttribute('tabindex', '0');
  });

  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return n < 0 ? '-' + fmtShort(-n) : fmtShort(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }

  // implied = TVL x sectorMultiple x damp x growth x maturity; factors
  // rounded to 4dp before multiplying, exactly as lib/model.ts does.
  function r4(n) { return Math.round(n * 1e4) / 1e4; }
  function factorsOf(row) {
    var tvl = (isFinite(row.tvl_usd) && row.tvl_usd > 0) ? row.tvl_usd : 1;
    var growth = Math.min(model.growth_cap, Math.max(model.growth_floor, row.change_7d === null ? 0 : row.change_7d));
    var age = Math.min(row.age_days === null ? model.unknown_age_days : row.age_days, model.maturity_days);
    return {
      tvl: tvl,
      growthMult: r4(Math.min(2, Math.max(0.5, 1 + (growth / 100) * model.growth_weight))),
      damp: r4(Math.min(model.damp_cap, Math.max(model.damp_floor, Math.pow(tvl / 1e9, model.damp_exponent)))),
      maturity: r4(Math.min(model.maturity_floor + model.maturity_span, Math.max(model.maturity_floor, model.maturity_floor + model.maturity_span * (Math.log(1 + Math.max(0, age)) / Math.log(1 + model.maturity_days)))))
    };
  }
  function impliedOf(row) {
    var f = factorsOf(row);
    var multiple = (isFinite(row.sector_multiple) && row.sector_multiple > 0) ? row.sector_multiple : 0.2;
    return Math.max(1, Math.round(f.tvl * multiple * f.damp * f.growthMult * f.maturity));
  }

  // ---- Farm plans: the same derivation main.ts writes to board.json ----
  var CAT_PLANS = [
    [['lend', 'cdp', 'collateral'],
      'Lend $%C of USDC into %N on %H and leave the deposit earning.',
      'Each week, supply a little more or borrow $10 against the deposit and repay it the same week, so the wallet shows both sides of the market.'],
    [['dex', 'yield', 'leveraged farm'],
      'Add $%C of liquidity to %N\'s deepest pool on %H and leave the position in range.',
      'Each week, swap $5 through %N\'s deepest pool and add the proceeds to the position, so the wallet shows steady use of the pool.'],
    [['bridge'],
      'Bridge $%C of USDC into %H through %N, then put the bridged funds to work in its app.',
      'Each week, bridge $5 through %N and use the bridged funds in its app, so the wallet shows repeat crossings, not one.'],
    [['staking', 'restak'],
      'Stake $%C of the chain\'s native asset through %N and hold the receipt token.',
      'Each week, top up the stake by $5 and claim any rewards the stake pays, so the wallet shows steady staking, not a single deposit.'],
    [['perpetual', 'derivative'],
      'Post $%C of USDC as margin on %N and open a single small hedged position.',
      'Each week, open and close one small hedged trade on %N, so the wallet shows repeat use of the market, not one position.'],
    [['prediction'],
      'Fund $%C on %N and take one position in an active market.',
      'Each week, take one small position in a new active market on %N and close the old one, so the wallet shows repeat participation.'],
    [['curator', 'allocator', 'vault'],
      'Deposit $%C into a %N vault on %H and hold the vault shares.',
      'Each week, top up the vault by $5 and claim anything the vault pays out, so the wallet shows steady deposits, not a single one.'],
    [['stable'],
      'Mint or deposit $%C of the stable asset through %N on %H and hold it.',
      'Each week, mint or deposit another $5 of the stable asset through %N and hold it, so the wallet shows steady use.'],
    [['rwa'],
      'Mint $%C of %N\'s yield-bearing asset on %H and hold it.',
      'Each week, mint another $5 of %N\'s yield-bearing asset and hold it, so the wallet shows steady accumulation.'],
    [['insurance'],
      'Buy $%C of cover from %N on %H and keep the policy active.',
      'Each week, check the cover from %N is still active and renew it before it lapses, so the policy never gaps.'],
    [['basis'],
      'Deposit $%C into %N\'s basis strategy on %H and hold the position.',
      'Each week, top up the basis position by $5 and check the funding rate the strategy earns, so the wallet shows steady use.'],
    [['chain'],
      'Bridge $%C of USDC to %N\'s chain and use it in one of its native apps.',
      'Each week, use the bridged funds in one native app on %N\'s chain, so the wallet shows real activity there.']
  ];
  function catPlan(c) {
    c = (c || '').toLowerCase();
    for (var i = 0; i < CAT_PLANS.length; i++) {
      var words = CAT_PLANS[i][0];
      for (var j = 0; j < words.length; j++) if (c.indexOf(words[j]) >= 0) return CAT_PLANS[i];
    }
    return null;
  }
  function fill(t, p, capital, chain) {
    return t.replace(/%[NCH]/g, function (m) { return m === '%N' ? p.name : m === '%C' ? capital : chain; });
  }
  function chainOf(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }
  function capitalFor(p) {
    return p.tvl_usd >= 5e9 ? 250 : p.tvl_usd >= 1e9 ? 150 : p.tvl_usd >= 1e8 ? 100 : 50;
  }
  function holdDaysFor(age) {
    return age === null || age === undefined ? 30 : age < 180 ? 60 : age < 365 ? 45 : 30;
  }
  function actionFor(p, capital, chain) {
    var plan = catPlan(p.category);
    return plan ? fill(plan[1], p, capital, chain) : 'Deposit $' + capital + ' of USDC into ' + p.name + ' on ' + chain + ' and keep the position open.';
  }
  function weeklyFor(p) {
    var plan = catPlan(p.category);
    return plan ? fill(plan[2], p, 0, '') : 'Each week, do one real action on ' + p.name + ' — a deposit, a swap or a claim — so the wallet shows steady use, not a single burst.';
  }
  var MS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtShort(n) {
    return n >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? '$' + (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? '$' + Math.round(n / 1e3) + 'K' : '$' + Math.round(n);
  }
  function fmtDateShort(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    return m ? parseInt(m[3], 10) + ' ' + MS[parseInt(m[2], 10) - 1] + ' ' + m[1] : '';
  }
  function top20(p) {
    var c = '', w = '', h = '';
    if (p.chains && p.chains.length >= 2) c = ' It runs on ' + p.chains.length + ' chains — start on ' + p.chains[0] + ', then use ' + p.chains[1] + ' for the weekly action.';
    else if (p.chains && p.chains.length === 1) c = ' It runs on ' + p.chains[0] + ' only, so the whole position sits on one chain.';
    if (p.change_7d !== null && p.change_7d <= -10) w = ' Keep the weekly action at the $5 size: the point is the record, not adding capital while locked value falls.';
    else if (p.age_days !== null && p.age_days !== undefined && p.age_days < 180) w = ' It is only ' + Math.max(0, Math.round(p.age_days)) + 'd old, so a weekly cadence matters more than size — the record is still being built.';
    if (p.age_days !== null && p.age_days !== undefined && p.age_days > 1095) h = ' It has run ' + (p.age_days / 365).toFixed(1) + 'y with no token, so the hold is about staying on record, not about waiting for age to lift the value.';
    else if ((p.flags || []).indexOf('thin-peers') >= 0) h = ' Its price borrows the snapshot-wide median, so if a peer in ' + (p.category || 'its sector') + ' launches a token, re-check the price before adding capital.';
    else if (p.age_days === null || p.age_days === undefined) h = ' The snapshot carries no listing date, so the hold length is a guess — re-check it at the next snapshot.';
    return [c, w, h];
  }
  function farmSteps(p, asOf) {
    asOf = asOf || '2026-11-14';
    var chain = chainOf(p);
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    var gas = capital >= 150 ? 8 : 4;
    var action = actionFor(p, capital, chain);
    var t20 = p.rank <= 20 ? top20(p) : ['', '', ''];
    var step2 = action + ' The protocol holds ' + fmtShort(p.tvl_usd) + ' in total' + (p.tvl_usd >= 1e9 ? ' — one of the largest pools on the board' : '') + ', so $' + capital + ' is a small share of it; keep it that way.' + t20[0];
    var step3 = weeklyFor(p) + t20[1];
    var step4;
    if (p.change_7d !== null && p.change_7d <= -10) step4 = 'Keep the position open for at least ' + hold + ' days. Locked value fell ' + Math.abs(p.change_7d).toFixed(2) + '% in the last 7 days of the snapshot, so do not add fresh capital until a later snapshot shows it steady — the hold is about time on record, not about adding money.';
    else if (p.change_7d !== null && p.change_7d >= 20) step4 = 'Keep the position open for at least ' + hold + ' days. Locked value jumped ' + p.change_7d.toFixed(2) + '% in 7 days; a spike can fade, so hold the position as it is rather than chasing it with more capital.';
    else step4 = 'Keep the position open for at least ' + hold + ' days, so the activity spans more than one snapshot window instead of a single day.';
    step4 += t20[2];
    step4 += p.change_7d !== null && p.change_7d <= -10 ? ' If locked value falls another 20% from here, exit the position to USDC and stop.'
      : p.change_7d !== null && p.change_7d >= 20 ? ' If the spike reverses and locked value falls 20% from its peak, exit the position to USDC and stop.'
      : ' If locked value falls 20% from the snapshot level, exit the position to USDC and stop.';
    var step6 = 'Log the wallet, the dates and every transaction hash, so you can repeat the position on another wallet or unwind it cleanly. Record that the ' + fmtDateShort(asOf) + ' snapshot ranked ' + p.name + ' #' + p.rank + ' at ' + fmtShort(p.implied_value_usd) + ' — if a later snapshot moves it, you will know whether the position is gaining or losing ground.';
    var steps = [
      ['Open a fresh wallet that holds only the funds you plan to farm, and store its seed phrase offline where nobody else can reach it.', 'under $3 of gas for the first transaction', '5 minutes'],
      [step2, '$' + capital + ' of capital plus about $' + gas + ' of gas', '15 minutes to set up'],
      [step3, 'about $2 of gas a week', '10 minutes a week'],
      [step4, 'the $' + capital + ' stays locked in the position', hold + ' days'],
      ["Before you touch anything, open " + p.name + "'s own site from its official channel and claim only through the link it publishes — never through a link in a chat or a search ad.", 'nothing to check, and never pay a fee to claim', '10 minutes'],
      [step6, 'nothing but the log', '5 minutes']
    ];
    return steps.map(function (s) { return { text: s[0], cost: s[1], time: s[2] }; });
  }

  function sectorSummary(view) {
    return (view || []).slice().sort(function (a, b) {
      return b.top_implied_usd - a.top_implied_usd || (a.category < b.category ? -1 : 1);
    }).slice(0, 5);
  }
  function peerNote(s) {
    return (s.fallback ? 'global median, ' : '') + s.peers + ' peer' + (s.peers === 1 ? '' : 's');
  }

  // ---- Header and model panel ----
  els.meta.innerHTML = '<b>' + rows.length + '</b> pre-token rows<br>' + DATA.watchlist_size +
    ' on the watchlist &middot; ' + DATA.early_size + ' below the $50M floor<br>snapshot ' + esc(DATA.as_of) +
    ' &middot; model ' + esc(DATA.model_version);
  document.querySelectorAll('[data-snapshot-date]').forEach(function (el) { el.textContent = snapshotLabel(); });
  var dq = DATA.data_quality || {};
  els.model.innerHTML = '<details class="model-d"><summary>Model</summary><p><b>How a row is priced:</b> <code>implied = TVL &times; sector multiple &times; size damp &times; growth &times; maturity</code> — ' +
    'the sector multiple is the median market-cap / TVL of the tokenized protocols in the same category, read out of this snapshot ' +
    '(global median &times;' + DATA.global_multiple.toFixed(3) + ' where a sector has fewer than ' + MIN_PEERS + ' peers). ' +
    'Size counts less than one-for-one, so a $50M protocol earns more per TVL dollar than a $3B one.</p>' +
    '<p>The knobs: size damp (TVL / $1B)<sup>&minus;0.15</sup>, clamped &times;0.30&ndash;&times;1.60; growth weight 0.35 — each 1% of 7-day growth moves the price 0.35%; ' +
    'maturity from &times;0.55 for a brand-new protocol to &times;1.00 at 3 years. ' +
    'Each knob was tried across a range and the top 10 did not move (10 of 10 stayed), ' +
    'so small changes to these values don\u2019t move the board — they weren\u2019t picked to flatter one protocol. ' +
    'The one knob that does move the board is the sector fallback: a sector needs ' + MIN_PEERS + ' tokenized peers ' +
    'before it sets its own multiple, because a single peer can be wildly off &mdash; the only tokenized Prediction Market protocol ' +
    'trades at &times;400 of its locked value, and letting one peer set the price would put Polymarket at rank 1 on that alone. ' +
    'Outliers are capped, never dropped: a 7-day change counts between &minus;50% and +100%, so a crash can only cut the price by 17.5% at that weight ' +
    'and a spike can only lift it by 35%; age counts up to 3 years, so maturity never passes full value; a missing listing date counts ' +
    'as 180 days and a missing 7-day change counts as flat.</p>' +
    '<p>How solid the inputs are: ' + (dq.fallback_rows || 0) + ' of ' + rows.length + ' rows borrow the global median (fewer than ' +
    MIN_PEERS + ' tokenized peers in their sector); ' + (dq.clamped_growth || 0) + ' had a 7-day change capped; ' +
    (dq.missing_7d || 0) + ' carry no 7-day figure; ' + (dq.missing_age || 0) + ' carry no listing date; ' +
    (dq.young_rows || 0) + ' are under 180 days old. Every row\u2019s own gaps are named in its detail view.</p>' +
    '<p><b>Confidence, 1-5, is about data density, not quality:</b> 10 or more tokenized peers scores 5, 5–9 scores 4, 3–4 scores 3, 1–2 scores 2, none scores 1; a missing figure or a capped 7-day change costs one point. Every row shows its own score in its detail view.</p>' +
    '<p><b>Maturity is an age proxy, not a quality score:</b> it rewards how long a protocol has run with no token, whatever else it has done. The youngest row, Swan DAO at 2 days old, scores \u00d70.62 however strong it looks, and the ' + (dq.young_rows || 0) + ' rows under 180 days carry the young flag.</p></details>';
  els.exec.innerHTML = '<h2>In short</h2>' +
    (DATA.summary || []).map(function (s) { return '<p>' + esc(s) + '</p>'; }).join('') +
    '<details id="whatif"><summary>What if the median moved?</summary>' +
    (DATA.whatif || []).map(function (s) { return '<p>' + esc(s) + '</p>'; }).join('') + '</details>';
  els.top10.innerHTML = '<h2>Top 10 at a glance</h2>' +
    '<p>Two lines each: the value, and why it ranks there. Open any row for the full reasoning, its data-quality notes and its farm plan.</p>' +
    '<ol>' + rows.slice(0, 10).map(function (r) {
      var tier = r.rank <= 3 ? ' tier1' : ' tier2';
      return '<li><button type="button" data-open="' + esc(r.slug) + '"><span class="t-line1"><span class="t-rank' + tier + '">#' + r.rank + '</span> <b>' + esc(r.name) + '</b> <span class="t-val">' + fmtUsd(r.implied_value_usd) + '</span></span><span class="t-why">' + esc(r.why_short || '') + '</span></button></li>';
    }).join('') + '</ol>';
  var topSectors = sectorSummary(DATA.sector_view || []);
  els.sectors.innerHTML = '<h2>Sectors, compared</h2>' +
    '<p>' + (DATA.sector_view || []).length + ' sectors appear on the board. The five whose best protocol is worth the most:</p>' +
    '<ol class="sec-sum">' + topSectors.map(function (s) {
      return '<li><b>' + esc(s.category) + '</b> — ' + s.rows + ' row' + (s.rows === 1 ? '' : 's') + ', &times;' + s.multiple.toFixed(3) +
        ' (' + peerNote(s) + ')' +
        ', top <button type="button" class="linklike" data-open="' + esc(s.top_slug) + '">' + esc(s.top_name) + '</button> ' + fmtUsd(s.top_implied_usd) + '</li>';
    }).join('') + '</ol>' +
    '<details class="sec-full"><summary>Full sector table — all ' + (DATA.sector_view || []).length + ' sectors, ' + rows.length + ' rows</summary>' +
    '<p>Sectors with fewer than ' + MIN_PEERS + ' tokenized peers borrow the snapshot-wide median &times;' + DATA.global_multiple.toFixed(3) + '.</p>' +
    '<div class="tablewrap"><table class="sectab"><thead><tr><th scope="col">Sector</th><th scope="col">Board rows</th><th scope="col">Multiple</th><th scope="col">Top protocol</th><th scope="col">Implied value</th></tr></thead><tbody>' +
    (DATA.sector_view || []).map(function (s) {
      return '<tr><td><b>' + esc(s.category) + '</b></td><td class="num">' + s.rows + '</td>' +
        '<td class="num">&times;' + s.multiple.toFixed(3) + ' <small>' + peerNote(s) + '</small></td>' +
        '<td><button type="button" class="linklike" data-open="' + esc(s.top_slug) + '">' + esc(s.top_name) + '</button></td>' +
        '<td class="num"><b>' + fmtUsd(s.top_implied_usd) + '</b></td></tr>';
    }).join('') + '</tbody></table></div></details>';
  els.source.textContent = 'Source: ' + DATA.source + '. Snapshot as of ' + DATA.as_of + '.';

  var cats = {};
  rows.forEach(function (r) { if (r.category) cats[r.category] = true; });
  live.forEach(function (r) { if (r.category) cats[r.category] = true; });
  var catNames = Object.keys(cats).sort();
  els.category.innerHTML = '<option value="all">All categories</option>' +
    catNames.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join('');

  function sortDir(key) { return (key === 'name' || key === 'category' || key === 'rank') ? 1 : -1; }
  function compareRows(a, b, key, dir) {
    var va, vb;
    if (key === 'name') { va = a.name.toLowerCase(); vb = b.name.toLowerCase(); }
    else if (key === 'category') { va = a.category || ''; vb = b.category || ''; }
    else if (key === 'tvl') { va = a.tvl_usd; vb = b.tvl_usd; }
    else if (key === 'growth') { va = a.change_7d === null ? -Infinity : a.change_7d; vb = b.change_7d === null ? -Infinity : b.change_7d; }
    else if (key === 'age') { va = a.age_days === null ? -1 : a.age_days; vb = b.age_days === null ? -1 : b.age_days; }
    else if (key === 'implied') { va = a.implied_value_usd || a.mcap_usd || 0; vb = b.implied_value_usd || b.mcap_usd || 0; }
    else { va = a.rank || 0; vb = b.rank || 0; }
    if (va < vb) return -1 * dir;
    if (va > vb) return 1 * dir;
    return (a.slug < b.slug ? -1 : 1);
  }

  function chainCell(r) { var c = r.chains || []; return c.length ? c[0] + (c.length > 1 ? ' +' + (c.length - 1) : '') : '—'; }

  function visibleRows() {
    var list = state.tab === 'live' ? live.slice() : rows.slice();
    var q = state.q.trim().toLowerCase();
    if (q) list = list.filter(function (r) {
      return (r.name || '').toLowerCase().indexOf(q) >= 0 || (r.slug || '').toLowerCase().indexOf(q) >= 0;
    });
    if (state.category !== 'all') list = list.filter(function (r) { return r.category === state.category; });
    list.sort(function (a, b) { return compareRows(a, b, state.sort, state.dir); });
    return list;
  }

  var TABS = [['tabBoard', 'board'], ['tabLive', 'live']];
  function render() {
    TABS.forEach(function (pair) {
      els[pair[0]].setAttribute('aria-selected', state.tab === pair[1] ? 'true' : 'false');
    });
    var isLive = state.tab === 'live';
    els.liveNote.hidden = !isLive;
    els.table.classList.toggle('live', isLive);
    els.thValue.textContent = isLive ? 'Market cap (USD)' : 'Implied value (USD)';
    var filtersActive = state.q.trim() !== '' || state.category !== 'all';
    els.clearFilters.hidden = !filtersActive;
    Object.keys(sortHeads).forEach(function (k) {
      if (k === state.sort) sortHeads[k].setAttribute('aria-sort', state.dir === 1 ? 'ascending' : 'descending');
      else sortHeads[k].removeAttribute('aria-sort');
    });
    var list = visibleRows();
    var total = isLive ? live.length : rows.length;
    els.count.textContent = 'Showing ' + list.length + ' of ' + total +
      (isLive ? ' live-token protocols (market value, not an implied value)' : ' pre-token protocols') +
      (state.q ? ' matching "' + state.q + '"' : '') +
      (state.category !== 'all' ? ' in ' + state.category : '');
    var html = '';
    if (list.length === 0) {
      html = '<tr><td colspan="9"><div class="empty">No protocols match — try a different search or category.' +
        '<button type="button" data-action="clear-filters">Clear filters</button></div></td></tr>';
    } else {
      list.forEach(function (r) {
        var value = isLive ? (r.mcap_usd || 0) : r.implied_value_usd;
        var changeCls = r.change_7d === null ? '' : (r.change_7d >= 0 ? 'up' : 'down');
        var badge = (!isLive && watchlist[r.slug]) ? ' <span class="pill watch">watchlist</span>' : '';
        var rowAttrs = isLive ? '' : ' tabindex="0"';
        var starred = !!stars[r.slug];
        var starCell = isLive ? '<td class="starcol"></td>' :
          '<td class="starcol"><button type="button" class="star' + (starred ? ' on' : '') + '" data-star="' + esc(r.slug) + '"' +
          ' aria-pressed="' + (starred ? 'true' : 'false') + '"' +
          ' aria-label="' + (starred ? 'Unstar ' : 'Star ') + esc(r.name) + ' for reminders">' +
          (starred ? '★' : '☆') + '</button></td>';
        html += '<tr data-slug="' + esc(r.slug) + '"' + rowAttrs + (state.selected === r.slug ? ' class="selected"' : '') + '>' +
          starCell +
          '<td class="num' + (r.rank <= 3 ? ' tier1' : r.rank <= 10 ? ' tier2' : '') + '">' + (isLive ? '&ndash;' : r.rank) + '</td>' +
          '<td class="name"><b>' + esc(r.name) + '</b><small>' + esc(r.slug) + '</small></td>' +
          '<td><span class="pill">' + esc(r.category || '—') + '</span>' + badge + '</td>' +
          '<td>' + esc(chainCell(r)) + '</td>' +
          '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
          '<td class="num ' + changeCls + '">' + fmtPct(r.change_7d) + '</td>' +
          '<td class="num">' + fmtAge(r.age_days) + '</td>' +
          '<td class="num"><b>' + fmtUsd(value) + '</b></td></tr>';
      });
    }
    els.tbody.innerHTML = html;
    renderDetail();
    renderAlerts();
    syncHash();
  }

  var SORT_LABEL = { tvl: 'TVL', growth: '7-day change', age: 'age', name: 'name A–Z' };
  function clearSeenRule(rule) {
    Object.keys(seenAlerts).forEach(function (k) { if (k.split('|')[1] === rule) delete seenAlerts[k]; });
  }
  function sortedBoardPosition() {
    var list = rows.slice();
    list.sort(function (a, b) { return compareRows(a, b, state.sort, state.dir); });
    var pos = {};
    list.forEach(function (r, i) { pos[r.slug] = i + 1; });
    return pos;
  }
  function pushAlert(out, rule, r, mag, text) {
    out.push({ key: r.slug + '|' + rule, rule: rule, slug: r.slug, name: r.name, mag: mag, text: text });
  }
  function computeAlerts() {
    var out = [];
    if (reminders.muted || state.tab === 'live') return out;
    if (reminders.tvl === 0 && reminders.implied === 0 && reminders.rank === 0) return out;
    var pos = null;
    if (reminders.rank > 0 && state.sort !== 'implied') pos = sortedBoardPosition();
    var snap = snapshotLabel();
    var suffix = ' in the ' + snap + ' — not live data.';
    rows.forEach(function (r) {
      if (!stars[r.slug]) return;
      if (reminders.tvl > 0 && r.change_7d !== null && Math.abs(r.change_7d) >= reminders.tvl) {
        pushAlert(out, 'tvl', r, Math.abs(r.change_7d),
          'locked value changed ' + fmtPct(r.change_7d) + ' over 7 days' + suffix);
      }
      if (reminders.implied > 0 && medianImplied > 0) {
        var ratio = r.implied_value_usd / medianImplied;
        if (ratio >= reminders.implied) {
          pushAlert(out, 'implied', r, ratio,
            'implied value ' + fmtUsd(r.implied_value_usd) + ' is ' + ratio.toFixed(1) + '× the board median (' + fmtUsd(medianImplied) + ')' + suffix);
        } else if (ratio <= 1 / reminders.implied) {
          pushAlert(out, 'implied', r, 1 / ratio,
            'implied value ' + fmtUsd(r.implied_value_usd) + ' is under 1/' + reminders.implied + ' of the board median (' + fmtUsd(medianImplied) + ')' + suffix);
        }
      }
      if (pos) {
        var diff = Math.abs(pos[r.slug] - r.rank);
        if (diff >= reminders.rank) {
          pushAlert(out, 'rank', r, diff,
            'sits #' + pos[r.slug] + ' by ' + (SORT_LABEL[state.sort] || state.sort) + ' but #' + r.rank + ' by implied value' + suffix);
        }
      }
    });
    var order = { tvl: 0, implied: 1, rank: 2 };
    return out
      .filter(function (a) { return !seenAlerts[a.key]; })
      .sort(function (a, b) { return (order[a.rule] - order[b.rule]) || (b.mag - a.mag); });
  }
  function starredCount() {
    return Object.keys(stars).length;
  }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
  function updateRemState(total) {
    if (reminders.muted) {
      els.remState.innerHTML = 'Reminders muted for this session — nothing will flag. <button type="button" class="linklike" data-action="unmute-reminders">Unmute</button>';
      return;
    }
    var on = [];
    if (reminders.tvl > 0) on.push('TVL ±' + reminders.tvl + '%');
    if (reminders.implied > 0) on.push('implied ' + reminders.implied + '× the median');
    if (reminders.rank > 0) on.push('rank ±' + reminders.rank + ' places');
    var n = starredCount();
    if (on.length === 0) {
      els.remState.textContent = n === 0
        ? 'All reminders off. Star a protocol (☆) and switch a threshold on to watch it.'
        : 'All reminders off. ' + plural(n, 'protocol') + ' starred — switch a threshold on to watch them.';
      return;
    }
    if (n === 0) {
      els.remState.textContent = 'Watching: ' + on.join(', ') + ' — but nothing is starred yet, so nothing can flag.';
      return;
    }
    els.remState.textContent = 'Watching ' + plural(n, 'starred protocol') +
      ' for ' + on.join(', ') + (total > 0 ? ' — ' + plural(total, 'reminder') + ' flagging (showing one).' : ' — nothing flagging right now.');
  }
  function renderAlerts() {
    var alerts = computeAlerts();
    var box = els.alerts;
    if (alerts.length === 0) {
      box.hidden = true;
      box.innerHTML = '';
      updateRemState(0);
      return;
    }
    var a = alerts[0];
    var more = alerts.length - 1;
    box.hidden = false;
    box.innerHTML = '<div class="alert" role="status">' +
      '<button type="button" class="alert-name" data-action="open-alert" data-slug="' + esc(a.slug) + '">' + esc(a.name) + '</button>' +
      '<span class="alert-text">' + esc(a.text) + '</span>' +
      (more > 0 ? '<span class="alert-more">+' + more + ' more</span>' : '') +
      '<button type="button" class="alert-btn" data-action="dismiss-alert" data-key="' + esc(a.key) + '">Dismiss</button>' +
      '<button type="button" class="alert-btn" data-action="mute-reminders">Mute reminders</button>' +
      '</div>';
    updateRemState(alerts.length);
  }
  function toggleStar(slug) {
    if (stars[slug]) {
      delete stars[slug];
      Object.keys(seenAlerts).forEach(function (k) { if (k.indexOf(slug + '|') === 0) delete seenAlerts[k]; });
    } else {
      stars[slug] = true;
    }
    render();
    var btn = document.querySelector('button[data-star="' + slug + '"], button[data-action="toggle-star"][data-slug="' + slug + '"]');
    if (btn) btn.focus();
  }

  function syncHash() {
    var parts = [];
    if (state.selected) parts.push('detail=' + encodeURIComponent(state.selected));
    if (state.q.trim() !== '') parts.push('q=' + encodeURIComponent(state.q.trim()));
    if (state.category !== 'all') parts.push('category=' + encodeURIComponent(state.category));
    if (state.tab === 'live') parts.push('tab=live');
    if (state.sort !== 'implied') parts.push('sort=' + encodeURIComponent(state.sort));
    var url = window.location.pathname + window.location.search + (parts.length ? '#' + parts.join('&') : '');
    try { window.history.replaceState(null, '', url); } catch (e) { /* file:// or sandboxed: hash just stays as loaded */ }
  }

  function clearFilters() {
    state.q = '';
    els.q.value = '';
    state.category = 'all';
    els.category.value = 'all';
    state.selected = null;
    render();
    els.q.focus();
  }

  function openDetail(slug, ret) {
    state.selected = slug;
    if (ret) returnRow = slug;
    render();
    els.detail.scrollIntoView({ block: 'nearest' });
    var cb = els.detail.querySelector('.close');
    if (cb) cb.focus();
  }
  function closeDetail() {
    var slug = returnRow;
    returnRow = null;
    state.selected = null;
    render();
    if (slug) {
      var tr = document.querySelector('#rows tr[data-slug="' + slug + '"]');
      if (tr) tr.focus();
    }
  }

  function renderDetail() {
    var slug = state.selected;
    if (!slug) { els.detail.className = 'detail'; els.detail.innerHTML = ''; return; }
    var r = null;
    rows.forEach(function (x) { if (x.slug === slug) r = x; });
    if (!r) { els.detail.className = 'detail'; els.detail.innerHTML = ''; return; }
    var f = factorsOf(r);
    var check = impliedOf(r);
    var agree = check === r.implied_value_usd;
    var steps = farmSteps(r, DATA.as_of);
    var stepsHtml = steps.map(function (s, i) {
      var id = 'step-' + (i + 1);
      var done = checkedSteps[slug] && checkedSteps[slug][i + 1];
      return '<li><input type="checkbox" id="' + id + '"' + (done ? ' checked' : '') + '>' +
        '<label for="' + id + '"><span class="step-text"><b>Step ' + (i + 1) + '.</b> ' + esc(s.text) + '</span>' +
        '<span class="step-meta">Cost: ' + esc(s.cost) + ' &middot; Time: ' + esc(s.time) + '</span></label></li>';
    }).join('');
    var sector = null;
    (DATA.sectors || []).forEach(function (s) { if (s.category === r.category) sector = s; });
    // Effective multiple: below min_peers it is the global median.
    var peerWord = sector ? sector.peers + ' tokenized peer' + (sector.peers === 1 ? '' : 's') : '';
    var peersNote = !sector ? '' : sector.peers >= MIN_PEERS
      ? ' — the median of ' + peerWord + ' in this sector'
      : ' — only ' + peerWord + ' in this sector, fewer than ' + MIN_PEERS + ', so it borrows the snapshot-wide median';
    var dampNote = f.damp < 1
      ? 'Big protocols earn less per locked dollar, so this shrinks the value by ' + Math.round((1 - f.damp) * 100) + '%.'
      : 'Small protocols earn more per locked dollar, so this lifts the value by ' + Math.round((f.damp - 1) * 100) + '%.';
    var growthNote = r.change_7d === null
      ? 'No 7-day figure in the snapshot for this protocol, so growth counts as flat.'
      : f.growthMult > 1
        ? 'Locked value grew ' + fmtPct(r.change_7d) + ' in 7 days, so the price is lifted by ' + Math.round((f.growthMult - 1) * 100) + '%.'
        : f.growthMult < 1
          ? 'Locked value fell ' + Math.abs(r.change_7d).toFixed(2) + '% in 7 days, so the price is cut by ' + Math.round((1 - f.growthMult) * 100) + '%.'
          : 'Locked value was flat over 7 days, so growth changes nothing here.';
    var maturityNote = r.age_days === null
      ? 'No listing date in the snapshot, so it counts as 180 days and earns ' + Math.round(f.maturity * 100) + '% of full value — older survivors earn more of it.'
      : 'Running for ' + fmtAge(r.age_days) + ' with no token yet counts for ' +
        Math.round(f.maturity * 100) + '% of full value — older survivors earn more of it.';
    var cards = [
      ['TVL', fmtUsd(r.tvl_usd), 'The money users have actually locked in ' + r.name + '.'],
      ['Sector multiple', '×' + r.sector_multiple.toFixed(3), 'Tokens in this sector trade at ×' + r.sector_multiple.toFixed(3) + ' of locked value' + peersNote + '.'],
      ['Size damp', '×' + f.damp.toFixed(3), dampNote],
      ['Growth (7d ' + fmtPct(r.change_7d) + ')', '×' + f.growthMult.toFixed(3), growthNote],
      ['Maturity (' + fmtAge(r.age_days) + ')', '×' + f.maturity.toFixed(3), maturityNote],
      ['Implied value', fmtUsd(r.implied_value_usd), 'The five numbers above, multiplied.']
    ];
    var mathHtml = '<div class="math">' + cards.map(function (c) {
      return '<div><span>' + c[0] + '</span><b>' + c[1] + '</b><small>' + esc(c[2]) + '</small></div>';
    }).join('') + '</div>';
    var flagText = {
      'thin-peers': 'Priced off the snapshot-wide median: its sector has fewer than ' + MIN_PEERS + ' tokenized peers.',
      'clamped-growth': 'Its 7-day change was capped (−50% to +100%) before the model used it.',
      'missing-7d': 'The snapshot carries no 7-day figure, so growth counts as flat.',
      'missing-age': 'The snapshot carries no listing date, so age counts as 180 days.',
      'young': 'Under 180 days old, so maturity counts only part of full value.',
      'extreme-multiple': 'Its sector multiple is far from the snapshot median (×0.50 or more, or ×0.10 or less).'
    };
    var flags = r.flags || [];
    var notesHtml = flags.length === 0
      ? '<li>No data-quality flags: its sector has enough tokenized peers to set its own multiple, and the snapshot carries its 7-day figure and listing date.</li>'
      : flags.map(function (f) { return '<li class="flag-' + f + '">' + esc(flagText[f] || f) + '</li>'; }).join('');
    var peers = sector ? sector.peers : 0;
    var confWhy = peers >= 5
      ? (peers >= 10 ? '10 or more' : peers) + ' tokenized peers set this sector\u2019s multiple, so the price rests on its own sector.'
      : (peers === 0 ? 'No tokenized peers in this sector at all' : 'Only ' + peers + ' tokenized peer' + (peers === 1 ? '' : 's') + ' in this sector') + ', so the price borrows the snapshot-wide median.';
    var confDeduct = (r.flags || []).filter(function (f) { return f === 'missing-7d' || f === 'missing-age' || f === 'clamped-growth'; });
    if (confDeduct.length) confWhy += ' One point off: ' + (flagText[confDeduct[0]] || confDeduct[0]);
    var confHtml = '<p class="conf"><b>Confidence ' + r.confidence + ' of 5:</b> ' + esc(confWhy) + '</p>';
    var peerNames = function (list) { return list.map(function (t) { return esc(t.name) + ' \u00d7' + t.ratio.toFixed(3); }).join(', '); };
    var peerHtml = '';
    if (sector && peers >= MIN_PEERS && sector.top && sector.top.length) {
      peerHtml = '<p class="peers">The multiple comes from ' + peers + ' tokenized peers in ' + esc(r.category) + ' \u2014 closest to the median: ' + peerNames(sector.top) + '.</p>';
    } else if (DATA.global_top && DATA.global_top.length) {
      peerHtml = '<p class="peers">The multiple is the snapshot-wide median, not this sector\u2019s own \u2014 the three tokenized protocols closest to it are ' + peerNames(DATA.global_top) + '.</p>';
    }
    var starred = !!stars[r.slug];
    els.detail.className = 'detail open' + (state.hashDetail ? ' first' : '');
    els.detail.innerHTML =
      '<button type="button" class="close" data-action="close-detail">Close</button>' +
      '<button type="button" class="star-detail' + (starred ? ' on' : '') + '" data-action="toggle-star" data-slug="' + esc(r.slug) + '" aria-pressed="' + (starred ? 'true' : 'false') + '">' + (starred ? '★ Starred for reminders' : '☆ Star for reminders') + '</button>' +
      '<h2>#' + r.rank + ' &nbsp;' + esc(r.name) + '</h2>' +
      '<p class="facts">' + esc(r.slug) + ' &middot; ' + esc(r.category || 'no category') + ' &middot; ' +
      esc((r.chains || []).join(', ') || 'no chain listed') + ' &middot; listed ' + esc(r.listed_at || 'unknown date') +
      ' &middot; records no token</p>' +
      '<p class="plain">In plain words: if ' + esc(r.name) + ' launched a token tomorrow and the market priced it like its sector peers, ' +
      'that token would be worth about <b>' + fmtUsd(r.implied_value_usd) + '</b> in total. That is an estimate from this snapshot\u2019s figures, not a promise that a token is coming.</p>' +
      '<p class="why"><b>Why it ranks here:</b> ' + esc(r.why || '') + '</p>' +
      mathHtml +
      confHtml + peerHtml +
      '<div class="notes"><b>Data-quality notes:</b><ul>' + notesHtml + '</ul></div>' +
      '<p class="facts">The page re-does this row\u2019s maths from the snapshot figures and ' +
      (agree ? 'agrees with the board: ' + fmtUsd(check) + '.' : 'differs from the board — see the model.') + '</p>' +
      '<h3>Farm plan — what to do about ' + esc(r.name) + '</h3>' +
      '<p class="facts">Tick each step off as you do it. The plan never promises a token — it puts your activity on record in case one ever comes.</p>' +
      '<ol class="checklist">' + stepsHtml + '</ol>';
  }

  [['remTvl', 'tvl'], ['remImplied', 'implied'], ['remRank', 'rank']].forEach(function (pair) {
    els[pair[0]].addEventListener('change', function () {
      reminders[pair[1]] = parseInt(els[pair[0]].value, 10) || 0;
      clearSeenRule(pair[1]);
      render();
    });
  });
  els.remState.addEventListener('click', function (e) {
    var t = e.target;
    if (t && t.getAttribute && t.getAttribute('data-action') === 'unmute-reminders') {
      reminders.muted = false;
      render();
    }
  });
  els.alerts.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    var action = t.getAttribute('data-action');
    if (action === 'dismiss-alert') {
      seenAlerts[t.getAttribute('data-key')] = true;
      render();
    } else if (action === 'mute-reminders') {
      reminders.muted = true;
      render();
    } else if (action === 'open-alert') {
      openDetail(t.getAttribute('data-slug'));
    }
  });
  els.q.addEventListener('input', function () { state.q = els.q.value; state.selected = null; render(); });
  els.category.addEventListener('change', function () { state.category = els.category.value; state.selected = null; render(); });
  els.clearFilters.addEventListener('click', clearFilters);
  els.sort.addEventListener('change', function () {
    state.sort = els.sort.value;
    state.dir = sortDir(state.sort);
    clearSeenRule('rank');
    render();
  });
  TABS.forEach(function (pair) {
    els[pair[0]].addEventListener('click', function () { state.tab = pair[1]; state.selected = null; render(); });
  });
  [els.tabBoard, els.tabLive].forEach(function (tab) {
    tab.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      var next = tab === els.tabBoard ? els.tabLive : els.tabBoard;
      next.focus();
      next.click();
    });
  });
  function rowOf(t) { return t && t.closest ? t.closest('tr') : null; }
  function selectRow(tr) {
    if (!tr || !tr.getAttribute('data-slug')) return;
    if (state.tab === 'live') return;
    openDetail(tr.getAttribute('data-slug'), true);
  }
  els.tbody.addEventListener('click', function (e) {
    var t = e.target;
    if (t && t.getAttribute && t.getAttribute('data-action') === 'clear-filters') { clearFilters(); return; }
    if (t && t.getAttribute && t.getAttribute('data-star')) { toggleStar(t.getAttribute('data-star')); return; }
    selectRow(rowOf(e.target));
  });
  els.tbody.addEventListener('keydown', function (e) {
    if (e.target && e.target.tagName === 'BUTTON') return;
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var tr = rowOf(e.target);
    if (!tr || !tr.getAttribute('data-slug')) return;
    e.preventDefault();
    selectRow(tr);
  });
  els.detail.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    var action = t.getAttribute('data-action');
    if (action === 'close-detail') {
      closeDetail();
    } else if (action === 'toggle-star') {
      toggleStar(t.getAttribute('data-slug'));
    }
  });
  els.detail.addEventListener('change', function (e) {
    var t = e.target;
    if (!t || t.type !== 'checkbox') return;
    var m = /^step-(\d+)$/.exec(t.id || '');
    if (!m || !state.selected) return;
    (checkedSteps[state.selected] = checkedSteps[state.selected] || {})[+m[1]] = t.checked;
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.selected) { closeDetail(); }
  });
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('[data-open]') : null;
    if (t) openDetail(t.getAttribute('data-open'));
  });
  // Section index: open a collapsed target, switch to Live, move focus.
  var jump = document.querySelector('.jump');
  if (jump) jump.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a') : null;
    if (!a || !a.hash) return;
    var t = document.getElementById(a.hash.slice(1));
    if (!t) return;
    if (a.dataset.live !== undefined) { state.tab = 'live'; state.selected = null; render(); }
    if (t.tagName === 'DETAILS') t.open = true;
    t.setAttribute('tabindex', '-1');
    setTimeout(function () { t.focus({ preventScroll: true }); }, 0);
  });
  function cycleSort(th) {
    var key = th.getAttribute('data-sort');
    if (state.sort === key) state.dir = -state.dir;
    else { state.sort = key; state.dir = sortDir(key); }
    els.sort.value = state.sort;
    clearSeenRule('rank');
    render();
  }
  sortThs.forEach(function (th) {
    th.addEventListener('click', function () { cycleSort(th); });
    th.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cycleSort(th); }
    });
  });

  function fromHash() {
    var h = window.location.hash.replace(/^#/, '');
    if (!h) return;
    h.split('&').forEach(function (part) {
      var kv = part.split('=');
      var k = decodeURIComponent(kv[0] || '');
      var v = decodeURIComponent(kv[1] || '');
      if (k === 'q') { state.q = v; els.q.value = v; }
      if (k === 'category' && catNames.indexOf(v) >= 0) { state.category = v; els.category.value = v; }
      if (k === 'tab' && (v === 'live' || v === 'board')) state.tab = v;
      if (k === 'sort' && sortHeads[v]) { state.sort = v; els.sort.value = v; state.dir = sortDir(v); }
      if (k === 'detail') {
        var known = rows.some(function (r) { return r.slug === v; });
        if (known) { state.selected = v; state.hashDetail = true; }
      }
    });
  }
  fromHash();
  window.addEventListener('hashchange', function () {
    state.selected = null;
    state.hashDetail = false;
    fromHash();
    render();
  });
  render();
})();
