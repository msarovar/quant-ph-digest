(() => {
  "use strict";

  const STORE_KEY = "qpd:v2";
  const LEGACY_KEY = "qpd:v1";
  const SYNC_KEY = "qpd:sync";
  const PALETTE_SIZE = 8;
  const AUTHOR_LIMIT = 10;
  const SYNC_DEBOUNCE_MS = 1500;
  const RESYNC_ON_FOCUS_MS = 30000;
  const KIND_LABEL = { new: "New", cross: "Cross-list", replace: "Replaced" };
  const TOKEN_URL = "https://github.com/settings/tokens/new?scopes=gist&description=quant-ph%20digest%20sync";

  const $ = (sel) => document.querySelector(sel);
  const els = {
    date: $("#dateSelect"), updated: $("#updated"), list: $("#list"), summary: $("#summary"),
    kwForm: $("#kwForm"), kwInput: $("#kwInput"), kwChips: $("#kwChips"),
    subjForm: $("#subjForm"), subjInput: $("#subjInput"), subjChips: $("#subjChips"), subjList: $("#subjList"),
    optCross: $("#optCross"), optReplace: $("#optReplace"), optAuthors: $("#optAuthors"),
    filters: $("#filters"), filtersToggle: $("#filtersToggle"), tpl: $("#paperTpl"),
    sync: $("#syncPanel"),
    counts: { matches: $("#countMatches"), all: $("#countAll"), saved: $("#countSaved") },
  };

  // ---------- persistent state ----------
  // Keywords, subjects and saved papers are maps of key -> {v, t} or {t, del: true}.
  // The timestamp t lets two devices merge by "newest write wins" per item; deletions
  // are kept as tombstones so they propagate instead of being resurrected.
  const defaults = () => ({
    items: { kw: {}, subj: {}, saved: {} },
    opts: { v: { cross: true, replace: false, authors: true }, t: 0 },
    view: "matches",
  });

  function readJSON(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (_) { return null; }
  }

  function writeJSON(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch (_) { /* storage unavailable (private mode) */ }
  }

  function migrateLegacy(old) {
    const s = defaults();
    (old.keywords || []).forEach((kw, i) => { s.items.kw[kw.toLowerCase()] = { v: kw, t: i + 1 }; });
    (old.subjects || []).forEach((code, i) => { s.items.subj[code] = { v: code, t: i + 1 }; });
    for (const [id, rec] of Object.entries(old.saved || {})) {
      s.items.saved[id] = { v: { paper: rec.paper, date: rec.date }, t: rec.savedAt || 1 };
    }
    if (old.opts) s.opts = { v: { ...s.opts.v, ...old.opts }, t: 1 };
    if (old.view) s.view = old.view;
    return s;
  }

  function loadState() {
    const raw = readJSON(STORE_KEY);
    if (raw && raw.items) {
      const d = defaults();
      return {
        ...d, ...raw,
        items: { ...d.items, ...raw.items },
        opts: { v: { ...d.opts.v, ...(raw.opts?.v || {}) }, t: raw.opts?.t || 0 },
      };
    }
    const legacy = readJSON(LEGACY_KEY);
    return legacy ? migrateLegacy(legacy) : defaults();
  }

  const state = loadState();
  let index = null;
  let categories = {};
  let currentDay = null;
  const dayCache = new Map();

  const stamp = (prev) => Math.max(Date.now(), (prev?.t || 0) + 1);
  const liveEntries = (map) => Object.entries(map).filter(([, r]) => !r.del).sort((a, b) => a[1].t - b[1].t);

  function setItem(kind, key, v) { state.items[kind][key] = { v, t: stamp(state.items[kind][key]) }; }
  function deleteItem(kind, key) { state.items[kind][key] = { t: stamp(state.items[kind][key]), del: true }; }
  const isSaved = (id) => Boolean(state.items.saved[id] && !state.items.saved[id].del);

  let keywords = [];
  let subjects = [];
  let matchers = { list: [], combined: null };

  function derive() {
    keywords = liveEntries(state.items.kw).map(([, r]) => r.v);
    subjects = liveEntries(state.items.subj).map(([k]) => k);
    matchers = buildMatchers();
  }

  function persist({ sync = true } = {}) {
    writeJSON(STORE_KEY, state);
    if (sync) scheduleSync();
  }

  // ---------- helpers ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const fmtDate = (iso, opts) =>
    new Date(iso + "T12:00:00Z").toLocaleDateString(undefined, { timeZone: "UTC", ...opts });

  function relTime(when) {
    const mins = Math.round((Date.now() - new Date(when).getTime()) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins} min ago`;
    const h = Math.round(mins / 60);
    if (h < 48) return `${h} h ago`;
    return `${Math.round(h / 24)} days ago`;
  }

  const BOUNDARY = "(?<![\\p{L}\\p{N}])";

  function keywordSource(kw) {
    return kw.trim().split(/\s+/)
      .map((w) => w.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[\\p{L}\\p{N}\\-]*"))
      .join("[\\s\\-]+");
  }

  function buildMatchers() {
    const list = keywords.map((kw) => new RegExp(BOUNDARY + keywordSource(kw), "iu"));
    const combined = keywords.length
      ? new RegExp(BOUNDARY + "(?:" + keywords.map((kw) => `(${keywordSource(kw)})`).join("|") + ")", "giu")
      : null;
    return { list, combined };
  }

  const colorIndex = (kw) => keywords.indexOf(kw) % PALETTE_SIZE;

  function evaluate(paper) {
    const hay = paper.title + "\n" + paper.abstract + (state.opts.v.authors ? "\n" + paper.authors.join(", ") : "");
    const kwHits = keywords.filter((_, i) => matchers.list[i].test(hay));
    const subjHits = subjects.filter((s) => paper.subjects.includes(s));
    return { kwHits, subjHits, match: kwHits.length > 0 || subjHits.length > 0 };
  }

  const kindAllowed = (p) =>
    p.kind === "new" || (p.kind === "cross" && state.opts.v.cross) || (p.kind === "replace" && state.opts.v.replace);

  // Highlight keyword hits outside of TeX segments; KaTeX renders the TeX afterwards.
  const MATH_RE = /(\$\$[\s\S]+?\$\$|\$[^$]+?\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])/;

  function highlight(text) {
    if (!matchers.combined) return esc(text);
    return text.split(MATH_RE).map((part, i) => {
      if (i % 2 === 1) return esc(part);
      let out = "", last = 0;
      for (const m of part.matchAll(matchers.combined)) {
        const g = m.slice(1).findIndex((x) => x !== undefined);
        out += esc(part.slice(last, m.index)) + `<mark class="k${g % PALETTE_SIZE}">${esc(m[0])}</mark>`;
        last = m.index + m[0].length;
      }
      return out + esc(part.slice(last));
    }).join("");
  }

  function renderMath(el) {
    if (window.renderMathInElement) {
      window.renderMathInElement(el, {
        delimiters: [
          { left: "$$", right: "$$", display: false },
          { left: "$", right: "$", display: false },
          { left: "\\(", right: "\\)", display: false },
          { left: "\\[", right: "\\]", display: false },
        ],
        throwOnError: false,
      });
    }
  }

  // ---------- data ----------
  async function getJSON(url) {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return res.json();
  }

  async function loadDay(date) {
    if (!dayCache.has(date)) dayCache.set(date, getJSON(`data/${date}.json`));
    try {
      return await dayCache.get(date);
    } catch (e) {
      dayCache.delete(date);
      throw e;
    }
  }

  // ---------- rendering ----------
  function renderChips() {
    els.kwChips.innerHTML = keywords.map((kw, i) =>
      `<span class="chip k${i % PALETTE_SIZE}">${esc(kw)}<button data-kw="${esc(kw)}" aria-label="Remove ${esc(kw)}">×</button></span>`).join("");
    els.subjChips.innerHTML = subjects.map((s) =>
      `<span class="chip subject" title="${esc(categories[s] || s)}">${esc(categories[s] ? `${categories[s]} · ${s}` : s)}<button data-subj="${esc(s)}" aria-label="Remove ${esc(s)}">×</button></span>`).join("");
    const n = keywords.length + subjects.length;
    els.filtersToggle.textContent = n ? `Filters · ${n}` : "Filters";
  }

  function renderToggles() {
    els.optCross.checked = state.opts.v.cross;
    els.optReplace.checked = state.opts.v.replace;
    els.optAuthors.checked = state.opts.v.authors;
  }

  function renderSubjectOptions() {
    els.subjList.innerHTML = Object.entries(categories)
      .map(([code, name]) => `<option value="${esc(code)}">${esc(name)}</option>`).join("");
  }

  function renderDates() {
    const thisYear = String(new Date().getFullYear());
    els.date.innerHTML = index.dates.map((d) => {
      const opts = { weekday: "short", day: "numeric", month: "short" };
      if (!d.date.startsWith(thisYear)) opts.year = "numeric";
      return `<option value="${d.date}">${fmtDate(d.date, opts)} · ${d.total}</option>`;
    }).join("");
    els.updated.textContent = index.updated ? `Updated ${relTime(index.updated)}` : "";
  }

  function paperCard(paper, info, { date, clamp }) {
    const node = els.tpl.content.firstElementChild.cloneNode(true);
    const absUrl = `https://arxiv.org/abs/${paper.id}`;

    const badges = [`<span class="badge kind-${paper.kind}">${KIND_LABEL[paper.kind] || esc(paper.kind)}</span>`];
    if (date) badges.push(`<span class="badge date">${fmtDate(date, { day: "numeric", month: "short", year: "numeric" })}</span>`);
    for (const kw of info.kwHits) badges.push(`<span class="badge kw k${colorIndex(kw)}">${esc(kw)}</span>`);
    for (const s of info.subjHits) badges.push(`<span class="badge subjhit" title="${esc(categories[s] || s)}">${esc(s)}</span>`);
    node.querySelector(".badges").innerHTML = badges.join("");
    if (info.kwHits.length) node.style.setProperty("--accent", `var(--k${colorIndex(info.kwHits[0])})`);
    else if (info.subjHits.length) node.style.setProperty("--accent", "var(--teal)");

    const a = node.querySelector(".title a");
    a.href = absUrl;
    a.innerHTML = highlight(paper.title);

    const authorsEl = node.querySelector(".authors");
    const renderAuthors = (all) => {
      const shown = all ? paper.authors : paper.authors.slice(0, AUTHOR_LIMIT);
      const text = state.opts.v.authors ? highlight(shown.join(", ")) : esc(shown.join(", "));
      const extra = paper.authors.length - shown.length;
      authorsEl.innerHTML = text + (extra > 0 ? `, <button class="more">+${extra} more</button>` : "");
    };
    renderAuthors(false);
    authorsEl.addEventListener("click", (e) => { if (e.target.matches(".more")) renderAuthors(true); });

    const absEl = node.querySelector(".abstract");
    absEl.innerHTML = highlight(paper.abstract || "(Abstract unavailable — open the abstract page.)");
    if (clamp) {
      absEl.classList.add("clamp");
      const btn = document.createElement("button");
      btn.className = "expand";
      btn.textContent = "Show more";
      btn.addEventListener("click", () => {
        const c = absEl.classList.toggle("clamp");
        btn.textContent = c ? "Show more" : "Show less";
      });
      absEl.after(btn);
    }

    node.querySelector(".subjects").innerHTML = paper.subjects.map((s) => {
      const cls = ["subj", s === paper.primary ? "primary" : "", info.subjHits.includes(s) ? "hit" : ""].join(" ");
      return `<span class="${cls}" title="${esc(categories[s] || s)}">${esc(s)}</span>`;
    }).join("");
    const pid = encodeURI(paper.id);
    node.querySelector(".links").innerHTML =
      `<a href="https://arxiv.org/abs/${pid}" target="_blank" rel="noopener">Abstract</a><a href="https://arxiv.org/pdf/${pid}" target="_blank" rel="noopener">PDF</a>`;

    const save = node.querySelector(".save");
    const syncSave = () => {
      const on = isSaved(paper.id);
      save.setAttribute("aria-pressed", String(on));
      save.title = on ? "Remove from saved" : "Save paper";
      save.querySelector(".save-label").textContent = on ? "Saved" : "Save";
    };
    syncSave();
    save.addEventListener("click", () => {
      if (isSaved(paper.id)) deleteItem("saved", paper.id);
      else setItem("saved", paper.id, { paper, date: date || currentDay?.date });
      persist();
      updateCounts();
      if (state.view === "saved") render();
      else syncSave();
    });

    renderMath(node);
    return node;
  }

  function emptyState(title, body) {
    return `<div class="empty"><h3>${title}</h3><p>${body}</p></div>`;
  }

  function computeLists() {
    const papers = (currentDay?.papers || []).filter(kindAllowed);
    const scored = papers.map((p) => ({ p, info: evaluate(p) }));
    return { all: scored, matches: scored.filter((x) => x.info.match) };
  }

  function updateCounts(lists = computeLists()) {
    els.counts.matches.textContent = lists.matches.length;
    els.counts.all.textContent = lists.all.length;
    els.counts.saved.textContent = liveEntries(state.items.saved).length;
  }

  function render() {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === state.view));
    const lists = computeLists();
    updateCounts(lists);
    els.list.innerHTML = "";
    const frag = document.createDocumentFragment();
    const dayLabel = currentDay ? fmtDate(currentDay.date, { weekday: "long", day: "numeric", month: "long" }) : "";

    if (state.view === "saved") {
      const items = liveEntries(state.items.saved).reverse();
      els.summary.innerHTML = `<strong>${items.length}</strong> saved paper${items.length === 1 ? "" : "s"}`;
      if (!items.length) {
        els.list.innerHTML = emptyState("Nothing saved yet", "Tap <em>Save</em> on any paper to keep it here. Saved papers stay even after they leave the daily listing.");
        return;
      }
      for (const [, r] of items) frag.append(paperCard(r.v.paper, evaluate(r.v.paper), { date: r.v.date, clamp: false }));
    } else if (!currentDay) {
      els.summary.textContent = "";
      els.list.innerHTML = emptyState("Loading…", "Fetching the latest listing.");
      return;
    } else if (state.view === "matches") {
      const n = lists.matches.length;
      els.summary.innerHTML = `<strong>${n}</strong> of ${lists.all.length} papers match · ${dayLabel}`;
      if (!keywords.length && !subjects.length) {
        els.list.innerHTML = emptyState("Add your interests", "Enter keywords (like <em>error correction</em> or <em>Hamiltonian simulation</em>) or subject areas in the filter panel, and matching papers from each digest will show up here.");
        if (window.matchMedia("(max-width: 860px)").matches) setFiltersOpen(true);
        return;
      }
      if (!n) {
        els.list.innerHTML = emptyState("No matches today", "Nothing in this listing matched your filters. Try another date or browse the <em>All</em> tab.");
        return;
      }
      for (const { p, info } of lists.matches) frag.append(paperCard(p, info, { clamp: false }));
    } else {
      els.summary.innerHTML = `<strong>${lists.all.length}</strong> papers · ${dayLabel}`;
      for (const { p, info } of lists.all) frag.append(paperCard(p, info, { clamp: true }));
    }
    els.list.append(frag);
  }

  async function selectDate(date) {
    currentDay = null;
    render();
    try {
      currentDay = await loadDay(date);
    } catch (e) {
      els.list.innerHTML = emptyState("Couldn't load this date", "Check your connection and try again.");
      return;
    }
    render();
  }

  function setFiltersOpen(open) {
    els.filters.classList.toggle("open", open);
    els.filtersToggle.setAttribute("aria-expanded", String(open));
  }

  function refreshAll() {
    derive();
    renderChips();
    renderToggles();
    render();
  }

  function filtersChanged() {
    persist();
    refreshAll();
  }

  // ---------- sync (GitHub Gist) ----------
  let syncCfg = readJSON(SYNC_KEY);  // {token, login, gistId, last}; never part of the synced doc
  let syncStatus = { kind: "idle" };
  let syncRunning = null;
  let syncAgain = false;
  let syncTimer = null;

  function stableStringify(v) {
    if (Array.isArray(v)) return "[" + v.map(stableStringify).join(",") + "]";
    if (v && typeof v === "object") {
      return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stableStringify(v[k])).join(",") + "}";
    }
    return JSON.stringify(v);
  }

  const syncedPart = (s) => ({ items: s.items, opts: s.opts });
  const toDoc = () => ({ app: "quant-ph-digest", version: 2, ...syncedPart(state) });

  function mergeMaps(a = {}, b = {}) {
    const out = { ...a };
    for (const [k, r] of Object.entries(b)) {
      if (r && typeof r.t === "number" && (!out[k] || r.t > out[k].t)) out[k] = r;
    }
    return out;
  }

  function mergeDocs(local, remote) {
    const ri = remote.items || {};
    return {
      items: {
        kw: mergeMaps(local.items.kw, ri.kw),
        subj: mergeMaps(local.items.subj, ri.subj),
        saved: mergeMaps(local.items.saved, ri.saved),
      },
      opts: (remote.opts?.t || 0) > local.opts.t ? { v: { ...local.opts.v, ...remote.opts.v }, t: remote.opts.t } : local.opts,
    };
  }

  function saveSyncCfg() { writeJSON(SYNC_KEY, syncCfg); }

  function setSyncStatus(kind, message) {
    syncStatus = { kind, message };
    renderSyncPanel();
  }

  function scheduleSync() {
    if (!syncCfg?.token) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { syncTimer = null; syncNow(); }, SYNC_DEBOUNCE_MS);
  }

  function describeError(e, connecting = false) {
    if (e.status === 401) {
      return connecting
        ? "GitHub rejected this token. Check that you copied all of it."
        : "GitHub rejected the token. It may have expired or been revoked — disconnect and reconnect with a new one.";
    }
    if (e.status === 403 || e.status === 404) return "The token can't access gists. Make sure it has the gist scope (or Gists: read & write).";
    if (e instanceof SyntaxError) return "The sync gist contains invalid data.";
    return navigator.onLine === false ? "You're offline — changes will sync when you reconnect." : "Couldn't reach GitHub. Will retry.";
  }

  async function syncNow() {
    if (!syncCfg?.token) return;
    if (syncRunning) { syncAgain = true; return syncRunning; }
    syncRunning = (async () => {
      setSyncStatus("syncing");
      const { token } = syncCfg;
      try {
        let remote = null;
        if (syncCfg.gistId) {
          try { remote = await GistSync.load(token, syncCfg.gistId); } catch (e) {
            if (e.status !== 404) throw e;
            syncCfg.gistId = null;
          }
        }
        if (!syncCfg.gistId) {
          syncCfg.gistId = await GistSync.find(token);
          if (syncCfg.gistId) remote = await GistSync.load(token, syncCfg.gistId);
        }

        const before = stableStringify(syncedPart(state));
        const merged = remote ? mergeDocs(state, remote) : syncedPart(state);
        const mergedStr = stableStringify(merged);
        if (mergedStr !== before) {
          state.items = merged.items;
          state.opts = merged.opts;
          persist({ sync: false });
          refreshAll();
        }

        if (!syncCfg.gistId) syncCfg.gistId = await GistSync.create(token, toDoc());
        else if (!remote || stableStringify(syncedPart(remote)) !== mergedStr) await GistSync.save(token, syncCfg.gistId, toDoc());

        syncCfg.last = Date.now();
        saveSyncCfg();
        setSyncStatus("ok");
      } catch (e) {
        if (syncCfg) saveSyncCfg();
        setSyncStatus("error", describeError(e));
      } finally {
        syncRunning = null;
        if (syncAgain && syncCfg?.token) { syncAgain = false; syncNow(); }
      }
    })();
    return syncRunning;
  }

  async function connect(token) {
    setSyncStatus("syncing", "Checking token…");
    try {
      const login = await GistSync.whoami(token);
      syncCfg = { token, login, gistId: null, last: 0 };
      saveSyncCfg();
      await syncNow();
    } catch (e) {
      syncCfg = null;
      setSyncStatus("error", describeError(e, true));
    }
  }

  function disconnect() {
    clearTimeout(syncTimer);
    syncCfg = null;
    writeJSON(SYNC_KEY, null);
    setSyncStatus("idle");
  }

  function renderSyncPanel() {
    const p = els.sync;
    if (!syncCfg?.token) {
      const err = syncStatus.kind === "error" ? `<p class="sync-msg error">${esc(syncStatus.message)}</p>` : "";
      const busy = syncStatus.kind === "syncing";
      p.innerHTML = `
        <h2>Sync across devices</h2>
        <p class="hint">Keep keywords and saved papers in step on all your devices, stored in a private GitHub Gist.
          <a href="${TOKEN_URL}" target="_blank" rel="noopener">Create a token</a> with only the <code>gist</code> scope, then paste it here on each device.</p>
        <form id="syncForm" class="add-row" autocomplete="off">
          <input id="syncToken" type="password" placeholder="GitHub token" autocomplete="off" spellcheck="false" ${busy ? "disabled" : ""}>
          <button type="submit" class="btn-text" ${busy ? "disabled" : ""}>${busy ? "…" : "Connect"}</button>
        </form>${err}`;
      p.querySelector("#syncForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const token = p.querySelector("#syncToken").value.trim();
        if (token) connect(token);
      });
      return;
    }
    let line;
    if (syncStatus.kind === "syncing") line = `<span class="dot busy"></span>${esc(syncStatus.message || "Syncing…")}`;
    else if (syncStatus.kind === "error") line = `<span class="dot err"></span>${esc(syncStatus.message)}`;
    else line = `<span class="dot ok"></span>${syncCfg.last ? `Synced ${relTime(syncCfg.last)}` : "Not synced yet"}`;
    const gistLink = syncCfg.gistId
      ? ` · <a href="https://gist.github.com/${encodeURIComponent(syncCfg.login)}/${encodeURIComponent(syncCfg.gistId)}" target="_blank" rel="noopener">view gist</a>` : "";
    p.innerHTML = `
      <h2>Sync across devices</h2>
      <p class="hint">Connected as <strong>@${esc(syncCfg.login)}</strong>${gistLink}</p>
      <p class="sync-msg ${syncStatus.kind === "error" ? "error" : ""}">${line}</p>
      <div class="btn-row">
        <button type="button" class="btn-ghost" data-act="sync" ${syncStatus.kind === "syncing" ? "disabled" : ""}>Sync now</button>
        <button type="button" class="btn-ghost" data-act="disconnect">Disconnect</button>
      </div>`;
    p.querySelector("[data-act=sync]").addEventListener("click", () => syncNow());
    p.querySelector("[data-act=disconnect]").addEventListener("click", () => {
      if (confirm("Stop syncing on this device? Your keywords and saved papers stay here and in the gist.")) disconnect();
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (!syncCfg?.token) return;
    if (document.visibilityState === "hidden" && syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
      syncNow();
    } else if (document.visibilityState === "visible" && Date.now() - (syncCfg.last || 0) > RESYNC_ON_FOCUS_MS) {
      syncNow();
    }
  });
  window.addEventListener("online", () => { if (syncCfg?.token) syncNow(); });
  setInterval(() => { if (syncCfg?.token && syncStatus.kind === "ok") renderSyncPanel(); }, 60000);

  // ---------- events ----------
  els.kwForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const added = els.kwInput.value.split(",").map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean);
    for (const kw of added) {
      if (!keywords.some((k) => k.toLowerCase() === kw.toLowerCase())) setItem("kw", kw.toLowerCase(), kw);
    }
    els.kwInput.value = "";
    if (added.length) filtersChanged();
  });

  els.subjForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = els.subjInput.value.trim();
    if (!q) return;
    const lower = q.toLowerCase();
    const code = Object.keys(categories).find((c) => c.toLowerCase() === lower)
      || Object.entries(categories).find(([, n]) => n.toLowerCase() === lower)?.[0]
      || Object.entries(categories).find(([c, n]) => `${n} (${c})`.toLowerCase() === lower)?.[0]
      || (/^[a-z-]+(\.[a-z-]+)?$/i.test(q) ? q : null);
    if (!code) {
      els.subjInput.setCustomValidity("Unknown category — pick one from the list");
      els.subjInput.reportValidity();
      return;
    }
    if (!subjects.includes(code)) setItem("subj", code, code);
    els.subjInput.value = "";
    filtersChanged();
  });
  els.subjInput.addEventListener("input", () => els.subjInput.setCustomValidity(""));

  els.kwChips.addEventListener("click", (e) => {
    const kw = e.target.dataset?.kw;
    if (kw === undefined) return;
    deleteItem("kw", kw.toLowerCase());
    filtersChanged();
  });
  els.subjChips.addEventListener("click", (e) => {
    const s = e.target.dataset?.subj;
    if (s === undefined) return;
    deleteItem("subj", s);
    filtersChanged();
  });

  for (const [el, key] of [[els.optCross, "cross"], [els.optReplace, "replace"], [els.optAuthors, "authors"]]) {
    el.addEventListener("change", () => {
      state.opts = { v: { ...state.opts.v, [key]: el.checked }, t: stamp(state.opts) };
      filtersChanged();
    });
  }

  document.querySelector(".tabs").addEventListener("click", (e) => {
    const tab = e.target.closest(".tab");
    if (!tab) return;
    state.view = tab.dataset.view;
    persist({ sync: false });
    render();
    window.scrollTo({ top: 0 });
  });

  els.date.addEventListener("change", () => selectDate(els.date.value));
  els.filtersToggle.addEventListener("click", () => setFiltersOpen(!els.filters.classList.contains("open")));

  // ---------- boot ----------
  async function boot() {
    persist({ sync: false });  // writes the migrated v2 state on first run
    derive();
    renderChips();
    renderToggles();
    renderSyncPanel();
    render();
    if (syncCfg?.token) syncNow();
    try {
      index = await getJSON("data/index.json");
    } catch (e) {
      els.list.innerHTML = location.protocol === "file:"
        ? emptyState("Open this through a local server", "Browsers block pages opened as files from reading the <code>data/</code> folder. In this folder run <code>python3 -m http.server 8765</code>, then visit <code>http://localhost:8765</code>.")
        : emptyState("Couldn't load the listing", "The data index is unavailable. If you're offline, reconnect and reload.");
      return;
    }
    categories = index.categories || {};
    renderSubjectOptions();
    renderChips();
    if (!index.dates.length) {
      els.list.innerHTML = emptyState("No listings yet", "The updater hasn't produced any data yet.");
      return;
    }
    renderDates();
    els.date.value = index.dates[0].date;
    selectDate(index.dates[0].date);
  }

  boot();

  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
  }
})();
