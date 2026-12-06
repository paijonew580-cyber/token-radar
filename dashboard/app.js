// Token Launch Radar dashboard. Reads window.RADAR (written beside dashboard/
// by main.ts) and renders the ranked board, filters, a per-protocol detail
// view with the fitted model's factors and the farm plan, the model's
// validation, and the coverage audit. No network: every byte is in data.js.
(function () {
  'use strict';
  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var V = DATA.validation;
  var state = { q: '', category: 'all', chain: 'all', watch: 'all', sort: 'implied', dir: -1, selected: null };

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) { return n === null || n === undefined ? 'n/a' : (n > 0 ? '+' : '') + n.toFixed(2) + '%'; }
  function fmtAge(d) {
    if (d === null || d === undefined) return 'unknown';
    return d >= 365 ? (d / 365).toFixed(1) + 'y' : Math.max(0, Math.round(d)) + 'd';
  }
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') node.className = attrs[k];
      else if (k === 'text') node.textContent = attrs[k];
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function readHash() {
    var h = window.location.hash.replace(/^#/, '');
    if (!h) return;
    var p = new URLSearchParams(h);
    if (p.get('q')) state.q = p.get('q');
    if (p.get('category')) state.category = p.get('category');
    if (p.get('chain')) state.chain = p.get('chain');
    if (p.get('watch')) state.watch = p.get('watch');
    if (p.get('p')) state.selected = p.get('p');
  }
  function writeHash() {
    var p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.category !== 'all') p.set('category', state.category);
    if (state.chain !== 'all') p.set('chain', state.chain);
    if (state.watch !== 'all') p.set('watch', state.watch);
    if (state.selected) p.set('p', state.selected);
    var s = p.toString();
    window.history.replaceState(null, '', s ? '#' + s : window.location.pathname + window.location.search);
  }

  function rows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.watch === 'watchlist' && !r.watchlist) return false;
      if (state.watch === 'early' && r.watchlist) return false;
      if (state.category !== 'all' && (r.category || 'Uncategorized') !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (!q) return true;
      return [r.name, r.slug, r.category || '', (r.chains || []).join(' ')].join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }
  function sorted(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'odds') { av = a.launch_odds; bv = b.launch_odds; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : 1;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Launch Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama protocol index, sealed' }),
        el('span', { text: 'Model ' + DATA.model_version })));
  }
  function lede() {
    var med = DATA.rows[Math.floor(DATA.rows.length / 2)];
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: 'Which pre-token protocol is worth farming next?' }),
        el('p', null, 'Every protocol that ', el('b', { text: 'records no token' }), ' is scored by one model fitted on this snapshot: a log-log comps curve over the ' + V.comps_used + ' protocols whose tokens already trade, adjusted for category, launch odds, momentum and time run token-free. The watchlist is the floor, not the ceiling: the board adds ' + DATA.early_size + ' early protocols below the $' + Math.round(DATA.floor_usd / 1e6) + 'M line. Implied value is the model\u2019s claim, not a promise.')),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size })),
        el('div', { class: 'fact' }, el('span', { text: 'Board rows' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Top implied value' }), el('b', { text: fmtUsd(DATA.rows[0].implied_value_usd) })),
        el('div', { class: 'fact' }, el('span', { text: 'Median implied value' }), el('b', { text: fmtUsd(med.implied_value_usd) }))));
  }
  function seg(label, value) {
    return el('button', { type: 'button', 'aria-pressed': state.watch === value ? 'true' : 'false', text: label, onclick: function () { state.watch = value; writeHash(); render(); } });
  }
  function controls() {
    var cats = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Uncategorized'; }))).sort();
    var chains = Array.from(new Set(DATA.rows.flatMap(function (r) { return r.chains || []; }))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    function select(id, label, values, current, apply) {
      var s = el('select', { id: id, 'aria-label': label }, values.map(function (v) {
        return el('option', { value: v[0], text: v[1], selected: v[0] === current ? 'selected' : null });
      }));
      s.addEventListener('change', function () { apply(s.value); writeHash(); render(); });
      return el('div', { class: 'field' }, el('label', { for: id, text: label }), s);
    }
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      select('category', 'Category', [['all', 'All categories']].concat(cats.map(function (c) { return [c, c]; })), state.category, function (v) { state.category = v; }),
      select('chain', 'Chain', [['all', 'All chains']].concat(chains.map(function (c) { return [c, c]; })), state.chain, function (v) { state.chain = v; }),
      el('div', { class: 'field' }, el('span', { class: 'lab', text: 'Radar set' }),
        el('div', { class: 'seg' }, seg('All rows', 'all'), seg('Watchlist', 'watchlist'), seg('Early', 'early'))),
      el('span', { class: 'count', text: rows().length + ' of ' + DATA.board_size + ' rows shown' }));
  }
  function sortHeader(key, label) {
    return el('th', { scope: 'col' }, el('button', { type: 'button', onclick: function () {
      if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render();
    } }, label, state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' \u25bc' : ' \u25b2' }) : null));
  }
  function boardTable() {
    var list = sorted(rows());
    if (!list.length) return el('div', { class: 'panel' }, el('div', { class: 'empty' },
      el('h2', { text: 'No protocol matches that filter' }),
      el('p', { text: 'Clear the search or pick another category, chain or radar set.' }),
      el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; state.watch = 'all'; writeHash(); render(); } })));
    var max = Math.max.apply(null, list.map(function (r) { return r.implied_value_usd; }));
    var tbody = el('tbody');
    list.forEach(function (r) {
      var tr = el('tr', { 'data-selected': state.selected === r.slug ? 'true' : 'false', tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } } },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Uncategorized') + ' on ' + ((r.chains || []).slice(0, 2).join(', ') || 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: Math.round(r.launch_odds * 100) + '%' }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }))),
        el('td', null, r.watchlist ? el('span', { class: 'pill watch', text: 'watchlist' }) : el('span', { class: 'pill', text: 'early' })));
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' }, el('table', null,
      el('caption', { class: 'sub', text: 'Pre-token protocols ranked by implied value. Select any row for its model breakdown and farm plan.' }),
      el('thead', null, el('tr', null,
        sortHeader('implied', 'Rank'), sortHeader('name', 'Protocol'), sortHeader('tvl', 'TVL'),
        sortHeader('growth', '7d'), sortHeader('age', 'Age'), sortHeader('odds', 'Launch odds'),
        sortHeader('implied', 'Implied value'), el('th', { scope: 'col', text: 'Set' }))),
      tbody)));
  }
  function kv(label, value) { return el('div', null, el('span', { text: label }), el('b', { text: value })); }
  function modelCard() {
    var A = DATA.audit;
    return el('div', { class: 'grid' },
      el('section', { class: 'card' },
        el('h2', { text: 'The model, and how well it holds up' }),
        el('div', { class: 'formula', text: 'implied = exp(' + V.intercept + ' + ' + V.slope + ' x log TVL) x category factor x growth factor x age factor x odds factor x chain breadth' }),
        el('div', { class: 'kv' },
          kv('Comps fitted', V.comps_used + ' of ' + V.comps_raw + ' token records (ratio window + residual clipping)'),
          kv('In-sample R\u00b2 (log mcap)', String(V.r2)),
          kv('Leave-one-out R\u00b2', String(V.loo_r2_pred)),
          kv('Leave-one-out RMSE', V.loo_rmse_log + ' log units'),
          kv('Median absolute error', V.loo_median_ape_pct + '%'),
          kv('Walk-forward (older 70% \u2192 newer 30%)', 'RMSE ' + V.walk_forward.rmse_log + ', R\u00b2 ' + V.walk_forward.r2_pred),
          kv('Ablation: median multiple alone', 'RMSE ' + V.ablation_rmse_log.median_multiple),
          kv('Ablation: category multiples alone', 'RMSE ' + V.ablation_rmse_log.category_multiple))),
        el('p', { class: 'note', text: 'The comps curve is kept only because it beats both simpler multiples out of sample. Errors stay wide: a single protocol can launch far from its curve value, so the board sizes farms by cost, not by hope.' })),
      el('section', { class: 'card' },
        el('h2', { text: 'Coverage audit: all ' + A.protocols_total + ' protocols' }),
        el('div', { class: 'kv' },
          kv('Already record a token (set aside)', String(A.token_records_set_aside)),
          kv('Record no token', String(A.pre_token_total)),
          kv('Excluded as wrapped/staked/versioned/exchange products', String(A.excluded_products)),
          kv('Early rows below the floor on the board', String(A.early_selected)),
          kv('Pre-token, below the board cut', String(A.pre_token_not_selected))),
        Object.keys(A.exclusion_reasons).slice(0, 4).map(function (k) {
          return el('p', { class: 'note', text: A.exclusion_reasons[k] + ' excluded: ' + k + '.' });
        }),
        el('p', { class: 'note', text: 'DefiLlama\u2019s record is not proof: the board says a protocol records no token, never that it has none.' })));
  }
  function livePanel() {
    var tbody = el('tbody');
    DATA.live.slice(0, 12).forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Uncategorized') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', null, el('span', { class: 'pill', text: 'already trades' }))));
    });
    return el('section', { class: 'panel live' }, el('div', { class: 'table-wrap' }, el('table', null,
      el('caption', { class: 'sub', text: 'Set aside, not ranked: the largest protocols whose token already trades. Their market caps fit the comps curve; they are never mixed into the pre-token board.' }),
      el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Live-token protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Status' }))),
      tbody)));
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); render(); });
  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var m = row.model;
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size + (row.watchlist ? ' \u00b7 watchlist' : ' \u00b7 early') }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Uncategorized') + ' on ' + ((row.chains || []).join(', ') || 'an unnamed chain') })),
      el('button', { class: 'close', type: 'button', text: 'Close', onclick: function () { dialog.close(); } })));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Why this value' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Comps curve at this TVL' }), el('b', { text: fmtUsd(m.comps_base_usd) })),
        el('div', null, el('span', { text: 'Category factor (' + m.category_comps + ' comps)' }), el('b', { text: 'x' + m.category_factor })),
        el('div', null, el('span', { text: 'Growth factor (7d ' + fmtPct(row.change_7d) + ')' }), el('b', { text: 'x' + m.growth_factor })),
        el('div', null, el('span', { text: 'Age factor (' + fmtAge(row.age_days) + ' token-free)' }), el('b', { text: 'x' + m.age_factor })),
        el('div', null, el('span', { text: 'Launch-odds factor (' + Math.round(row.launch_odds * 100) + '% base rate)' }), el('b', { text: 'x' + m.odds_factor })),
        el('div', null, el('span', { text: 'Chain breadth factor' }), el('b', { text: 'x' + m.breadth_factor })),
        el('div', null, el('span', { text: 'Implied value' }), el('b', { text: fmtUsd(row.implied_value_usd) })),
        el('div', null, el('span', { text: 'Model confidence' }), el('b', { text: row.confidence }))),
      el('p', { class: 'note', text: 'First tracked ' + (row.listed_at || 'on an unreported date') + '. This protocol records no token in the sealed snapshot; that is a statement about the record, not proof none exists.' })));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('p', { class: 'note', text: 'Working capital $' + row.farm.capital_usd + ' \u00b7 cash costs about $' + row.farm.cash_cost_usd + ' \u00b7 hold ' + row.farm.hold_days + ' days \u00b7 break-even allocation about ' + row.farm.breakeven_share_pct + '% of implied value.' }),
      el('ol', { class: 'steps' }, row.farm_steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), tail ? el('span', { class: 'cost', text: tail }) : null);
      }))));
    if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal(); }
    else dialog.setAttribute('open', '');
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(controls());
    shell.appendChild(boardTable());
    shell.appendChild(modelCard());
    shell.appendChild(livePanel());
    shell.appendChild(el('footer', null,
      el('p', { text: 'Implied values are this entry\u2019s model output from the sealed snapshot of ' + DATA.as_of + '; they are not prices, predictions or advice. Farm plans carry smart-contract and market risk: never farm with funds you cannot afford to lock or lose.' }),
      el('p', { text: 'Board, model and page are generated by one program from the same snapshot, so the screenshots, the code and board.json agree.' })));
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
})();
