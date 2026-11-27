(() => {
  "use strict";

  const STORE_KEY = "qpd:v1";
  const PALETTE_SIZE = 8;
  const AUTHOR_LIMIT = 10;
  const KIND_LABEL = { new: "New", cross: "Cross-list", replace: "Replaced" };

  const $ = (sel) => document.querySelector(sel);
  const els = {
    date: $("#dateSelect"), updated: $("#updated"), list: $("#list"), summary: $("#summary"),
    kwForm: $("#kwForm"), kwInput: $("#kwInput"), kwChips: $("#kwChips"),
    subjForm: $("#subjForm"), subjInput: $("#subjInput"), subjChips: $("#subjChips"), subjList: $("#subjList"),
    optCross: $("#optCross"), optReplace: $("#optReplace"), optAuthors: $("#optAuthors"),
    filters: $("#filters"), filtersToggle: $("#filtersToggle"), tpl: $("#paperTpl"),
    counts: { matches: $("#countMatches"), all: $("#countAll"), saved: $("#countSaved") },
  };

  // ---------- persistent state ----------
  const defaults = () => ({
    keywords: [], subjects: [], saved: {}, view: "matches",
    opts: { cross: true, replace: false, authors: true },
  });

  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_KEY));
      if (raw && typeof raw === "object") {
        const d = defaults();
        return { ...d, ...raw, opts: { ...d.opts, ...(raw.opts || {}) } };
      }
    } catch (_) { /* storage unavailable or corrupt */ }
    return defaults();
  }

  function persist() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (_) { /* private mode */ }
  }

  const state = loadState();
  let index = null;
  let categories = {};
  let currentDay = null;
  const dayCache = new Map();

  // ---------- helpers ----------
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const fmtDate = (iso, opts) =>
    new Date(iso + "T12:00:00Z").toLocaleDateString(undefined, { timeZone: "UTC", ...opts });

  function relTime(iso) {
    const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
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
    const list = state.keywords.map((kw) => new RegExp(BOUNDARY + keywordSource(kw), "iu"));
    const combined = state.keywords.length
      ? new RegExp(BOUNDARY + "(?:" + state.keywords.map((kw) => `(${keywordSource(kw)})`).join("|") + ")", "giu")
      : null;
    return { list, combined };
  }

  let matchers = buildMatchers();

  function colorIndex(kw) {
    return state.keywords.indexOf(kw) % PALETTE_SIZE;
  }

  function evaluate(paper) {
    const hay = paper.title + "\n" + paper.abstract + (state.opts.authors ? "\n" + paper.authors.join(", ") : "");
    const kwHits = state.keywords.filter((_, i) => matchers.list[i].test(hay));
    const subjHits = state.subjects.filter((s) => paper.subjects.includes(s));
    return { kwHits, subjHits, match: kwHits.length > 0 || subjHits.length > 0 };
  }

  const kindAllowed = (p) =>
    p.kind === "new" || (p.kind === "cross" && state.opts.cross) || (p.kind === "replace" && state.opts.replace);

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
    els.kwChips.innerHTML = state.keywords.map((kw, i) =>
      `<span class="chip k${i % PALETTE_SIZE}">${esc(kw)}<button data-kw="${esc(kw)}" aria-label="Remove ${esc(kw)}">×</button></span>`).join("");
    els.subjChips.innerHTML = state.subjects.map((s) =>
      `<span class="chip subject" title="${esc(categories[s] || s)}">${esc(categories[s] ? `${categories[s]} · ${s}` : s)}<button data-subj="${esc(s)}" aria-label="Remove ${esc(s)}">×</button></span>`).join("");
    const n = state.keywords.length + state.subjects.length;
    els.filtersToggle.textContent = n ? `Filters · ${n}` : "Filters";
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

    const badges = [`<span class="badge kind-${paper.kind}">${KIND_LABEL[paper.kind] || paper.kind}</span>`];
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
      const text = state.opts.authors ? highlight(shown.join(", ")) : esc(shown.join(", "));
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
    node.querySelector(".links").innerHTML =
      `<a href="${absUrl}" target="_blank" rel="noopener">Abstract</a><a href="https://arxiv.org/pdf/${paper.id}" target="_blank" rel="noopener">PDF</a>`;

    const save = node.querySelector(".save");
    const syncSave = () => {
      const on = Boolean(state.saved[paper.id]);
      save.setAttribute("aria-pressed", String(on));
      save.title = on ? "Remove from saved" : "Save paper";
      save.querySelector(".save-label").textContent = on ? "Saved" : "Save";
    };
    syncSave();
    save.addEventListener("click", () => {
      if (state.saved[paper.id]) delete state.saved[paper.id];
      else state.saved[paper.id] = { paper, date: date || currentDay?.date, savedAt: Date.now() };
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
    els.counts.saved.textContent = Object.keys(state.saved).length;
  }

  function render() {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === state.view));
    const lists = computeLists();
    updateCounts(lists);
    els.list.innerHTML = "";
    const frag = document.createDocumentFragment();
    const dayLabel = currentDay ? fmtDate(currentDay.date, { weekday: "long", day: "numeric", month: "long" }) : "";

    if (state.view === "saved") {
      const items = Object.values(state.saved).sort((a, b) => b.savedAt - a.savedAt);
      els.summary.innerHTML = `<strong>${items.length}</strong> saved paper${items.length === 1 ? "" : "s"}`;
      if (!items.length) {
        els.list.innerHTML = emptyState("Nothing saved yet", "Tap <em>Save</em> on any paper to keep it here. Saved papers stay on this device even after they leave the daily listing.");
        return;
      }
      for (const s of items) frag.append(paperCard(s.paper, evaluate(s.paper), { date: s.date, clamp: false }));
    } else if (!currentDay) {
      els.summary.textContent = "";
      els.list.innerHTML = emptyState("Loading…", "Fetching the latest listing.");
      return;
    } else if (state.view === "matches") {
      const n = lists.matches.length;
      els.summary.innerHTML = `<strong>${n}</strong> of ${lists.all.length} papers match · ${dayLabel}`;
      if (!state.keywords.length && !state.subjects.length) {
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

  function filtersChanged() {
    matchers = buildMatchers();
    persist();
    renderChips();
    render();
  }

  // ---------- events ----------
  els.kwForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const added = els.kwInput.value.split(",").map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean);
    for (const kw of added) {
      if (!state.keywords.some((k) => k.toLowerCase() === kw.toLowerCase())) state.keywords.push(kw);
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
    if (!state.subjects.includes(code)) state.subjects.push(code);
    els.subjInput.value = "";
    filtersChanged();
  });
  els.subjInput.addEventListener("input", () => els.subjInput.setCustomValidity(""));

  els.kwChips.addEventListener("click", (e) => {
    const kw = e.target.dataset?.kw;
    if (kw === undefined) return;
    state.keywords = state.keywords.filter((k) => k !== kw);
    filtersChanged();
  });
  els.subjChips.addEventListener("click", (e) => {
    const s = e.target.dataset?.subj;
    if (s === undefined) return;
    state.subjects = state.subjects.filter((x) => x !== s);
    filtersChanged();
  });

  for (const [el, key] of [[els.optCross, "cross"], [els.optReplace, "replace"], [els.optAuthors, "authors"]]) {
    el.checked = state.opts[key];
    el.addEventListener("change", () => { state.opts[key] = el.checked; filtersChanged(); });
  }

  document.querySelector(".tabs").addEventListener("click", (e) => {
    const tab = e.target.closest(".tab");
    if (!tab) return;
    state.view = tab.dataset.view;
    persist();
    render();
    window.scrollTo({ top: 0 });
  });

  els.date.addEventListener("change", () => selectDate(els.date.value));
  els.filtersToggle.addEventListener("click", () => setFiltersOpen(!els.filters.classList.contains("open")));

  // ---------- boot ----------
  async function boot() {
    renderChips();
    render();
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
