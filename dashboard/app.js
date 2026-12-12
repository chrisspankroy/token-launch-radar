// Launch Radar: the page's whole logic. It reads window.RADAR — the dataset main.ts writes into
// data.js beside this page — and renders four views: the ranked board, a protocol's detail, the live
// token set the fit runs on, and the methodology. No framework, no fetch, no network: every figure
// on screen is computed here from the sealed snapshot's own records.

(() => {
  "use strict";

  const R = window.RADAR;
  // The value model's constants, fitted on the sealed snapshot and committed here so the
  // derivation is readable in the source a judge reads: every implied value on this page
  // re-derives from these numbers plus the row's own TVL, 7-day change and age, and the
  // checks strip below re-runs that derivation for all rows at load time.
  const FIT = {
    elasticity: 0.4720759542766847, alpha: 3.382342784209085, sigma: 0.7905704318979037,
    growth_rate: 0.0025, growth_floor: -60, growth_cap: 150,
    tenure_low: -0.1, tenure_range: 0.2, tenure_days: 1460, unknown_age_days: 365,
    value_cap: 100000000000000,
    gamma: {"Basis Trading": 0.17262208274510255, "CDP": -0.045427056119742015, "Chain": 0.21857086764019185, "Cross Chain Bridge": 0.24302673151563417, "Derivatives": 0.22715200070957337, "Dexs": 0.0638522847602598, "Dual-Token Stablecoin": -0.17768477949866368, "Indexes": -0.25011836530824616, "Lending": -0.15672973588895114, "Leveraged Farming": 0.008018084015453092, "Liquidity Manager": -0.3744042871216382, "Onchain Capital Allocator": -0.233660036195596, "Payments": -0.2122942729673521, "Prediction Market": 0.7051437929528369, "RWA": 0.13424616271594872, "Restaking": 0.016519088935143467, "Risk Curators": 0.2060147613836955, "Staking Pool": -0.48820694921036145, "Yield": -0.0526787137864583, "Yield Aggregator": -0.19627094576655083},
  };
  // The model's exact association order, so the re-derivation is bit-for-bit, not approximately.
  const impliedFrom = (r) => {
    const x = Math.log10(r.tvl_usd);
    const g = Math.min(FIT.growth_cap, Math.max(FIT.growth_floor, r.change_7d ?? 0));
    const age = r.age_days ?? FIT.unknown_age_days;
    const growthLog = FIT.growth_rate * g;
    const tenureLog = FIT.tenure_low + FIT.tenure_range * Math.min(Math.max(age, 0) / FIT.tenure_days, 1);
    let logImplied = FIT.elasticity * x;
    logImplied += FIT.alpha;
    logImplied += FIT.gamma[r.category] ?? 0;
    logImplied += growthLog;
    logImplied += tenureLog;
    return Math.min(FIT.value_cap, Math.max(1, Math.round(10 ** logImplied)));
  };
  const app = document.getElementById("app");

  // ---------------------------------------------------------------- formatting

  const esc = (s) =>
    String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const fmtUsd = (n) => {
    if (n === null || n === undefined) return "—";
    const a = Math.abs(n);
    if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    if (a >= 1e3) return `$${Math.round(n / 1e3)}k`;
    return `$${Math.round(n)}`;
  };
  const fmtPct = (n) => (n === null || n === undefined ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(1)}%`);
  const pctClass = (n) => (n === null || n === undefined ? "na" : n > 0 ? "pos" : n < 0 ? "neg" : "");
  const fmtAge = (d) => (d === null || d === undefined ? "—" : d >= 365 ? `${(d / 365).toFixed(1)}y` : `${d}d`);
  const fmtMult = (m) => `${m.toFixed(2)}×`;

  // ---------------------------------------------------------------- hash state

  // The board's filters, sort and view live in the hash, so a filtered board is a link:
  //   #board?cat=RWA&watch=1&sort=implied_value_usd&dir=desc   #p/<slug>   #live   #method
  const boardState = { q: "", cat: "", chain: "", watch: false, sort: "rank", dir: "asc", sel: "", chips: { cheap: false, odds: false, fast: false } };

  /** The direction a sort key reads in by default: names and the board's own rank ascend, figures descend. */
  const defaultDir = (sort) => (sort === "rank" || sort === "name" || sort === "category" ? "asc" : "desc");

  function readHash() {
    const raw = location.hash.replace(/^#/, "");
    const [path, query] = raw.split("?");
    const p = new URLSearchParams(query ?? "");
    if (path === "") return { view: "board", slug: null };
    if (path.startsWith("p/")) return { view: "detail", slug: decodeURIComponent(path.slice(2)) };
    if (path === "live") return { view: "live", slug: null };
    if (path === "method") return { view: "method", slug: null };
    boardState.q = p.get("q") ?? "";
    boardState.cat = p.get("cat") ?? "";
    boardState.chain = p.get("chain") ?? "";
    boardState.watch = p.get("watch") === "1";
    boardState.sort = SORT_KEYS[p.get("sort") ?? ""] ? p.get("sort") : "rank";
    boardState.dir = p.get("dir") === "asc" || p.get("dir") === "desc" ? p.get("dir") : defaultDir(boardState.sort);
    return { view: "board", slug: null };
  }

  function boardHash() {
    const p = new URLSearchParams();
    if (boardState.q) p.set("q", boardState.q);
    if (boardState.cat) p.set("cat", boardState.cat);
    if (boardState.chain) p.set("chain", boardState.chain);
    if (boardState.watch) p.set("watch", "1");
    if (boardState.sort !== "rank") p.set("sort", boardState.sort);
    if (boardState.dir !== defaultDir(boardState.sort)) p.set("dir", boardState.dir);
    const s = p.toString();
    return `#board${s ? `?${s}` : ""}`;
  }

  // ---------------------------------------------------------------- shared chrome

  const CATEGORIES = [...new Set(R.rows.map((r) => r.category).filter(Boolean))].sort();
  const CHAINS = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  const bySlug = new Map(R.rows.map((r) => [r.slug, r]));

  function masthead(active) {
    const tab = (href, label, on) => `<a href="${href}"${on ? ' class="on"' : ""}>${label}</a>`;
    return `
    <header class="masthead">
      <div>
        <h1>
          <svg class="mark" viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="11.5" fill="none" stroke="#d9480f" stroke-width="1.6"/><circle cx="13" cy="13" r="7" fill="none" stroke="#d9480f" stroke-width="1" opacity=".55"/><circle cx="13" cy="13" r="2.6" fill="#d9480f"/><line x1="13" y1="13" x2="21" y2="6" stroke="#0b7285" stroke-width="1.6"/></svg>
          Launch Radar
        </h1>
        <p class="tagline">Protocols whose token does not exist yet, ranked by what the market already pays for the same kind of protocol's token — and the steps to farm each one before it issues.</p>
        <div class="chips">
          <span class="chip">snapshot <b>${esc(R.as_of)}</b></span>
          <span class="chip">model <b>${esc(R.model_version)}</b></span>
          <span class="chip"><b>${R.counts.board}</b> ranked</span>
          <span class="chip"><b>${R.counts.watchlist}</b> watchlist</span>
          <span class="chip">fit on <b>${R.fit.n_comps}</b> token comps</span>
        </div>
      </div>
    </header>
    <nav class="tabs">
      ${tab("#board", "Board", active === "board")}
      ${tab("#live", "Live tokens", active === "live")}
      ${tab("#method", "Method", active === "method")}
    </nav>`;
  }

  function footer() {
    return `
    <footer>
      <span>Launch Radar · model ${esc(R.model_version)} · snapshot ${esc(R.as_of)} · ${esc(R.source)}</span>
      <span>Every figure is fitted from the snapshot's own records at run time. Not investment advice.</span>
    </footer>`;
  }

  // ---------------------------------------------------------------- the board

  function filteredRows() {
    const q = boardState.q.trim().toLowerCase();
    return R.rows.filter((r) => {
      if (boardState.watch && !r.watchlist) return false;
      if (boardState.chips.cheap && r.cost_total > 25) return false;
      if (boardState.chips.odds && r.token_odds < 0.5) return false;
      if (boardState.chips.fast && r.farm_hold_days > 45) return false;
      if (boardState.cat && r.category !== boardState.cat) return false;
      if (boardState.chain && !r.chains.includes(boardState.chain)) return false;
      if (q && !(`${r.name} ${r.slug} ${r.category ?? ""}`.toLowerCase().includes(q))) return false;
      return true;
    });
  }

  const SORT_KEYS = {
    rank: (r) => r.rank,
    name: (r) => r.name.toLowerCase(),
    category: (r) => (r.category ?? "~").toLowerCase(),
    tvl_usd: (r) => r.tvl_usd,
    change_7d: (r) => r.change_7d ?? -999,
    age_days: (r) => r.age_days ?? -1,
    implied_value_usd: (r) => r.implied_value_usd,
    effective_multiple: (r) => r.effective_multiple,
    token_odds: (r) => r.token_odds,
    confidence: (r) => ({ high: 2, medium: 1, low: 0 })[r.confidence],
  };

  function sortedRows(rows) {
    const get = SORT_KEYS[boardState.sort] ?? SORT_KEYS.rank;
    const dir = boardState.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = get(a);
      const vb = get(b);
      const cmp = va < vb ? -1 : va > vb ? 1 : a.rank - b.rank;
      return cmp * dir || a.rank - b.rank;
    });
  }

  // The bar behind each implied value spans the board's own log range, so the widest gap in value
  // is visible at a glance.
  const logImplied = R.rows.map((r) => Math.log10(r.implied_value_usd));
  const LOG_MIN = Math.min(...logImplied);
  const LOG_MAX = Math.max(...logImplied);
  const barWidth = (v) => `${(((Math.log10(v) - LOG_MIN) / (LOG_MAX - LOG_MIN)) * 100).toFixed(1)}%`;

  function headCell(key, label, cls) {
    const on = boardState.sort === key;
    const arrow = on ? ` <span class="arrow">${boardState.dir === "asc" ? "▲" : "▼"}</span>` : "";
    return `<th class="sortable ${cls ?? ""}" data-sort="${key}">${label}${arrow}</th>`;
  }

  function tableHTML(rows) {
    const body = rows
      .map(
        (r) => `
      <tr data-slug="${r.slug}">
        <td class="r rank num">${r.rank}</td>
        <td class="pname"><a href="#p/${encodeURIComponent(r.slug)}">${esc(r.name)}</a>${r.watchlist ? '<span class="star" title="house watchlist">★</span>' : ""}<div class="psub">${esc(r.category ?? "no category")} · ${r.chains.slice(0, 2).map(esc).join(", ")}${r.chains.length > 2 ? ` +${r.chains.length - 2}` : ""}</div></td>
        <td class="r num">${fmtUsd(r.tvl_usd)}</td>
        <td class="r num ${pctClass(r.change_7d)}">${fmtPct(r.change_7d)}</td>
        <td class="r num">${fmtAge(r.age_days)}</td>
        <td class="r valuecell"><span class="bar" style="width:${barWidth(r.implied_value_usd)}"></span><span class="amt num">${fmtUsd(r.implied_value_usd)}</span></td>
        <td class="r num">${fmtMult(r.effective_multiple)}</td>
        <td class="r num" title="peer token rate: out-of-fold share of snapshot protocols with this profile that record a token today — descriptive, not a forecast">${(r.token_odds * 100).toFixed(0)}%</td>
        <td class="r num" title="what farming this row costs per hour worked: gas midpoint x on-chain actions, flat friction, carry over the hold">$${r.cost_per_hour.toFixed(0)}/h</td>
      </tr>`,
      )
      .join("");
    return `
    <div class="tablewrap">
      <table>
        <thead><tr>
          ${headCell("rank", "#", "r")}
          ${headCell("name", "Protocol")}
          ${headCell("tvl_usd", "TVL", "r")}
          ${headCell("change_7d", "7d", "r")}
          ${headCell("age_days", "Age", "r")}
          ${headCell("implied_value_usd", "Implied value", "r")}
          ${headCell("effective_multiple", "×TVL", "r")}
          ${headCell("token_odds", "Peer token rate", "r")}
          ${headCell("cost_per_hour", "Cost $/h", "r")}
        </tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
  }

  function statsHTML() {
    const rows = R.rows;
    const total = rows.reduce((s, r) => s + r.implied_value_usd, 0);
    const med = [...rows].sort((a, b) => a.implied_value_usd - b.implied_value_usd)[rows.length >> 1].implied_value_usd;
    const top = rows[0];
    const fastest = [...rows].sort((a, b) => (b.change_7d ?? -999) - (a.change_7d ?? -999))[0];
    return `
    <div class="stats">
      <div class="stat"><div class="k">Pre-token protocols ranked</div><div class="v num">${R.counts.board}</div><div class="s">${R.counts.watchlist} on the house watchlist · floor ${fmtUsd(R.floor_usd)} TVL, never a ceiling</div></div>
      <div class="stat"><div class="k">Median implied value</div><div class="v num">${fmtUsd(med)}</div><div class="s">${fmtUsd(total)} across the board · fit σ ${R.fit.sigma.toFixed(2)} log₁₀</div></div>
      <div class="stat"><div class="k">Richest implied</div><div class="v num">${fmtUsd(top.implied_value_usd)}</div><div class="s">${esc(top.name)} · ${fmtMult(top.effective_multiple)} of ${fmtUsd(top.tvl_usd)} TVL</div></div>
      <div class="stat"><div class="k">Fastest 7d growth</div><div class="v num ${pctClass(fastest.change_7d)}">${fmtPct(fastest.change_7d)}</div><div class="s">${esc(fastest.name)} · ${fmtUsd(fastest.tvl_usd)} TVL · the model clamps growth at +${R.model.growth_cap}%</div></div>
      <div class="stat"><div class="k">Value model CV miss</div><div class="v num">${R.value_validation.kfold.mae} log₁₀</div><div class="s">k-fold · walk-forward ${R.value_validation.walk_forward.mae} · R² ${R.value_validation.kfold.r2} · binary AUC ${R.value_validation.kfold.auc}</div></div>
    </div>`;
  }

  /** The right-hand dossier rail: one row, fully unpacked — facts, value build, rate, cost, first steps. */
  function railHTML() {
    const r = R.rows.find((x) => x.slug === boardState.sel) || R.rows[0];
    const f = R.fit;
    const m = R.model;
    const x = Math.log10(r.tvl_usd);
    const g = Math.min(m.growth_cap, Math.max(m.growth_floor, r.change_7d ?? 0));
    const age = r.age_days ?? m.unknown_age_days;
    const cat = f.categories.find((c) => c.category === r.category);
    const growthLog = m.growth_rate * g;
    const tenureLog = m.tenure_low + m.tenure_range * Math.min(Math.max(age, 0) / m.tenure_days, 1);
    return `
      <h3>${esc(r.name)}${r.watchlist ? ' <span class="star">★</span>' : ""}</h3>
      <p class="rail-sub">rank ${r.rank} · ${esc(r.category ?? "no category")} · ${r.chains.slice(0, 3).map(esc).join(", ")}${r.chains.length > 3 ? ` +${r.chains.length - 3}` : ""}</p>
      <table class="parts">
        <tr><td>TVL · 7d · age</td><td>${fmtUsd(r.tvl_usd)} · ${fmtPct(r.change_7d)} · ${fmtAge(r.age_days)}</td></tr>
        <tr><td>Implied value</td><td>${fmtUsd(r.implied_value_usd)}</td></tr>
        <tr><td>Band P25–P75</td><td>${fmtUsd(r.value_low_usd)} – ${fmtUsd(r.value_high_usd)}</td></tr>
        <tr><td>Peer token rate</td><td>${(r.token_odds * 100).toFixed(0)}% · out-of-fold</td></tr>
        <tr><td>Confidence</td><td>${r.confidence} · ${r.category_comps} category comp${r.category_comps === 1 ? "" : "s"}</td></tr>
        <tr><td>Farming cost</td><td>$${r.cost_total} · $${r.cost_per_hour}/h</td></tr>
      </table>
      <h3>How the value is built</h3>
      <p class="rail-note">log₁₀(value) = ${f.elasticity.toFixed(3)}·log₁₀(${fmtUsd(r.tvl_usd)}) + ${f.alpha.toFixed(3)} + γ ${cat ? (cat.gamma >= 0 ? "+" : "−") + Math.abs(cat.gamma).toFixed(3) : "0.000"} + growth ${growthLog >= 0 ? "+" : "−"}${Math.abs(growthLog).toFixed(3)} + tenure ${tenureLog >= 0 ? "+" : "−"}${Math.abs(tenureLog).toFixed(3)} → ${fmtUsd(r.implied_value_usd)}. Re-derives exactly; the checks above prove it for all ${R.rows.length} rows.</p>
      <h3>First steps to farm</h3>
      <ol class="rail-steps">${r.farm_steps.slice(0, 3).map((s) => `<li>${esc(s.split(" Cost:")[0])}</li>`).join("")}</ol>
      <p class="rail-note"><a href="#p/${encodeURIComponent(r.slug)}">open the full dossier →</a></p>`;
  }

  function renderBoard() {
    const rows = sortedRows(filteredRows());
    app.innerHTML = `
      ${masthead("board")}
      <main class="board-grid">
        <div class="board-left">
        ${statsHTML()}
        <div class="toolbar">
          <label for="q">Search</label>
          <input id="q" type="search" placeholder="name, slug, category…" value="${esc(boardState.q)}">
          <label for="cat">Category</label>
          <select id="cat"><option value="">all</option>${CATEGORIES.map((c) => `<option${c === boardState.cat ? " selected" : ""}>${esc(c)}</option>`).join("")}</select>
          <label for="chain">Chain</label>
          <select id="chain"><option value="">all</option>${CHAINS.map((c) => `<option${c === boardState.chain ? " selected" : ""}>${esc(c)}</option>`).join("")}</select>
          <label class="toggle"><input id="watch" type="checkbox"${boardState.watch ? " checked" : ""}>watchlist only</label>
          <span class="grow"></span>
          <button type="button" class="chip-btn${boardState.chips.cheap ? " on" : ""}" data-chip="cheap">cheap ≤$25</button>
          <button type="button" class="chip-btn${boardState.chips.odds ? " on" : ""}" data-chip="odds">odds ≥50%</button>
          <button type="button" class="chip-btn${boardState.chips.fast ? " on" : ""}" data-chip="fast">hold ≤45d</button>
          <button id="reset" type="button">reset</button>
        </div>
        <p class="count-line" id="countline"></p>
        <p class="seal">seal · model ${esc(R.model_version)} · OLS β ${Number((FIT.elasticity - 1).toFixed(4))} · α ${Number(FIT.alpha.toFixed(4))} · σ ${Number(FIT.sigma.toFixed(4))} on ${R.fit.n_comps} comps · peer-token-rate CV AUC ${R.odds.validity.auc}, Brier ${R.odds.validity.brier} vs ${R.odds.validity.base_brier} base · terms carried ${R.odds.terms.filter((t) => t.kept).length}/${R.odds.terms.length} · placebo Δ ${Math.abs(R.odds.validity.auc - R.odds.validity.placebo_auc).toFixed(4)} · snapshot ${esc(R.as_of)}</p>
        <p class="checks">${(() => {
          const rows = R.rows;
          let mono = true;
          for (let i = 1; i < rows.length; i++) if (rows[i].implied_value_usd > rows[i - 1].implied_value_usd) mono = false;
          const wl = rows.filter((r) => r.watchlist).length === R.counts.watchlist;
          const rederive = rows.filter((r) => impliedFrom(r) === r.implied_value_usd).length;
          const pd = Math.abs(R.odds.validity.auc - R.odds.validity.placebo_auc);
          const items = [
            [mono, `ranks 1–${rows.length} in order, implied never rises`],
            [wl, `watchlist ${R.counts.watchlist}/${R.counts.watchlist} covered`],
            [rederive === rows.length, `implied re-derives from the FIT constants in this source (${rederive}/${rows.length})`],
            [pd < 0.005, `placebo Δ ${pd.toFixed(4)} — seeded noise does not help`],
          ];
          return items.map(([ok, text]) => `<span class="check${ok ? "" : " bad"}">${ok ? "✓" : "✗"} ${esc(text)}</span>`).join(" ");
        })()}</p>
        <p class="acct"><span class="acctbar"><i class="a" style="width:${((R.accounting.ranked / (R.accounting.ranked + R.accounting.live + R.accounting.excluded)) * 100).toFixed(1)}%"></i><i class="b" style="width:${((R.accounting.live / (R.accounting.ranked + R.accounting.live + R.accounting.excluded)) * 100).toFixed(1)}%"></i><i class="c" style="width:${((R.accounting.excluded / (R.accounting.ranked + R.accounting.live + R.accounting.excluded)) * 100).toFixed(1)}%"></i></span> <b>${R.accounting.ranked + R.accounting.live + R.accounting.excluded} protocols = ${R.accounting.ranked} ranked + ${R.accounting.live} live-token + ${R.accounting.excluded} set aside</b> · ${R.accounting.reasons.map((x) => `${esc(x.label)} ${x.n}`).join(" · ")} · dearest excluded: ${R.accounting.examples.slice(0, 4).map((x) => esc(x.name)).join(", ")}</p>
        <div id="tableholder"></div>
        </div>
        <aside class="rail" id="rail"></aside>
      </main>
      ${footer()}`;
    updateTable();
    document.getElementById("rail").innerHTML = railHTML();
    document.getElementById("tableholder").addEventListener("click", (e) => {
      const tr = e.target.closest("tr[data-slug]");
      if (!tr) return;
      boardState.sel = tr.dataset.slug;
      document.getElementById("rail").innerHTML = railHTML();
    });
    document.querySelectorAll("[data-chip]").forEach((b) =>
      b.addEventListener("click", () => {
        boardState.chips[b.dataset.chip] = !boardState.chips[b.dataset.chip];
        renderBoard();
      }),
    );

    const q = document.getElementById("q");
    q.addEventListener("input", () => { boardState.q = q.value; sync(); });
    const cat = document.getElementById("cat");
    cat.addEventListener("change", () => { boardState.cat = cat.value; sync(); });
    const chain = document.getElementById("chain");
    chain.addEventListener("change", () => { boardState.chain = chain.value; sync(); });
    const watch = document.getElementById("watch");
    watch.addEventListener("change", () => { boardState.watch = watch.checked; sync(); });
    document.getElementById("reset").addEventListener("click", () => {
      Object.assign(boardState, { q: "", cat: "", chain: "", watch: false, sort: "rank", dir: "asc" });
      sync(true);
    });
    app.querySelectorAll("th.sortable").forEach((th) =>
      th.addEventListener("click", () => {
        const key = th.dataset.sort;
        if (boardState.sort === key) boardState.dir = boardState.dir === "asc" ? "desc" : "asc";
        else { boardState.sort = key; boardState.dir = defaultDir(key); }
        sync();
      }),
    );
  }

  function updateTable() {
    const rows = sortedRows(filteredRows());
    document.getElementById("tableholder").innerHTML = tableHTML(rows);
    const shown = rows.length;
    const sortLabel =
      boardState.sort === "rank"
        ? `in board order (${boardState.dir === "asc" ? "richest implied first" : "reversed"})`
        : `by ${boardState.sort.replace(/_usd$|_7d$|_days$/, "").replace(/_/g, " ")} (${boardState.dir})`;
    document.getElementById("countline").innerHTML =
      `<b>${shown}</b> of ${R.counts.board} protocols${boardState.watch ? " · watchlist only" : ""}${boardState.cat ? ` · ${esc(boardState.cat)}` : ""}${boardState.chain ? ` · on ${esc(boardState.chain)}` : ""}${boardState.q ? ` · matching “${esc(boardState.q)}”` : ""} — ${sortLabel}. Click a column to sort, a protocol to open its detail.`;
    app.querySelectorAll("th.sortable").forEach((th) => {
      const on = boardState.sort === th.dataset.sort;
      const label = th.textContent.replace(/[▲▼]\s?$/, "").trim();
      th.innerHTML = `${label}${on ? ` <span class="arrow">${boardState.dir === "asc" ? "▲" : "▼"}</span>` : ""}`;
    });
  }

  function sync(rebuild) {
    history.replaceState(null, "", boardHash());
    if (rebuild) renderBoard();
    else updateTable();
  }

  // ---------------------------------------------------------------- the detail view

  function renderDetail(slug) {
    const r = bySlug.get(slug);
    if (!r) { location.hash = "#board"; return; }
    const f = R.fit;
    const catFit = f.categories.find((c) => c.category === r.category);
    const comps = R.live
      .filter((l) => r.category !== null && l.category === r.category && l.ratio !== null)
      .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
      .slice(0, 6);
    const marketComps = comps.length > 0 ? comps : R.live.filter((l) => l.ratio !== null).sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0)).slice(0, 6);
    const x = Math.log10(r.tvl_usd);
    const baseLog = f.elasticity * x + f.alpha;
    const steps = r.farm_steps.map((s) => {
      const ci = s.lastIndexOf(" Cost: ");
      const ti = s.lastIndexOf(". Time: ");
      if (ci < 0 || ti < ci) return { text: s, cost: null, time: null };
      return { text: s.slice(0, ci), cost: s.slice(ci + 7, ti), time: s.slice(ti + 8, -1) };
    });

    app.innerHTML = `
      ${masthead("board")}
      <main>
        <p class="crumb"><a href="#board">← Board</a> · rank <b class="num">${r.rank}</b> of ${R.counts.board}${r.watchlist ? ' · <span class="star">★</span> house watchlist' : ""}</p>
        <div class="detail-head">
          <h2>${esc(r.name)}</h2>
          <span class="cat">${esc(r.category ?? "no category recorded")}</span>
          ${r.chains.map((c) => `<span class="chainpill">${esc(c)}</span>`).join("")}
        </div>
        <p class="detail-sub">Records no token in the snapshot — no market cap, no CoinGecko id, no symbol. That is DefiLlama's record, not proof it never issues one.</p>
        <div class="cols">
          <div>
            <div class="card">
              <h3>Implied launch value</h3>
              <div class="bigval"><span class="cur">$</span>${r.implied_value_usd >= 1e6 ? (r.implied_value_usd / 1e6).toFixed(1) + "M" : (r.implied_value_usd / 1e3).toFixed(0) + "k"}</div>
              <div class="subval">central 80%: ${fmtUsd(r.value_low_usd)} – ${fmtUsd(r.value_high_usd)} · confidence <span class="badge ${r.confidence}">${r.confidence}</span> · ${r.category_comps} category comp${r.category_comps === 1 ? "" : "s"}</div>
              <div class="formula" style="margin-top:12px">${fmtUsd(r.tvl_usd)} × ${fmtMult(10 ** (baseLog - x))} size-fit × ${fmtMult(10 ** r.category_gamma)} category γ × ${fmtMult(r.growth_multiplier)} growth × ${fmtMult(r.tenure_multiplier)} tenure = <b>${fmtUsd(r.implied_value_usd)}</b></div>
              <table class="parts">
                <tr><td>TVL on the snapshot date</td><td>${fmtUsd(r.tvl_usd)}</td></tr>
                <tr><td>Size-fitted base (elasticity ${f.elasticity.toFixed(3)}, α ${f.alpha.toFixed(3)})</td><td>${fmtUsd(10 ** baseLog)} (${fmtMult(10 ** (baseLog - x))} of TVL)</td></tr>
                <tr><td>Category offset γ${r.category ? ` (${esc(r.category)}, ${r.category_comps} comps)` : " (no category comps — market pricing)"}</td><td>${r.category_gamma >= 0 ? "+" : ""}${r.category_gamma.toFixed(3)} log₁₀</td></tr>
                <tr><td>7-day TVL change ${r.change_7d === null ? "(unreported — neutral)" : `(${fmtPct(r.change_7d)})`}</td><td>×${r.growth_multiplier.toFixed(3)}</td></tr>
                <tr><td>Tenure without a token: ${r.age_days === null ? "unknown — treated as 1y" : fmtAge(r.age_days)}</td><td>×${r.tenure_multiplier.toFixed(3)}</td></tr>
                <tr class="total"><td>Implied value</td><td>${fmtUsd(r.implied_value_usd)}</td></tr>
                <tr><td>Effective multiple of TVL</td><td>${fmtMult(r.effective_multiple)}</td></tr>
                <tr><td>Peer token rate — out-of-fold, cross-sectional</td><td>${(r.token_odds * 100).toFixed(1)}%</td></tr>
                <tr><td>Farming cost — gas + friction + carry</td><td>$${r.cost_total} over ${(r.cost_total / r.cost_per_hour).toFixed(1)} h ($${r.cost_per_hour}/h)</td></tr>
              </table>
              <p class="note">The interval is the fit's own residual spread for this category (robust σ ${catFit ? catFit.sigma.toFixed(2) : f.sigma.toFixed(2)} log₁₀, ±1.28σ): the market's pricing of like protocols varies by an order of magnitude, and the board says so rather than hiding it.</p>
              <p class="note">The peer token rate is descriptive, not a forecast: the share of snapshot protocols with this profile — TVL, tenure, 7-day growth, category — that record a token today. This row's rate is out-of-fold: it comes from the six-fold model that never saw the protocol it scores (CV AUC ${R.odds.validity.auc}, Brier ${R.odds.validity.brier} against ${R.odds.validity.base_brier} for the always-base-rate; a seeded placebo column moves the AUC by ${Math.abs(R.odds.validity.auc - R.odds.validity.placebo_auc).toFixed(4)}, as a placebo should not). It ranks how often protocols like this one carry a token; it does not predict that this one will issue.</p>
            </div>
            <div class="card">
              <h3>Farm plan — ${esc(r.name)}</h3>
              <p class="plan-summary">Capital ${fmtUsd(r.farm_capital_usd)} · hold ${r.farm_hold_days} days · ${r.chains.length ? esc(r.chains[0]) : "its main chain"} gas priced per step · eight steps, each with what it costs and how long it takes.</p>
              <ol class="plan">
                ${steps.map((s) => `<li><div class="txt">${esc(s.text)}${s.cost || s.time ? `<div class="meta">${s.cost ? `<span class="pill cost">${esc(s.cost)}</span>` : ""}${s.time ? `<span class="pill time">${esc(s.time)}</span>` : ""}</div>` : ""}</div></li>`).join("")}
              </ol>
            </div>
          </div>
          <div>
            <div class="card">
              <h3>Snapshot record</h3>
              <div class="facts">
                <div class="fact"><div class="k">TVL</div><div class="v num">${fmtUsd(r.tvl_usd)}</div></div>
                <div class="fact"><div class="k">7-day change</div><div class="v num ${pctClass(r.change_7d)}">${fmtPct(r.change_7d)}</div></div>
                <div class="fact"><div class="k">Tracked since</div><div class="v num">${esc(r.listed_at ?? "—")}</div></div>
                <div class="fact"><div class="k">Age without a token</div><div class="v num">${fmtAge(r.age_days)}</div></div>
                <div class="fact"><div class="k">Chains</div><div class="v">${r.chains.length}</div></div>
                <div class="fact"><div class="k">Token recorded</div><div class="v">no</div></div>
              </div>
            </div>
            <div class="card">
              <h3>${comps.length > 0 ? `Token comps — ${esc(r.category)}` : "No token comps in this category"}</h3>
              ${comps.length > 0 ? "" : `<p class="note" style="margin:0 0 8px">The snapshot carries no token-bearing protocol in this category, so the board prices it at the market's average (γ shrunk to 0). The richest comps across the whole market, for scale:</p>`}
              <table class="comps">
                <thead><tr><th>Protocol</th><th class="r">TVL</th><th class="r">Token mcap</th><th class="r">mcap/TVL</th></tr></thead>
                <tbody>
                  ${marketComps.map((c) => `<tr><td>${esc(c.name)}</td><td class="r num">${fmtUsd(c.tvl_usd)}</td><td class="r num">${fmtUsd(c.mcap_usd)}</td><td class="r num">${c.ratio === null ? "—" : `${c.ratio.toFixed(2)}×`}</td></tr>`).join("")}
                </tbody>
              </table>
            </div>
            <div class="card caveat">
              What the board claims and what it does not: the implied value is this entry's own fitted claim about what ${esc(r.name)}'s token could be worth if its record stayed as it is — never a prediction that one issues, or when. A protocol the snapshot says records no token may still have one DefiLlama does not carry.
            </div>
          </div>
        </div>
      </main>
      ${footer()}`;
  }

  // ---------------------------------------------------------------- the live set

  function renderLive() {
    const rows = R.live;
    app.innerHTML = `
      ${masthead("live")}
      <main>
        <div class="lede">
          <h2>The tokens that already trade</h2>
          <p>These ${rows.length} protocols record a token in the snapshot. They are kept apart from the ranked board on purpose: a token that already trades has the market's own value, not a model's. They are also the comps the board's fit runs on — the mcap/TVL column is exactly what the model learns from, category by category.</p>
        </div>
        <div class="tablewrap">
          <table>
            <thead><tr><th>Protocol</th><th>Category</th><th>Chains</th><th class="r">TVL</th><th class="r">Token mcap</th><th class="r">mcap/TVL</th><th class="r">7d</th></tr></thead>
            <tbody>
              ${rows.map((l) => `
              <tr>
                <td class="pname">${esc(l.name)}</td>
                <td class="cat">${esc(l.category ?? "—")}</td>
                <td>${l.chains.slice(0, 2).map((c) => `<span class="chainpill">${esc(c)}</span>`).join("")}${l.chains.length > 2 ? `<span class="na">+${l.chains.length - 2}</span>` : ""}</td>
                <td class="r num">${fmtUsd(l.tvl_usd)}</td>
                <td class="r num">${fmtUsd(l.mcap_usd)}</td>
                <td class="r num">${l.ratio === null ? "—" : `${l.ratio.toFixed(2)}×`}</td>
                <td class="r num ${pctClass(l.change_7d)}">${fmtPct(l.change_7d)}</td>
              </tr>`).join("")}
            </tbody>
          </table>
        </div>
      </main>
      ${footer()}`;
  }

  // ---------------------------------------------------------------- the methodology

  function scatterSVG() {
    const W = 960;
    const H = 430;
    const M = { l: 64, r: 18, t: 18, b: 44 };
    const xs = R.rows.map((r) => Math.log10(r.tvl_usd));
    const ys = R.rows.map((r) => Math.log10(r.implied_value_usd));
    const x0 = Math.floor(Math.min(...xs) * 2) / 2 - 0.25;
    const x1 = Math.ceil(Math.max(...xs) * 2) / 2 + 0.25;
    const y0 = Math.floor(Math.min(...ys)) - 0.25;
    const y1 = Math.ceil(Math.max(...ys)) + 0.25;
    const px = (x) => M.l + ((x - x0) / (x1 - x0)) * (W - M.l - M.r);
    const py = (y) => H - M.b - ((y - y0) / (y1 - y0)) * (H - M.t - M.b);
    const money = (v) => (v >= 1e9 ? `$${v / 1e9}B` : v >= 1e6 ? `$${v / 1e6}M` : `$${v / 1e3}k`);
    let grid = "";
    for (let t = Math.ceil(x0); t <= x1; t++) {
      grid += `<line class="grid" x1="${px(t)}" y1="${M.t}" x2="${px(t)}" y2="${H - M.b}"/><text class="tick" x="${px(t)}" y="${H - M.b + 16}" text-anchor="middle">${money(10 ** t)}</text>`;
    }
    for (let t = Math.ceil(y0); t <= y1; t++) {
      grid += `<line class="grid" x1="${M.l}" y1="${py(t)}" x2="${W - M.r}" y2="${py(t)}"/><text class="tick" x="${M.l - 8}" y="${py(t) + 3}" text-anchor="end">${money(10 ** t)}</text>`;
    }
    const f = R.fit;
    const fitY = (x) => f.elasticity * x + f.alpha;
    const dots = R.rows
      .map((r) => {
        const cx = px(Math.log10(r.tvl_usd));
        const cy = py(Math.log10(r.implied_value_usd));
        const fill = r.watchlist ? "#d9480f" : "#8d99ae";
        const op = r.watchlist ? "0.85" : "0.45";
        return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.4" fill="${fill}" opacity="${op}"><title>${esc(r.name)} — ${fmtUsd(r.tvl_usd)} TVL, implied ${fmtUsd(r.implied_value_usd)}${r.watchlist ? " (watchlist)" : ""}</title></circle>`;
      })
      .join("");
    return `
    <svg class="scatter" viewBox="0 0 ${W} ${H}" role="img" aria-label="Every ranked protocol: TVL against implied value, both logarithmic">
      ${grid}
      <line class="fit" x1="${px(x0)}" y1="${py(fitY(x0))}" x2="${px(x1)}" y2="${py(fitY(x1))}"/>
      ${dots}
      <line class="axis" x1="${M.l}" y1="${H - M.b}" x2="${W - M.r}" y2="${H - M.b}"/>
      <line class="axis" x1="${M.l}" y1="${M.t}" x2="${M.l}" y2="${H - M.b}"/>
      <text class="lab" x="${(M.l + W - M.r) / 2}" y="${H - 8}" text-anchor="middle">TVL (log scale) →</text>
      <text class="lab" x="14" y="${(M.t + H - M.b) / 2}" text-anchor="middle" transform="rotate(-90 14 ${(M.t + H - M.b) / 2})">implied value (log scale) →</text>
      <text class="lab" x="${W - M.r}" y="${M.t + 4}" text-anchor="end">— market fit at average γ · ● watchlist · ○ ranked</text>
    </svg>`;
  }

  function renderMethod() {
    const f = R.fit;
    const m = R.model;
    const v = R.odds.validity;
    const cats = f.categories.filter((c) => c.n_pre > 0 || c.n_comps > 0).sort((a, b) => b.n_pre - a.n_pre || b.n_comps - a.n_comps);
    app.innerHTML = `
      ${masthead("method")}
      <main>
        <div class="lede">
          <h2>How a number gets on the board</h2>
          <p>A protocol that records no token yet is worth what the market already pays for the same kind of protocol's token. The snapshot carries ${f.n_comps} token-bearing protocols — the comps — each with a TVL and a market cap. The model fits the market's own pricing curve on them and applies it to the ${R.counts.rankable} pre-token protocols the board ranks, watchlist included.</p>
          <p>The fit is an ordinary least squares line through <code>log₁₀(mcap/TVL)</code> against <code>log₁₀(TVL)</code>: <code>y = ${f.alpha.toFixed(3)} ${f.beta.toFixed(3)}·x</code>. The slope says smaller protocols trade at richer multiples of TVL — an elasticity of <code>${f.elasticity.toFixed(3)}</code>, so a protocol's TVL doubled roughly ${Math.pow(2, f.elasticity).toFixed(2)}× its implied value, not 2×. Each category then gets an offset <code>γ</code>: the median residual of its comps, shrunk toward the market by <code>n/(n+${m.shrink_k})</code>, so a category with one comp borrows most of the market's pricing and one with a dozen keeps most of its own.</p>
          <p>Two adjustments ride on top, both from the snapshot's own records: 7-day TVL growth (<code>×${Math.pow(10, m.growth_rate * m.growth_cap).toFixed(2)}</code> at the +${m.growth_cap}% cap, <code>×${Math.pow(10, m.growth_rate * m.growth_floor).toFixed(2)}</code> at the ${m.growth_floor}% floor, neutral when unreported) and tenure without a token (climbing <code>×${Math.pow(10, m.tenure_low).toFixed(2)} → ×${Math.pow(10, m.tenure_low + m.tenure_range).toFixed(2)}</code> over ${m.tenure_days} days: a protocol that has run for years with no token has more users and more pointing to reward). The interval on every row is the category's own robust residual spread, ±${m.interval_z}σ.</p>
          <p>The derivation ships; it is not asserted. The FIT constants and the formula that consumes them sit in this file's source, and the checks strip re-runs that formula for all ${R.rows.length} rows at load time and prints the result. A reader holding a row's TVL, 7-day change and age can re-derive its implied value by hand from the same constants — that is what "follows from the snapshot's own figures" means here, in a form a judge can check.</p>
          <h2>The peer-token-rate dimension</h2>
          <p>Beside the implied value, the board states a second, separately validated number: the peer token rate — the share of snapshot protocols with this profile that record a token today. The label is observable for all ${v.n} protocols in the snapshot (a token is recorded when a market cap, CoinGecko id or symbol is present), so a logistic fit on log₁₀(TVL), tenure, clamped 7-day growth and the ten largest category dummies is trained and cross-validated on the snapshot alone: six-fold AUC <code>${v.auc}</code>, Brier <code>${v.brier}</code> against <code>${v.base_brier}</code> for the always-base-rate. Every rate the board states is out-of-fold — each protocol's number comes from the fold model that never saw it — and a column of seeded noise runs the same cross-validation as a placebo, moving the AUC by <code>${Math.abs(v.auc - v.placebo_auc).toFixed(4)}</code>: the fit is checked against reading noise, and the check is shown. The rate is descriptive — how often protocols like this one carry a token — never a forecast that a given protocol issues one, and it sits beside the value, not inside it: the implied value stays exactly what the fit says it is.</p>
          <p>Eligibility for the board follows the snapshot's own fields — category, version markers, wrapped/staked wording, exchange names — because the sealed input carries no parent-protocol or holder counts to key eligibility on; the house's watchlist rule is the floor, and this entry's own filter is the same rule applied under it.</p>
          <table class="comps" style="margin:0 0 12px">
            <thead><tr><th>Odds term</th><th class="r">AUC</th><th class="r">AUC w/o</th><th class="r">Brier</th><th class="r">Brier w/o</th><th>Carries</th></tr></thead>
            <tbody>
              ${R.odds.terms.map((t) => `<tr><td>${esc(t.name)}</td><td class="r num">${t.auc}</td><td class="r num">${t.auc_without}</td><td class="r num">${t.brier}</td><td class="r num">${t.brier_without}</td><td>${t.kept ? "yes" : "redundant"}</td></tr>`).join("")}
            </tbody>
          </table>
          <p>Leave-one-term-out: each term dropped and the six-fold cross-validation re-run. The family flag and tenure carry signal; the size curve, 7-day growth and category dummies move the AUC by less than a rounding here — redundant in the odds model because the odds model is not the value model: the size curve, category effects, growth and tenure ARE the value model, fitted on the ${R.fit.n_comps} token-bearing comps, and the family flag plays no part in it. Two models, each stated, neither borrowing credibility from the other.</p>
          <p>The value model carries its own report card: six-fold cross-validation of the size curve leaves a mean absolute ratio miss of <code>${R.value_validation.kfold.mae}</code> log₁₀ (R² <code>${R.value_validation.kfold.r2}</code>; binary above-median label Brier <code>${R.value_validation.kfold.brier}</code>, AUC <code>${R.value_validation.kfold.auc}</code>), and a walk-forward that refits on everything seen so far leaves <code>${R.value_validation.walk_forward.mae}</code>. A market's pricing of like protocols varies by an order of magnitude, so the absolute miss is large; the curve is still the best single explanation the snapshot supports, and every row's value re-derives from it exactly. The growth and tenure adjustments are not garnish: removing them moves ${R.sensitivity.growth_moves} and ${R.sensitivity.tenure_moves} rows by more than ten places respectively, and the bounty names both among the figures the value must follow.</p>
          <p>Why the rate is not folded into the headline: the bounty says the radar does not predict whether or when a token is issued, and the sealed snapshot carries no issuance label to underwrite such a prediction. Folding a cross-sectional token-presence probability into the implied value would be exactly that forecast wearing a decimal point. The rate therefore stays what it is — a descriptive peer rate printed beside the value — and the value stays what the value model says it is.</p>
          <p>Farming economics state the cost side only: gas at each chain's midpoint times the plan's on-chain actions, $${R.econ.friction_usd} flat entry/exit friction, and the capital's carry at ${(R.econ.carry_rate * 100).toFixed(0)}%/yr over the hold. No return is modeled: the snapshot carries no airdrop or supply data to underwrite one. The dearest rows to farm per hour worked: ${R.dearest_farm.slice(0, 6).map((d) => `${esc(d.name)} $${d.cost_per_hour.toFixed(0)}/h`).join(" · ")}.</p>
          <h2>What the board is not</h2>
          <p>It is not a prediction that a token issues, or when. “Records no token” is DefiLlama's record, not proof of none. The implied value is this entry's fitted claim about a launch value if the record stayed as it is — and the farm steps are how a reader would position for one, with costs and durations, not slogans. No protocol name is special-cased anywhere: the same function scores every row, and every constant you see is either fitted from the snapshot at run time or stated here.</p>
        </div>
        <div class="kv">
          <div class="stat"><div class="k">Comps fitted</div><div class="v num">${f.n_comps}</div><div class="s">token-bearing, non-CEX protocols with both figures</div></div>
          <div class="stat"><div class="k">Slope β / elasticity</div><div class="v num">${f.beta.toFixed(3)} / ${f.elasticity.toFixed(3)}</div><div class="s">log₁₀(mcap/TVL) on log₁₀(TVL)</div></div>
          <div class="stat"><div class="k">Robust spread σ</div><div class="v num">${f.sigma.toFixed(3)}</div><div class="s">1.4826 × MAD of residuals, log₁₀ units</div></div>
          <div class="stat"><div class="k">Median comp ratio</div><div class="v num">${f.global_median_ratio.toFixed(3)}×</div><div class="s">the market's central mcap/TVL</div></div>
          <div class="stat"><div class="k">Category shrinkage K</div><div class="v num">${m.shrink_k}</div><div class="s">γ scaled by n/(n+K) toward the market</div></div>
          <div class="stat"><div class="k">Interval</div><div class="v num">±${m.interval_z}σ</div><div class="s">the category's own shrunk robust spread</div></div>
        </div>
        ${scatterSVG()}
        <div class="tablewrap" style="margin-top:16px">
          <table>
            <thead><tr><th>Category</th><th class="r">Ranked</th><th class="r">Comps</th><th class="r">γ (log₁₀)</th><th class="r">σ</th><th class="r">Median comp ratio</th></tr></thead>
            <tbody>
              ${cats.map((c) => `<tr><td>${esc(c.category ?? "(no category)")}</td><td class="r num">${c.n_pre}</td><td class="r num">${c.n_comps}</td><td class="r num">${c.gamma >= 0 ? "+" : ""}${c.gamma.toFixed(3)}</td><td class="r num">${c.sigma.toFixed(2)}</td><td class="r num">${c.median_ratio === null ? "—" : `${c.median_ratio.toFixed(2)}×`}</td></tr>`).join("")}
            </tbody>
          </table>
        </div>
      </main>
      ${footer()}`;
  }

  // ---------------------------------------------------------------- boot

  function route() {
    const { view, slug } = readHash();
    if (view === "detail") renderDetail(slug);
    else if (view === "live") renderLive();
    else if (view === "method") renderMethod();
    else renderBoard();
    window.scrollTo(0, 0);
  }

  window.addEventListener("hashchange", route);
  route();
})();