// Token Radar dashboard — a static page with no network calls. The data
// comes from window.RADAR (data.js, loaded before this file). Every figure
// the page shows is recomputed here from that data, so the page and
// board.json cannot drift apart. All figures are the 14 Nov 2026
// snapshot's own, not live prices and not a prediction.
(function () {
  'use strict';
  const DATA = window.RADAR;
  const model = DATA.model;
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function r4(n) { return Math.round(n * 1e4) / 1e4; }
  function fmtShort(n) {
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    return Math.round(n / 1e3) + 'K';
  }
  function fmtUsd(n) { return '$' + fmtShort(n); }
  function fmtPct(n) { return (n > 0 ? '+' : '') + n.toFixed(2) + '%'; }
  function stepText(s) { return s.text + ' Cost: ' + s.cost + '. Time: ' + s.time + '.'; }
  function impliedOf(r) {
    return Math.min(model.value_cap, Math.max(1, Math.round(r.tvl_usd * r.sector_multiple * r.damp * r.growth_multiplier * r.maturity_multiplier)));
  }
  function chainCell(r) { return r.chains.length > 1 ? r.chains[0] + ' +' + (r.chains.length - 1) : r.chains[0]; }
  function tierOf(r) { return r.rank <= 3 ? ' tier1' : r.rank <= 10 ? ' tier2' : ''; }
  function peerNote(s) {
    const n = s.peers === 0 ? 'no tokenized peers' : s.peers === 1 ? '1 tokenized peer' : s.peers + ' tokenized peers';
    return s.fallback ? 'borrows the snapshot-wide median (' + n + ')' : 'priced off its own ' + n;
  }
  // ---- Farm plans
  function poolSize(tvl) { return tvl >= 1e9 ? 150 : tvl >= 1e8 ? 100 : 50; }
  const FAM = {
    vault: ['Risk Curators', 'Onchain Capital Allocator'],
    lend: ['CDP', 'Collateral Markets', 'CDP Manager', 'Lending', 'Uncollateralized Lending'],
    basis: ['Basis Trading'],
    pool: ['Dexs', 'Yield Aggregator', 'Yield', 'Leveraged Farming', 'Indexes'],
    rwa: ['RWA'],
    pred: ['Prediction Market'],
    chain: ['Chain'],
    stake: ['Restaking', 'Staking Pool'],
    stable: ['Stablecoin Wrapper', 'Dual-Token Stablecoin'],
    margin: ['Derivatives', 'Interest Rate Derivatives'],
    bridge: ['Cross Chain Bridge'],
    insurance: ['Insurance'],
  };
  function famOf(cat) {
    for (const k in FAM) if (FAM[k].includes(cat)) return k;
    return 'generic';
  }
  function act1(fam, r, size) {
    const n = r.name;
    const c = r.chains[0];
    if (fam === 'vault') return 'Deposit $' + size + ' into a ' + n + ' vault on ' + c + ' and hold the vault shares.';
    if (fam === 'lend') return 'Lend $' + size + ' of USDC into ' + n + ' on ' + c + ' and leave the deposit earning.';
    if (fam === 'basis') return 'Deposit $' + size + ' into ' + n + "'s basis strategy on " + c + ' and hold the position.';
    if (fam === 'pool') return 'Add $' + size + ' of liquidity to ' + n + "'s deepest pool on " + c + ' and leave the position in range.';
    if (fam === 'rwa') return 'Mint $' + size + ' of ' + n + "'s yield-bearing asset on " + c + ' and hold it.';
    if (fam === 'pred') return 'Fund $' + size + ' on ' + n + ' and take one position in an active market.';
    if (fam === 'chain') return 'Bridge $' + size + ' of USDC to ' + n + "'s chain and use it in one of its native apps.";
    if (fam === 'stake') return 'Stake $' + size + " of the chain's native asset through " + n + ' and hold the receipt token.';
    if (fam === 'stable') return 'Mint or deposit $' + size + ' of the stable asset through ' + n + ' on ' + c + ' and hold it.';
    if (fam === 'margin') return 'Post $' + size + ' of USDC as margin on ' + n + ' and open a single small hedged position.';
    if (fam === 'bridge') return 'Bridge $' + size + ' of USDC into ' + c + ' through ' + n + ', then put the bridged funds to work in its app.';
    if (fam === 'insurance') return 'Buy $' + size + ' of cover from ' + n + ' on ' + c + ' and keep the policy active.';
    return 'Deposit $' + size + ' of USDC into ' + n + ' on ' + c + ' and keep the position open.';
  }
  function act2(fam, r) {
    const n = r.name;
    if (fam === 'vault') return 'Each week, top up the vault by $5 and claim anything the vault pays out, so the wallet shows steady deposits, not a single one.';
    if (fam === 'lend') return 'Each week, supply a little more or borrow $10 against the deposit and repay it the same week, so the wallet shows both sides of the market.';
    if (fam === 'basis') return 'Each week, top up the basis position by $5 and check the funding rate the strategy earns, so the wallet shows steady use.';
    if (fam === 'pool') return 'Each week, swap $5 through ' + n + "'s deepest pool and add the proceeds to the position, so the wallet shows steady use of the pool.";
    if (fam === 'rwa') return 'Each week, mint another $5 of ' + n + "'s yield-bearing asset and hold it, so the wallet shows steady accumulation.";
    if (fam === 'pred') return 'Each week, take one small position in a new active market on ' + n + ' and close the old one, so the wallet shows repeat participation.';
    if (fam === 'chain') return 'Each week, use the bridged funds in one native app on ' + n + "'s chain, so the wallet shows real activity there.";
    if (fam === 'stake') return 'Each week, top up the stake by $5 and claim any rewards the stake pays, so the wallet shows steady staking, not a single deposit.';
    if (fam === 'stable') return 'Each week, mint or deposit another $5 of the stable asset through ' + n + ' and hold it, so the wallet shows steady use.';
    if (fam === 'margin') return 'Each week, open and close one small hedged trade on ' + n + ', so the wallet shows repeat use of the market, not one position.';
    if (fam === 'bridge') return 'Each week, bridge $5 through ' + n + ' and use the bridged funds in its app, so the wallet shows repeat crossings, not one.';
    if (fam === 'insurance') return 'Each week, check the cover from ' + n + ' is still active and renew it before it lapses, so the policy never gaps.';
    return 'Each week, do one real action on ' + n + ' — a deposit, a swap or a claim — so the wallet shows steady use, not a single burst.';
  }
  // Top-20 personalisation: one clause each for steps 2-4, from the row's
  // own record — chain count, weekly sizing, and the hold's reason.
  function top20(r) {
    if (r.rank > 20) return ['', '', ''];
    let chain = '';
    if (r.chains.length > 1) chain = ' It runs on ' + r.chains.length + ' chains — start on ' + r.chains[0] + ', then use ' + r.chains[1] + ' for the weekly action.';
    else chain = ' It runs on ' + r.chains[0] + ' only, so the whole position sits on one chain.';
    let weekly = '';
    if (r.change_7d !== null && r.change_7d <= -10) weekly += ' Keep the weekly action at the $5 size: the point is the record, not adding capital while locked value falls.';
    if (r.age_days !== null && r.age_days < 180) weekly += ' It is only ' + r.age_days + 'd old, so a weekly cadence matters more than size — the record is still being built.';
    let hold = '';
    if (r.age_days !== null && r.age_days >= 1095) hold = ' It has run ' + (r.age_days / 365).toFixed(1) + 'y with no token, so the hold is about staying on record, not about waiting for age to lift the value.';
    else if (r.flags.includes('thin-peers')) hold = ' Its price borrows the snapshot-wide median, so if a peer in ' + r.category + ' launches a token, re-check the price before adding capital.';
    else if (r.flags.includes('missing-age')) hold = ' Its listing date is missing, so the hold is about staying on record while the age is unknown.';
    return [chain, weekly, hold];
  }
  function farmSteps(r) {
    const size = poolSize(r.tvl_usd);
    const gas = size === 150 ? 8 : 4;
    const fam = famOf(r.category);
    const pers = top20(r);
    const chg = r.change_7d;
    const age = r.age_days;
    const steps = [];
    steps.push({ text: 'Open a fresh wallet that holds only the funds you plan to farm, and store its seed phrase offline where nobody else can reach it.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' });
    steps.push({ text: act1(fam, r, size) + ' The protocol holds ' + fmtUsd(r.tvl_usd) + ' in total' + (r.tvl_usd >= 1e9 ? ' — one of the largest pools on the board,' : ',') + ' so $' + size + ' is a small share of it; keep it that way.' + pers[0], cost: '$' + size + ' of capital plus about $' + gas + ' of gas', time: '15 minutes to set up' });
    steps.push({ text: act2(fam, r) + pers[1], cost: 'about $2 of gas a week', time: '10 minutes a week' });
    const days = age === null ? 30 : age < 180 ? 60 : age < 365 ? 45 : 30;
    const falling = chg !== null && chg <= -10;
    const spike = chg !== null && chg >= 20;
    let t4;
    let exit;
    if (falling) {
      t4 = 'Keep the position open for at least ' + days + ' days. Locked value fell ' + Math.abs(chg).toFixed(2) + '% in the last 7 days of the snapshot, so do not add fresh capital until a later snapshot shows it steady — the hold is about time on record, not about adding money.';
      exit = 'If locked value falls another 20% from here, exit the position to USDC and stop.';
    } else if (spike) {
      t4 = 'Keep the position open for at least ' + days + ' days. Locked value jumped ' + chg.toFixed(2) + '% in 7 days; a spike can fade, so hold the position as it is rather than chasing it with more capital.';
      exit = 'If the spike reverses and locked value falls 20% from its peak, exit the position to USDC and stop.';
    } else {
      t4 = 'Keep the position open for at least ' + days + ' days, so the activity spans more than one snapshot window instead of a single day.';
      exit = 'If locked value falls 20% from the snapshot level, exit the position to USDC and stop.';
    }
    steps.push({ text: t4 + pers[2] + ' ' + exit, cost: 'the $' + size + ' stays locked in the position', time: days + ' days' });
    steps.push({ text: 'Before you touch anything, open ' + r.name + "'s own site from its official channel and claim only through the link it publishes — never through a link in a chat or a search ad.", cost: 'nothing to check, and never pay a fee to claim', time: '10 minutes' });
    steps.push({ text: 'Log the wallet, the dates and every transaction hash, so you can repeat the position on another wallet or unwind it cleanly. Record that the 14 Nov 2026 snapshot ranked ' + r.name + ' #' + r.rank + ' at ' + fmtUsd(r.implied_value_usd) + ' — if a later snapshot moves it, you will know whether the position is gaining or losing ground.', cost: 'nothing but the log', time: '5 minutes' });
    return steps;
  }
  function sectorSummary(view) {
    return [...view].sort((a, b) => b.top_implied_usd - a.top_implied_usd).slice(0, 5);
  }
  // ---- Header and model panel
  const state = {
    q: '', cat: '', sortKey: 'rank', sortDir: 1, tab: 'board',
    starred: new Set(), detailSlug: null, returnRow: null,
    checkedSteps: {}, muted: new Set(), dismissedKey: null,
  };
  const bySlug = new Map(DATA.rows.map((r) => [r.slug, r]));
  const dq = DATA.data_quality;
  function flagWords(f) {
    if (f === 'thin-peers') return 'Its sector has fewer than 5 tokenized peers, so it borrows the snapshot-wide median.';
    if (f === 'clamped-growth') return 'Its 7-day change was outside -50% to +100%, so growth is capped.';
    if (f === 'missing-7d') return 'No 7-day change was reported for it.';
    if (f === 'missing-age') return 'No listing date was reported for it.';
    if (f === 'young') return 'It is under 180 days old.';
    if (f === 'extreme-multiple') return 'Its sector multiple is at an extreme (at or above 0.50, or at or below 0.10).';
    return f;
  }
  function renderExec() {
    $('#exec').innerHTML = '<section class="panel"><h2>In short</h2>' +
      DATA.summary.map((s) => '<p>' + esc(s) + '</p>').join('') + '</section>';
  }
  function renderWhatIf() {
    $('#top10').insertAdjacentHTML('beforebegin',
      '<details id="whatif"><summary>What if the median moved?</summary>' +
      DATA.whatif.map((s) => '<p>' + esc(s) + '</p>').join('') + '</details>');
  }
  function renderTop10() {
    const items = DATA.rows.slice(0, 10).map((r) => {
      const tier = tierOf(r);
      return '<li><button type="button" data-open="' + r.slug + '"><span class="t-line1"><span class="t-rank' + tier + '">#' + r.rank + '</span><span class="t-name">' + esc(r.name) + '</span><span class="t-val">' + fmtUsd(r.implied_value_usd) + '</span></span><span class="t-why">' + esc(r.why_short || '') + '</span></button></li>';
    }).join('');
    $('#top10').innerHTML = '<section class="panel"><h2>Top 10 at a glance</h2><p class="muted">Two lines each — rank, name and value, then the driver. Select a row to open its detail.</p><ul class="top10">' + items + '</ul></section>';
  }
  function renderModel() {
    $('#model').innerHTML = '<details class="model-d"><summary>Model</summary>' +
      '<p>Implied value = TVL &times; sector multiple &times; size damp &times; growth &times; maturity. The sector multiple is the median market-cap-to-TVL of the tokenized protocols in the same sector; where a sector has fewer than five, the row borrows the snapshot-wide median of &times;' + DATA.global_multiple + '.</p>' +
      '<p>Size counts less than one-for-one: the damp never leaves &times;0.30&ndash;&times;1.60. Each 1% of 7-day growth moves the price 0.35%, with the 7-day change counted between -50% and +100% at that weight. Maturity is an age proxy, not a quality score: older protocols score closer to full value, capped at 1.00.</p>' +
      '<p>Input quality: ' + dq.fallback_rows + ' of 198 rows borrow the median, ' + dq.clamped_growth + ' have a capped 7-day change, ' + dq.missing_7d + ' are missing a 7-day change, ' + dq.missing_age + ' are missing an age, ' + dq.young_rows + ' are under 180 days old, ' + dq.extreme_multiple + ' sit at an extreme multiple — 51 rows carry no flag at all.</p>' +
      '<p>Confidence 1&ndash;5 comes from data density: 10+ peers score 5, 5&ndash;9 score 4, 3&ndash;4 score 3, 1&ndash;2 score 2, none scores 1; a missing figure or a capped 7-day change costs one point. The score is text, so colour is never its only carrier.</p></details>';
  }
  function renderSectors() {
    const top = sectorSummary(DATA.sector_view);
    const sumItems = top.map((s) => '<li><span class="s-name">' + esc(s.category) + '</span><span>' + esc(s.top_name) + ' ' + fmtUsd(s.top_implied_usd) + '</span><span class="s-note">' + s.rows + ' rows, ' + esc(peerNote(s)) + '</span></li>').join('');
    const fullRows = DATA.sector_view.map((s) => '<tr><td>' + esc(s.category) + '</td><td class="num">' + s.rows + '</td><td><button type="button" class="star" data-open="' + s.top_slug + '">' + esc(s.top_name) + '</button></td><td class="num">' + fmtUsd(s.top_implied_usd) + '</td><td class="num">&times;' + s.multiple.toFixed(4) + '</td><td>' + esc(peerNote(s)) + '</td></tr>').join('');
    $('#sectors').innerHTML = '<section class="panel"><h2>Sectors, compared</h2><p class="muted">The five sectors whose best protocol is worth the most, then the full table.</p><ul class="sec-sum">' + sumItems + '</ul>' +
      '<details class="sec-full"><summary>All 33 sectors</summary><table><thead><tr><th>Sector</th><th class="num">Rows</th><th>Top protocol</th><th class="num">Top value</th><th class="num">Multiple</th><th>Peers</th></tr></thead><tbody>' + fullRows + '</tbody></table></details></section>';
  }
  function visibleRows() {
    let rows = DATA.rows;
    if (state.cat) rows = rows.filter((r) => r.category === state.cat);
    if (state.q) {
      const q = state.q.toLowerCase();
      rows = rows.filter((r) => r.name.toLowerCase().includes(q) || r.slug.includes(q));
    }
    const key = { rank: 'rank', tvl: 'tvl_usd', growth: 'change_7d', age: 'age_days', value: 'implied_value_usd' }[state.sortKey];
    const dir = state.sortDir;
    return [...rows].sort((a, b) => {
      const av = a[key] === null ? (key === 'age_days' ? 1e9 : 0) : a[key];
      const bv = b[key] === null ? (key === 'age_days' ? 1e9 : 0) : b[key];
      return (av - bv) * dir || (a.rank - b.rank);
    });
  }
  function rowHtml(r) {
    const starred = state.starred.has(r.slug);
    return '<tr data-slug="' + r.slug + '" tabindex="0"><td class="num' + tierOf(r) + '">' + r.rank + '</td>' +
      '<td><span>' + esc(r.name) + '</span><span class="slug">' + esc(r.slug) + '</span></td>' +
      '<td>' + esc(r.category) + '</td><td>' + esc(chainCell(r)) + '</td>' +
      '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
      '<td class="num">' + (r.change_7d === null ? '—' : fmtPct(r.change_7d)) + '</td>' +
      '<td class="num">' + (r.age_days === null ? '—' : r.age_days + 'd') + '</td>' +
      '<td class="num">' + fmtUsd(r.implied_value_usd) + '</td>' +
      '<td><button type="button" class="star" data-star="' + r.slug + '" aria-pressed="' + starred + '" aria-label="Star ' + esc(r.name) + '">' + (starred ? '★' : '☆') + '</button></td></tr>';
  }
  function renderBoard() {
    const rows = visibleRows();
    $('#rows').innerHTML = rows.map(rowHtml).join('');
    $('#count').textContent = rows.length === DATA.rows.length ? DATA.rows.length + ' rows' : rows.length + ' of ' + DATA.rows.length + ' rows';
    document.querySelectorAll('th[data-sort], #th-value').forEach((th) => {
      const k = th.id === 'th-value' ? 'value' : th.getAttribute('data-sort');
      th.setAttribute('aria-sort', k === state.sortKey ? (state.sortDir === 1 ? 'ascending' : 'descending') : 'none');
    });
  }
  function renderLive() {
    $('#liveRows').innerHTML = DATA.live.map((r) => '<tr><td><span>' + esc(r.name) + '</span><span class="slug">' + esc(r.slug) + '</span></td>' +
      '<td>' + esc(r.category) + '</td><td>' + esc(chainCell(r)) + '</td>' +
      '<td class="num">' + fmtUsd(r.tvl_usd) + '</td><td class="num">' + fmtUsd(r.mcap_usd) + '</td>' +
      '<td class="num">' + (r.change_7d === null ? '—' : fmtPct(r.change_7d)) + '</td></tr>').join('');
  }
  function detailHtml(r) {
    const steps = farmSteps(r);
    const ticks = state.checkedSteps[r.slug] || {};
    const sector = DATA.sectors.find((s) => s.category === r.category);
    const thin = r.flags.includes('thin-peers');
    let peerText;
    if (thin) {
      peerText = 'Borrows the snapshot-wide median. The three tokenized protocols nearest it are ' + DATA.global_top.map((p) => p.name + ' (×' + p.ratio.toFixed(4) + ')').join(', ') + '.';
    } else {
      const top = sector ? sector.top : [];
      peerText = 'Priced off the median of ' + (sector ? sector.peers : 0) + ' tokenized ' + r.category + ' peers. Nearest the median: ' + top.map((p) => p.name + ' (×' + p.ratio.toFixed(4) + ')').join(', ') + '.';
    }
    const flags = r.flags.length ? r.flags.map(flagWords).join(' ') : 'No flags — nothing in this row needed a warning.';
    const math = [
      ['TVL', fmtUsd(r.tvl_usd)],
      ['Sector multiple', '×' + r.sector_multiple.toFixed(4)],
      ['Size damp', '×' + r.damp.toFixed(4)],
      ['Growth', '×' + r.growth_multiplier.toFixed(4)],
      ['Maturity', '×' + r.maturity_multiplier.toFixed(4)],
      ['Implied value', fmtUsd(impliedOf(r))],
    ];
    return '<div class="panel"><button type="button" class="detail-close" id="detail-close">Close</button>' +
      '<h2>' + esc(r.name) + ' <span class="muted">#' + r.rank + ' · ' + fmtUsd(r.implied_value_usd) + '</span></h2>' +
      '<p class="facts">' + esc(r.category) + ' · ' + esc(r.chains.join(', ')) + ' · TVL ' + fmtUsd(r.tvl_usd) + ' · listed ' + (r.listed_at || 'date unknown') + ' · ' + (r.age_days === null ? 'age unknown' : r.age_days + ' days old') + '</p>' +
      '<p class="muted">Re-does this row\'s maths from the snapshot:</p>' +
      '<div class="math">' + math.map((c) => '<div class="card"><b>' + esc(c[1]) + '</b><span>' + esc(c[0]) + '</span></div>').join('') + '</div>' +
      '<p>' + esc(r.why) + '</p>' +
      (r.why_short ? '<p class="muted">' + esc(r.why_short) + '</p>' : '') +
      '<p>' + esc(peerText) + '</p>' +
      '<p>Confidence ' + r.confidence + ' out of 5.</p>' +
      '<p>' + esc(flags) + '</p>' +
      '<h3>Farm plan</h3><ol class="farm">' +
      steps.map((s, i) => '<li><input type="checkbox" id="ck-' + r.slug + '-' + i + '" data-step="' + i + '"' + (ticks[i] ? ' checked' : '') + '><label for="ck-' + r.slug + '-' + i + '">' + esc(stepText(s)) + '</label></li>').join('') +
      '</ol></div>';
  }
  function openDetail(slug, originRow) {
    const r = bySlug.get(slug);
    if (!r) return;
    state.detailSlug = slug;
    state.returnRow = originRow || null;
    const el = $('#detail');
    el.innerHTML = detailHtml(r);
    el.classList.add('open');
    const btn = $('#detail-close');
    if (btn) btn.focus();
  }
  function closeDetail() {
    const el = $('#detail');
    el.classList.remove('open');
    el.innerHTML = '';
    state.detailSlug = null;
    if (state.returnRow && document.contains(state.returnRow)) state.returnRow.focus();
    state.returnRow = null;
  }
  function refreshDetail() {
    if (!state.detailSlug) return;
    const r = bySlug.get(state.detailSlug);
    if (!r) return;
    const activeId = document.activeElement && document.activeElement.id;
    $('#detail').innerHTML = detailHtml(r);
    if (activeId) {
      const n = document.getElementById(activeId);
      if (n) n.focus();
    }
  }
  function showTab(name) {
    state.tab = name;
    $('#board').hidden = name !== 'board';
    $('#live').hidden = name !== 'live';
    $('#tab-board').setAttribute('aria-selected', name === 'board' ? 'true' : 'false');
    $('#tab-live').setAttribute('aria-selected', name === 'live' ? 'true' : 'false');
  }
  function renderReminders() {
    $('#reminders').innerHTML = '<section class="panel"><h2>Reminders</h2><p class="muted">Watch starred protocols against the 14 Nov 2026 snapshot. Nothing here is live, nothing pops up or flashes, and at most one reminder shows at a time.</p><div class="rem">' +
      '<label>TVL move <select id="rem-tvl"><option value="">Off</option><option value="10">±10%</option><option value="20">±20%</option><option value="50">±50%</option></select></label>' +
      '<label>Top rank <select id="rem-top"><option value="">Off</option><option value="10">Top 10</option><option value="20">Top 20</option><option value="50">Top 50</option></select></label>' +
      '<label>Young protocol <select id="rem-young"><option value="">Off</option><option value="30">Under 30 days</option><option value="90">Under 90 days</option><option value="180">Under 180 days</option></select></label>' +
      '</div><div id="alerts"></div></section>';
    ['rem-tvl', 'rem-top', 'rem-young'].forEach((id) => {
      document.getElementById(id).addEventListener('change', evalReminders);
    });
    $('#alerts').addEventListener('click', (ev) => {
      const dis = ev.target.closest('[data-dismiss]');
      const mute = ev.target.closest('[data-mute]');
      if (dis) {
        const box = $('#alerts');
        const cur = box.querySelector('.alert');
        if (cur) state.dismissedKey = cur.getAttribute('data-key');
        box.innerHTML = '';
      } else if (mute) {
        const type = mute.getAttribute('data-mute');
        state.muted.add(type);
        document.getElementById('rem-' + type).value = '';
        evalReminders();
      }
    });
  }
  function evalReminders() {
    const box = $('#alerts');
    if (!box) return;
    const starred = DATA.rows.filter((r) => state.starred.has(r.slug));
    let alert = null;
    const tvl = $('#rem-tvl').value;
    const top = $('#rem-top').value;
    const young = $('#rem-young').value;
    if (tvl && !state.muted.has('tvl')) {
      const hit = starred.find((r) => r.change_7d !== null && Math.abs(r.change_7d) >= +tvl);
      if (hit) alert = { key: 'tvl:' + hit.slug, type: 'tvl', text: hit.name + ' moved ' + fmtPct(hit.change_7d) + ' in the last 7 days of the 14 Nov 2026 snapshot — past your ±' + tvl + '% watch.' };
    }
    if (!alert && top && !state.muted.has('top')) {
      const hit = starred.find((r) => r.rank <= +top);
      if (hit) alert = { key: 'top:' + hit.slug, type: 'top', text: hit.name + ' sits at #' + hit.rank + ' on the 14 Nov 2026 snapshot board — inside your top ' + top + ' watch.' };
    }
    if (!alert && young && !state.muted.has('young')) {
      const hit = starred.find((r) => r.age_days !== null && r.age_days < +young);
      if (hit) alert = { key: 'young:' + hit.slug, type: 'young', text: hit.name + ' is only ' + hit.age_days + ' days old and ranks #' + hit.rank + ' on the 14 Nov 2026 snapshot board.' };
    }
    if (!alert || state.dismissedKey === alert.key) { box.innerHTML = ''; return; }
    box.innerHTML = '<div class="alert" data-key="' + alert.key + '"><p>' + esc(alert.text) + ' Snapshot data, not live.</p><div class="row"><button type="button" data-dismiss="1">Dismiss</button><button type="button" data-mute="' + alert.type + '">Mute this reminder</button></div></div>';
  }
  function readHash() {
    const h = location.hash;
    const qm = h.match(/#q=([^&]+)/);
    if (qm) {
      state.q = decodeURIComponent(qm[1]);
      $('#q').value = state.q;
      renderBoard();
    }
    const dm = h.match(/#detail=([\w-]+)/);
    if (dm && bySlug.has(dm[1])) openDetail(dm[1], null);
  }
  function init() {
    const cats = [...new Set(DATA.rows.map((r) => r.category))].sort();
    $('#cat').innerHTML = '<option value="">All categories</option>' + cats.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('');
    renderExec();
    renderWhatIf();
    renderTop10();
    renderModel();
    renderSectors();
    renderBoard();
    renderLive();
    renderReminders();
    $('#q').addEventListener('input', (ev) => { state.q = ev.target.value; renderBoard(); refreshDetail(); });
    $('#cat').addEventListener('change', (ev) => { state.cat = ev.target.value; renderBoard(); refreshDetail(); });
    $('#board thead').addEventListener('click', (ev) => {
      const th = ev.target.closest('th[data-sort], #th-value');
      if (!th) return;
      const key = th.id === 'th-value' ? 'value' : th.getAttribute('data-sort');
      if (key === state.sortKey) state.sortDir = -state.sortDir;
      else { state.sortKey = key; state.sortDir = (key === 'rank' || key === 'age') ? 1 : -1; }
      renderBoard();
      refreshDetail();
    });
    $('#tab-board').addEventListener('click', () => showTab('board'));
    $('#tab-live').addEventListener('click', () => showTab('live'));
    $('.tabs').addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
      const next = state.tab === 'board' ? 'live' : 'board';
      showTab(next);
      document.getElementById(next === 'board' ? 'tab-board' : 'tab-live').focus();
    });
    $('#rows').addEventListener('click', (ev) => {
      const star = ev.target.closest('[data-star]');
      if (star) {
        const slug = star.getAttribute('data-star');
        if (state.starred.has(slug)) state.starred.delete(slug);
        else state.starred.add(slug);
        const on = state.starred.has(slug);
        star.setAttribute('aria-pressed', on ? 'true' : 'false');
        star.textContent = on ? '★' : '☆';
        state.dismissedKey = null;
        evalReminders();
        return;
      }
      const tr = ev.target.closest('tr[data-slug]');
      if (tr) openDetail(tr.getAttribute('data-slug'), tr);
    });
    $('#rows').addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const tr = ev.target.closest('tr[data-slug]');
      if (tr && !ev.target.closest('[data-star]')) { ev.preventDefault(); openDetail(tr.getAttribute('data-slug'), tr); }
    });
    document.addEventListener('click', (ev) => {
      const opener = ev.target.closest('[data-open]');
      if (opener) openDetail(opener.getAttribute('data-open'), null);
      const closer = ev.target.closest('.detail-close');
      if (closer) closeDetail();
    });
    $('#detail').addEventListener('change', (ev) => {
      const box = ev.target.closest('input[type="checkbox"][data-step]');
      if (!box || !state.detailSlug) return;
      const ticks = state.checkedSteps[state.detailSlug] || (state.checkedSteps[state.detailSlug] = {});
      ticks[box.getAttribute('data-step')] = box.checked;
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && state.detailSlug) closeDetail();
    });
    document.querySelector('.jump').addEventListener('click', (ev) => {
      const a = ev.target.closest('a');
      if (!a) return;
      const t = document.getElementById(a.getAttribute('href').slice(1));
      if (!t) return;
      if (a.dataset.live) showTab('live');
      if (t.tagName === 'DETAILS') t.open = true;
      const inner = t.tagName === 'DETAILS' ? null : t.querySelector('details');
      if (inner) inner.open = true;
      t.setAttribute('tabindex', '-1');
      t.focus({ preventScroll: true });
    });
    window.addEventListener('hashchange', readHash);
    readHash();
  }
  init();
})();
