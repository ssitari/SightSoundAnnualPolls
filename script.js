// Sight and Sound best films of the year — script.js
//
// One bipartite network per year: films (orange, sized by votes) linked to
// the critics (blue) who put them on their ballot. Each year is small enough
// to draw every nominated film; "Top 50" keeps only BFI's published top 50,
// and then selecting a critic reveals their other picks and who shared them.
// All years load up front so a card can say which other years a critic voted
// in, or a film was voted for in.

const svg = d3.select("svg");
const root = svg.append("g");
const linkLayer = root.append("g").attr("class", "vote-links");
const extraLinkLayer = root.append("g").attr("class", "extra-links");
const nodeLayer = root.append("g").attr("class", "nodes");
const extraNodeLayer = root.append("g").attr("class", "extra-nodes");
const labelLayer = root.append("g").attr("class", "labels");
const extraLabelLayer = root.append("g").attr("class", "labels extra-labels");

const tooltip = d3.select("body").append("div").attr("class", "tt").attr("aria-hidden", "true").style("opacity", 0);
const statusEl = document.getElementById("status");
const card = document.getElementById("card");
const announceEl = document.getElementById("announce");
const narrow = window.matchMedia("(max-width: 640px)");
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const dur = (ms) => (reduceMotion.matches ? 0 : ms);

// The circles are drawn for sighted users; assistive technology gets the
// keyboard walk-through (announced via #announce) and the hidden film table.
root.attr("aria-hidden", "true");
svg.attr("tabindex", 0)
  .attr("role", "application")
  .attr("aria-label", "Network chart of films and the critics who chose them")
  .attr("aria-describedby", "chartHelp");

let width = window.innerWidth;
let height = window.innerHeight;

let currentZoom = 1;
const zoom = d3.zoom()
  .scaleExtent([0.1, 12])
  .on("zoom", (event) => {
    root.attr("transform", event.transform);
    root.style("--k", event.transform.k);
    currentZoom = event.transform.k;
    updateLabels();
    if (kbd.on) placeKbdTooltip();
  });
svg.call(zoom).on("dblclick.zoom", null);

const state = { year: null, show: "all", selected: null }; // show: "all" | "50"
const kbd = { on: false, film: null }; // keyboard focus: index into films, shown while the chart has focus
const polls = new Map();        // year -> { data, films, voters }
const voterYears = new Map();   // folded name -> [{year, i}]
const filmYears = new Map();    // title|director key -> [{year, i}]
let films = [], voters = [], poll = null;
let graph = null;
const positions = new Map();    // "year:nodeId" -> {x, y}
const fmt = d3.format(",");

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fold = (s) => String(s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/[’‘]/g, "'").replace(/&/g, "and").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const titleKey = (t) => fold(t.replace(/\([^)]*\)|\[[^\]]*\]/g, " ")).replace(/\b(the|a|an)\b/g, " ").replace(/\s+/g, " ").trim();
const filmKey = (f) => `${titleKey(f.t)}|${fold((f.d || "").split(",")[0])}`;
const ballotUrl = (v) => `${poll.data.source}#${encodeURIComponent(v.a)}`;

// ── Load ─────────────────────────────────────────────────────────────────────
d3.json("data/years.json").then(async (summaries) => {
  const years = summaries.map((s) => s.year).sort();
  const all = await Promise.all(years.map((y) => d3.json(`data/network-${y}.json`)));
  all.forEach((data) => {
    const fs = data.films.map((f, i) => ({ ...f, i, vs: [] }));
    const vs = data.voters.map((v, i) => ({ ...v, i }));
    vs.forEach((v) => v.f.forEach((fi) => fs[fi].vs.push(v.i)));
    [...fs].sort((a, b) => b.v - a.v || (a.r ?? 999) - (b.r ?? 999)).forEach((f, k) => { f.order = k + 1; });
    polls.set(data.year, { data, films: fs, voters: vs });
    vs.forEach((v) => push(voterYears, fold(v.n), { year: data.year, i: v.i }));
    fs.forEach((f) => push(filmYears, filmKey(f), { year: data.year, i: f.i }));
  });
  const fromHash = +location.hash.slice(1);
  buildYearButtons(years);
  wireControls();
  setYear(years.includes(fromHash) ? fromHash : years[years.length - 1]);
}).catch((err) => {
  console.error("Could not load the poll data:", err);
  d3.selectAll("#panel, #hint").style("display", "none");
  statusEl.innerHTML =
    "The ballot data could not be loaded.<br>" +
    "If you are running this locally, serve it over HTTP: opening the file directly does not work.";
});

function push(map, key, val) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(val);
}

// ── Year ─────────────────────────────────────────────────────────────────────
function setYear(year, then) {
  state.year = year;
  poll = polls.get(year);
  films = poll.films;
  voters = poll.voters;
  kbd.film = null;
  document.querySelectorAll("#yearSeg button").forEach((b) => {
    b.classList.toggle("on", +b.dataset.v === year);
    b.setAttribute("aria-pressed", +b.dataset.v === year);
  });
  document.getElementById("creditTop").href = poll.data.results || poll.data.source;
  document.getElementById("creditTop").textContent = `The 50 best films of ${year}`;
  document.getElementById("creditVotes").href = poll.data.source;
  history.replaceState(null, "", `#${year}`);
  buildSearch();
  state.selected = null;
  clearSelection();
  build();
  statusEl.style.display = "none";
  if (then) then();
}

// ── Build and lay out ────────────────────────────────────────────────────────
function render() {
  const keepSel = state.selected;
  clearSelection();
  build();
  if (keepSel) select(keepSel.kind, keepSel.i, false);
}

function build() {
  if (graph) graph.simulation.stop();
  const shown = state.show === "50" ? films.filter((f) => f.r) : films;
  const shownSet = new Set(shown.map((f) => f.i));

  // Same size scale for every year, so years can be compared by eye.
  const maxVotes = d3.max([...polls.values()], (p) => d3.max(p.films, (f) => f.v));
  const rScale = d3.scaleSqrt().domain([1, maxVotes]).range([3, 24]);
  const nodes = [
    ...shown.map((f) => ({ id: "f" + f.i, kind: "film", f, r: rScale(f.v) })),
    ...voters.map((v) => ({ id: "v" + v.i, kind: "voter", v, r: 4 })),
  ];
  const links = [];
  voters.forEach((v) => v.f.forEach((fi) => {
    if (shownSet.has(fi)) links.push({ source: "v" + v.i, target: "f" + fi });
  }));

  let fresh = 0;
  nodes.forEach((n) => {
    const p = positions.get(`${state.year}:${n.id}`);
    if (p) { n.x = p.x; n.y = p.y; }
    else { fresh++; n.x = (Math.random() - 0.5) * 500; n.y = (Math.random() - 0.5) * 500; }
  });

  // A few hundred nodes: enough repulsion that single-vote films fan out
  // around their critic instead of piling on top of them.
  const simulation = d3.forceSimulation(nodes)
    .force("link", d3.forceLink(links).id((d) => d.id).distance((l) => (l.target.f.v === 1 ? 18 : 48)))
    .force("charge", d3.forceManyBody().strength((d) => (d.kind === "voter" ? -60 : -30)).distanceMax(400))
    .force("x", d3.forceX(0).strength(0.04))
    .force("y", d3.forceY(0).strength(0.04))
    .force("collide", d3.forceCollide((d) => d.r + 2))
    .stop();
  const ticks = fresh > nodes.length / 2 ? 400 : 150;
  if (ticks === 150) simulation.alpha(0.3);
  for (let i = 0; i < ticks; i++) simulation.tick();
  savePositions(nodes);

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  // Keyboard order: most votes first (ties in published rank order).
  const navFilms = nodes.filter((n) => n.kind === "film").sort((a, b) => a.f.order - b.f.order);
  graph = { nodes, links, nodeById, shownSet, simulation, rScale, navFilms };

  linkLayer.selectAll("line").data(links).join("line");
  nodeLayer.selectAll("circle")
    .data(nodes, (d) => d.id)
    .join("circle")
    .attr("r", (d) => d.r)
    .attr("fill", (d) => (d.kind === "film" ? "#fe9929" : "#4dabf7"))
    .attr("fill-opacity", (d) => (d.kind === "film" ? 1 : 0.8))
    .attr("stroke", (d) => (d.kind === "film" ? "#cc6600" : "none"))
    .attr("stroke-width", (d) => (d.kind === "film" ? 1.2 : 0))
    .on("mouseover", showTooltip)
    .on("mousemove", positionTooltip)
    .on("mouseout", hideTooltip)
    .on("click", (event, d) => {
      event.stopPropagation();
      if (d.kind === "film") select("film", d.f.i);
      else select("voter", d.v.i);
    })
    .call(drag(simulation));
  labelLayer.selectAll("text")
    .data(nodes.filter((n) => n.kind === "film"), (d) => d.id)
    .join("text")
    .text((d) => d.f.t)
    .attr("paint-order", "stroke")
    .attr("stroke", "#0d0d12")
    .attr("stroke-linejoin", "round");

  simulation.on("tick", draw);
  draw();
  updateLabels();
  updateStats(shown, links);
  document.querySelectorAll("#legSelTitle, #legSelTitle ~ .legend-item")
    .forEach((el) => { el.style.display = state.show === "50" ? "" : "none"; });
  updateFilmTable(navFilms);
  fitTo(nodes, 0.9, 1.6, 0);
  if (kbd.on) setKbd(Math.max(0, navFilms.findIndex((n) => n.f.i === kbd.film)), false);
}

const rankText = (f) => (f.r ? `${f.tie ? "=" : ""}${f.r}` : "");

// Text alternative to the chart for screen readers: the films on show.
function updateFilmTable(navFilms) {
  document.getElementById("filmTableCaption").textContent =
    `Films shown in the chart, ${state.year}: ` +
    (state.show === "50" ? "the published top 50" : `all ${navFilms.length} films that received a vote`) +
    ", most votes first";
  document.getElementById("filmTableBody").innerHTML = navFilms.map(({ f }) =>
    `<tr><td>${rankText(f) || "not in top 50"}</td><th scope="row">${esc(f.t)}</th><td>${esc(f.d)}</td><td>${f.v}</td></tr>`).join("");
}

function savePositions(nodes) {
  nodes.forEach((n) => positions.set(`${state.year}:${n.id}`, { x: n.x, y: n.y }));
}

function draw() {
  linkLayer.selectAll("line")
    .attr("x1", (d) => d.source.x).attr("y1", (d) => d.source.y)
    .attr("x2", (d) => d.target.x).attr("y2", (d) => d.target.y);
  nodeLayer.selectAll("circle").attr("cx", (d) => d.x).attr("cy", (d) => d.y);
  labelLayer.selectAll("text")
    .attr("x", (d) => d.x + (d.x < 0 ? -1 : 1) * (d.r + 4))
    .attr("y", (d) => d.y)
    .attr("text-anchor", (d) => (d.x < 0 ? "end" : "start"))
    .attr("dominant-baseline", "middle");
}

function updateLabels() {
  const shown = Math.round(12 * currentZoom * currentZoom);
  labelLayer.selectAll("text").style("opacity", (d) => (d.f.order <= shown ? 0.92 : 0));
}

function updateStats(shown, links) {
  const connected = new Set(links.map((l) => (typeof l.source === "object" ? l.source.id : l.source))).size;
  const single = shown.filter((f) => f.v === 1).length;
  const top = films.reduce((a, b) => (b.v > a.v ? b : a));
  document.getElementById("stats").textContent =
    `${fmt(shown.length)} films · ${fmt(links.length)} votes · ${voters.length} critics` +
    (state.show === "50"
      ? ` · ${connected} picked at least one of the top 50`
      : ` · ${fmt(single)} films chosen by just one critic · ${top.t} on ${Math.round((100 * top.v) / voters.length)}% of ballots`);
}

// ── Selection ────────────────────────────────────────────────────────────────
function select(kind, i, zoomTo = true, focusCard = false) {
  clearSelection();
  state.selected = { kind, i };
  root.classed("focus", true);
  if (kind === "voter") selectVoter(voters[i], zoomTo);
  else selectFilm(films[i], zoomTo);
  // Keep the keyboard position in step with the selected film.
  if (kind === "film" && graph.navFilms.some((n) => n.f.i === i)) kbd.film = i;
  if (focusCard) card.querySelector("h2").focus();
}

function clearSelection() {
  state.selected = null;
  root.classed("focus", false);
  linkLayer.selectAll("line").classed("hi", false).classed("hi2", false);
  nodeLayer.selectAll("circle").classed("hi", false).classed("hi2", false).classed("sel", false);
  labelLayer.selectAll("text").classed("hi", false);
  extraLinkLayer.selectAll("*").remove();
  extraNodeLayer.selectAll("*").remove();
  extraLabelLayer.selectAll("*").remove();
  card.classList.remove("open");
}

function selectVoter(v, zoomTo) {
  const vNode = graph.nodeById.get("v" + v.i);
  const onMap = v.f.filter((fi) => graph.shownSet.has(fi));
  const offMap = v.f.filter((fi) => !graph.shownSet.has(fi));

  // Picks outside the top 50 (Top 50 view only) ring the critic.
  const ringR = 46 + offMap.length * 3;
  const extras = offMap.map((fi, k) => {
    const a = -Math.PI / 2 + (2 * Math.PI * k) / Math.max(offMap.length, 1);
    return {
      id: "x" + fi, kind: "film", f: films[fi], extra: true, a,
      x: vNode.x + ringR * Math.cos(a), y: vNode.y + ringR * Math.sin(a),
      r: graph.rScale(films[fi].v),
    };
  });
  const shared = [];
  const sharedVoters = new Set();
  extras.forEach((x) => x.f.vs.forEach((ui) => {
    if (ui !== v.i) { const n = graph.nodeById.get("v" + ui); shared.push({ source: n, target: x }); sharedVoters.add(n.id); }
  }));
  // Others who chose the same films: lit more faintly, not labelled.
  const coVoters = new Set();
  onMap.forEach((fi) => films[fi].vs.forEach((ui) => { if (ui !== v.i) coVoters.add("v" + ui); }));

  const hiNodes = new Set([vNode.id, ...onMap.map((fi) => "f" + fi)]);
  const onMapSet = new Set(onMap.map((fi) => "f" + fi));
  linkLayer.selectAll("line")
    .classed("hi", (l) => l.source.id === vNode.id)
    .classed("hi2", (l) => l.source.id !== vNode.id && onMapSet.has(l.target.id));
  nodeLayer.selectAll("circle")
    .classed("hi", (d) => hiNodes.has(d.id))
    .classed("hi2", (d) => sharedVoters.has(d.id) || coVoters.has(d.id))
    .classed("sel", (d) => d.id === vNode.id);
  labelLayer.selectAll("text").classed("hi", (d) => hiNodes.has(d.id));
  linkLayer.selectAll("line.hi2").raise();
  linkLayer.selectAll("line.hi").raise();

  drawExtras(
    extras,
    [...extras.map((x) => ({ source: vNode, target: x })), ...shared.map((s) => ({ ...s, shared: true }))],
    [{ node: vNode, text: v.n, cls: "sel-label" },
      ...[...sharedVoters].map((id) => ({ node: graph.nodeById.get(id), text: graph.nodeById.get(id).v.n, cls: "voter-label" }))],
  );
  showVoterCard(v);
  if (zoomTo) fitTo([vNode, ...onMap.map((fi) => graph.nodeById.get("f" + fi)), ...extras], 0.7, 3, 600);
}

function selectFilm(f, zoomTo) {
  let fNode = graph.nodeById.get("f" + f.i);
  const vNodes = f.vs.map((ui) => graph.nodeById.get("v" + ui));
  const extras = [];
  if (!fNode) {
    fNode = {
      id: "x" + f.i, kind: "film", f, extra: true,
      x: d3.mean(vNodes, (n) => n.x), y: d3.mean(vNodes, (n) => n.y),
      r: graph.rScale(f.v),
    };
    extras.push(fNode);
  }
  const hiNodes = new Set([fNode.id, ...vNodes.map((n) => n.id)]);
  linkLayer.selectAll("line").classed("hi", (l) => l.target.id === fNode.id).classed("hi2", false);
  nodeLayer.selectAll("circle")
    .classed("hi", (d) => hiNodes.has(d.id)).classed("hi2", false)
    .classed("sel", (d) => d.id === fNode.id);
  // The selected film gets its own larger label below; don't draw it twice.
  labelLayer.selectAll("text").classed("hi", (d) => hiNodes.has(d.id) && d.id !== fNode.id);
  linkLayer.selectAll("line.hi").raise();

  drawExtras(
    extras,
    fNode.extra ? vNodes.map((n) => ({ source: n, target: fNode })) : [],
    [{ node: fNode, text: f.t, cls: "sel-label" },
      ...vNodes.map((n) => ({ node: n, text: n.v.n, cls: "voter-label" }))],
  );
  showFilmCard(f);
  if (zoomTo) fitTo([fNode, ...vNodes], 0.7, 3, 600);
}

function drawExtras(extraNodes, extraLinks, labels) {
  extraLinkLayer.selectAll("line").data(extraLinks).join("line")
    .classed("shared", (d) => !!d.shared)
    .attr("x1", (d) => d.source.x).attr("y1", (d) => d.source.y)
    .attr("x2", (d) => d.target.x).attr("y2", (d) => d.target.y);
  extraNodeLayer.selectAll("circle").data(extraNodes).join("circle")
    .attr("cx", (d) => d.x).attr("cy", (d) => d.y).attr("r", (d) => d.r)
    .on("mouseover", showTooltip).on("mousemove", positionTooltip).on("mouseout", hideTooltip)
    .on("click", (event, d) => { event.stopPropagation(); select("film", d.f.i); });
  const filmLabels = extraNodes
    .filter((x) => !labels.some((l) => l.node === x))
    .map((x) => ({ node: x, text: x.f.t, cls: "" }));
  const gap = (n) => n.r + 4;
  extraLabelLayer.selectAll("text").data([...labels, ...filmLabels]).join("text")
    .attr("class", (d) => `hi ${d.cls}`)
    .text((d) => d.text)
    .attr("x", (d) => d.node.x + (d.node.a !== undefined ? Math.cos(d.node.a) : d.node.x < 0 ? -1 : 1) * gap(d.node))
    .attr("y", (d) => d.node.y + (d.node.a !== undefined ? Math.sin(d.node.a) * gap(d.node) : 0))
    .attr("text-anchor", (d) => {
      if (d.node.a === undefined) return d.node.x < 0 ? "end" : "start";
      const c = Math.cos(d.node.a);
      return c < -0.25 ? "end" : c > 0.25 ? "start" : "middle";
    })
    .attr("dominant-baseline", (d) => {
      if (d.node.a === undefined) return "middle";
      const s = Math.sin(d.node.a);
      return s < -0.6 ? "auto" : s > 0.6 ? "hanging" : "middle";
    })
    .attr("paint-order", "stroke")
    .attr("stroke", "#0d0d12")
    .attr("stroke-linejoin", "round");
}

// ── Detail card ──────────────────────────────────────────────────────────────
// Other years: links that switch year and select the same critic / film there.
function yearsRow(label, hits, kind) {
  if (hits.length < 2) return "";
  const cells = hits.sort((a, b) => a.year - b.year).map((h) => {
    if (h.year === state.year) return `<span><b>${h.year}</b></span>`;
    const extra = kind === "film" ? ` <span class="sub">(${plural(polls.get(h.year).films[h.i].v, "vote")})</span>` : "";
    return `<button class="linkish" data-year="${h.year}" data-kind="${kind}" data-i="${h.i}">${h.year}</button>${extra}`;
  }).join("");
  return `<div class="years-row">${label}: ${cells}</div>`;
}

function showVoterCard(v) {
  const filmItems = v.f.map((fi) => {
    const f = films[fi];
    const others = f.vs.length - 1;
    const note = f.r ? `<span class="rank">#${f.tie ? "=" : ""}${f.r}</span>`
      : others ? `<span class="sub">also ${plural(others, "critic")}</span>`
      : `<span class="only">no one else</span>`;
    return `<li><button class="linkish" data-film="${fi}">${esc(f.t)} <span class="sub">${esc(f.d)}</span> ${note}</button></li>`;
  }).join("");

  const overlap = new Map();
  v.f.forEach((fi) => films[fi].vs.forEach((ui) => {
    if (ui !== v.i) overlap.set(ui, (overlap.get(ui) || 0) + 1);
  }));
  const best = [...overlap].filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || voters[a[0]].n.localeCompare(voters[b[0]].n)).slice(0, 6);
  const bestItems = best.map(([ui, n]) =>
    `<li><button class="linkish" data-voter="${ui}">${esc(voters[ui].n)} <span class="sub">${n} in common${voters[ui].co ? " · " + esc(voters[ui].co) : ""}</span></button></li>`).join("");
  const alone = v.f.filter((fi) => films[fi].v === 1).length;

  card.innerHTML =
    `<div class="card-head"><h2 tabindex="-1">${esc(v.n)}</h2><button class="icon-btn" data-close title="Close" aria-label="Close details">✕</button></div>` +
    `<div class="meta">${[v.j, v.co].filter(Boolean).map(esc).join(" · ")}` +
    `<br><a href="${ballotUrl(v)}" target="_blank" rel="noopener">${state.year} ballot on BFI ↗</a></div>` +
    yearsRow("Voted in", voterYears.get(fold(v.n)) || [], "voter") +
    `<h3>Their ${plural(v.f.length, "film")}${alone ? ` · ${alone} chosen by no one else` : ""}</h3><ol>${filmItems}</ol>` +
    (bestItems ? `<h3>Most in common</h3><ul>${bestItems}</ul>` : "");
  openCard();
}

function showFilmCard(f) {
  const vs = [...f.vs].sort((a, b) => voters[a].n.localeCompare(voters[b].n));
  const items = vs.map((ui) =>
    `<li><button class="linkish" data-voter="${ui}">${esc(voters[ui].n)}${voters[ui].co ? ` <span class="sub">${esc(voters[ui].co)}</span>` : ""}</button></li>`).join("");
  card.innerHTML =
    `<div class="card-head"><h2 tabindex="-1">${esc(f.t)}</h2><button class="icon-btn" data-close title="Close" aria-label="Close details">✕</button></div>` +
    `<div class="meta">${esc(f.d)}</div>` +
    `<ul><li>${f.r ? `<span class="rank">#${f.tie ? "=" : ""}${f.r}</span> in the ${state.year} top 50` : `Not in the ${state.year} top 50`} <span class="sub">${plural(f.v, "vote")}</span></li></ul>` +
    yearsRow("Also on ballots in", filmYears.get(filmKey(f)) || [], "film") +
    `<h3>Chosen by ${plural(vs.length, "critic")}</h3><ul>${items}</ul>`;
  openCard();
}

function openCard() {
  card.classList.add("open");
  card.scrollTop = 0;
  // On a phone the controls and the card would overlap: tuck the controls away.
  if (narrow.matches) setPanelCollapsed(true);
}

card.addEventListener("click", (e) => {
  const el = e.target.closest("[data-film], [data-voter], [data-close], [data-year]");
  if (!el) return;
  // detail 0 = activated from the keyboard: move focus with the content.
  const fromKeys = e.detail === 0;
  if (el.hasAttribute("data-close")) { clearSelection(); if (fromKeys) svg.node().focus(); return; }
  if (el.dataset.year) {
    const { kind, i } = el.dataset;
    setYear(+el.dataset.year, () => select(kind, +i, true, fromKeys));
    return;
  }
  if (el.dataset.film !== undefined) select("film", +el.dataset.film, true, fromKeys);
  else select("voter", +el.dataset.voter, true, fromKeys);
});
card.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { clearSelection(); svg.node().focus(); }
});

// ── Keyboard ─────────────────────────────────────────────────────────────────
// The chart is one tab stop. Arrow keys step through the films on show, most
// votes first; Enter opens the detail card (whose names are buttons, so
// critics are reached from there); Escape clears; + / - / 0 zoom.
function describeFilm(f, pos, total) {
  return `${f.t}${f.d ? ", " + f.d : ""}. ` +
    `${f.r ? `Number ${f.tie ? "equal " : ""}${f.r} in the top 50` : "Not in the top 50"}, ${plural(f.v, "vote")}. ` +
    `Film ${pos + 1} of ${total}.`;
}

function setKbd(pos, announce = true) {
  const list = graph.navFilms;
  if (!list.length) return;
  pos = Math.max(0, Math.min(list.length - 1, pos));
  const n = list[pos];
  kbd.on = true;
  kbd.film = n.f.i;
  nodeLayer.selectAll("circle").classed("kbd", (d) => d === n);
  // Bring it into view if it is off screen.
  const [sx, sy] = d3.zoomTransform(svg.node()).apply([n.x, n.y]);
  const m = 60;
  if (sx < m || sx > width - m || sy < m || sy > height - m) {
    svg.transition().duration(dur(300)).call(zoom.translateTo, n.x, n.y);
  }
  placeKbdTooltip();
  if (announce) announceEl.textContent = describeFilm(n.f, pos, list.length);
}

function placeKbdTooltip() {
  const n = graph && graph.navFilms.find((x) => x.f.i === kbd.film);
  if (!n) return;
  const [sx, sy] = d3.zoomTransform(svg.node()).apply([n.x, n.y]);
  showTooltip({ pageX: sx + n.r * currentZoom, pageY: sy }, n);
}

function clearKbd() {
  kbd.on = false;
  nodeLayer.selectAll("circle").classed("kbd", false);
  hideTooltip();
}

svg.on("focus", () => {
  // Only for keyboard focus; a mouse click on the chart shouldn't light a node.
  if (!graph || !svg.node().matches(":focus-visible")) return;
  const pos = graph.navFilms.findIndex((n) => n.f.i === kbd.film);
  setKbd(pos < 0 ? 0 : pos);
});
svg.on("blur", clearKbd);
svg.on("pointerdown.kbd", clearKbd); // the mouse takes over; arrow keys bring the ring back
svg.on("keydown", (e) => {
  if (!graph) return;
  const list = graph.navFilms;
  const cur = Math.max(0, list.findIndex((n) => n.f.i === kbd.film));
  let pos = null;
  switch (e.key) {
    case "ArrowDown": case "ArrowRight": pos = kbd.on ? cur + 1 : cur; break;
    case "ArrowUp": case "ArrowLeft": pos = kbd.on ? cur - 1 : cur; break;
    case "PageDown": pos = cur + 10; break;
    case "PageUp": pos = cur - 10; break;
    case "Home": pos = 0; break;
    case "End": pos = list.length - 1; break;
    case "Enter": case " ":
      if (kbd.on) { e.preventDefault(); select("film", kbd.film, true, true); }
      return;
    case "Escape":
      if (state.selected) { clearSelection(); announceEl.textContent = "Selection cleared."; }
      return;
    case "+": case "=": svg.transition().duration(dur(250)).call(zoom.scaleBy, 1.5); break;
    case "-": case "_": svg.transition().duration(dur(250)).call(zoom.scaleBy, 1 / 1.5); break;
    case "0": fitTo(graph.nodes, 0.9, 1.6, 400); break;
    default: return;
  }
  e.preventDefault();
  if (pos !== null) setKbd(pos);
});

// ── Tooltip ──────────────────────────────────────────────────────────────────
function showTooltip(event, d) {
  if (d.kind === "film") {
    const f = d.f;
    tooltip.html(
      `<div class="tt-title">${esc(f.t)}</div>` +
      `<div class="tt-sub">${esc(f.d)}</div>` +
      `<div class="tt-votes">${plural(f.v, "vote")}${f.r ? ` · #${f.tie ? "=" : ""}${f.r}` : ""}</div>`);
  } else {
    const v = d.v;
    const inTop = v.f.filter((fi) => films[fi].r).length;
    tooltip.html(
      `<div class="tt-title">${esc(v.n)}</div>` +
      `<div class="tt-sub">${[v.j, v.co].filter(Boolean).map(esc).join(" · ")}</div>` +
      `<div class="tt-votes">${inTop} of ${v.f.length} picks in the top 50</div>`);
  }
  positionTooltip(event);
  tooltip.style("opacity", 1);
}

function positionTooltip(event) {
  const pad = 12;
  const box = tooltip.node().getBoundingClientRect();
  let x = event.pageX + 14;
  let y = event.pageY - 10;
  if (x + box.width + pad > window.innerWidth) x = event.pageX - box.width - 14;
  if (y + box.height + pad > window.innerHeight) y = window.innerHeight - box.height - pad;
  tooltip.style("left", Math.max(pad, x) + "px").style("top", Math.max(pad, y) + "px");
}

function hideTooltip() { tooltip.style("opacity", 0); }

// ── Zoom ─────────────────────────────────────────────────────────────────────
function fitTo(nodes, fill, maxK, duration) {
  if (!nodes.length) return;
  const x0 = d3.min(nodes, (n) => n.x - n.r), x1 = d3.max(nodes, (n) => n.x + n.r);
  const y0 = d3.min(nodes, (n) => n.y - n.r), y1 = d3.max(nodes, (n) => n.y + n.r);
  // Fit to the part of the screen the panels leave free: on wide screens the
  // open card covers the right side; on phones the panel header sits on top
  // and the open card covers the bottom half.
  const open = card.classList.contains("open");
  let top = 0, bottom = height;
  if (narrow.matches) {
    top = document.getElementById("panel").getBoundingClientRect().bottom + 8;
    if (open) bottom = card.getBoundingClientRect().top - 8;
    if (bottom - top < 120) { top = 0; bottom = height; } // panel expanded: don't squeeze
  }
  const w = open && !narrow.matches ? width - card.offsetWidth - 36 : width;
  const h = bottom - top;
  const k = Math.min(maxK, fill * Math.min(w / Math.max(x1 - x0, 1), h / Math.max(y1 - y0, 1)));
  const t = d3.zoomIdentity.translate(w / 2, top + h / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
  (dur(duration) ? svg.transition().duration(dur(duration)) : svg).call(zoom.transform, t);
}

// ── Drag ─────────────────────────────────────────────────────────────────────
function drag(simulation) {
  return d3.drag()
    .on("start", (event, d) => {
      if (!event.active) simulation.alphaTarget(0.2).restart();
      d.fx = d.x; d.fy = d.y;
    })
    .on("drag", (event, d) => { d.fx = event.x; d.fy = event.y; })
    .on("end", (event, d) => {
      if (!event.active) simulation.alphaTarget(0);
      d.fx = null; d.fy = null;
      savePositions(graph.nodes);
      if (state.selected) select(state.selected.kind, state.selected.i, false);
    });
}

// ── Controls ─────────────────────────────────────────────────────────────────
let searchIndex = new Map();

function buildSearch() {
  searchIndex = new Map();
  voters.forEach((v) => searchIndex.set(`${v.n} (${[v.j, v.co].filter(Boolean).join(", ")})`, { kind: "voter", i: v.i }));
  films.forEach((f) => {
    const label = f.d ? `${f.t} (${f.d})` : f.t;
    if (!searchIndex.has(label)) searchIndex.set(label, { kind: "film", i: f.i });
  });
  const opts = [...searchIndex.keys()].sort((a, b) => a.localeCompare(b));
  document.getElementById("searchList").innerHTML = opts.map((o) => `<option value="${esc(o)}"></option>`).join("");
  document.getElementById("search").placeholder = `Search ${state.year}: a critic or a film…`;
}

function setPanelCollapsed(collapsed) {
  const toggle = document.getElementById("panelToggle");
  document.getElementById("panel").classList.toggle("collapsed", collapsed);
  toggle.textContent = collapsed ? "▸" : "▾";
  toggle.setAttribute("aria-expanded", !collapsed);
  toggle.setAttribute("aria-label", collapsed ? "Show controls" : "Hide controls");
  toggle.title = collapsed ? "Expand" : "Collapse";
}

function buildYearButtons(years) {
  const seg = document.getElementById("yearSeg");
  seg.innerHTML = years.map((y) => `<button data-v="${y}" aria-pressed="false">${y}</button>`).join("");
  seg.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    const year = +b.dataset.v;
    if (year === state.year) return;
    // Keep the selected critic or film if they also appear in the new year.
    const sel = state.selected;
    let then;
    if (sel) {
      const key = sel.kind === "voter" ? fold(voters[sel.i].n) : filmKey(films[sel.i]);
      const hit = ((sel.kind === "voter" ? voterYears : filmYears).get(key) || []).find((h) => h.year === year);
      if (hit) then = () => select(sel.kind, hit.i);
    }
    setYear(year, then);
  }));
}

function wireControls() {
  const input = document.getElementById("search");
  input.addEventListener("change", () => {
    const hit = searchIndex.get(input.value);
    if (!hit) return;
    input.value = "";
    select(hit.kind, hit.i, true, true);
  });
  document.querySelectorAll("#topSeg button").forEach((b) => b.addEventListener("click", () => {
    if (state.show === b.dataset.v) return;
    state.show = b.dataset.v;
    document.querySelectorAll("#topSeg button").forEach((x) => {
      x.classList.toggle("on", x === b);
      x.setAttribute("aria-pressed", x === b);
    });
    render();
  }));
  document.getElementById("clearSel").addEventListener("click", clearSelection);
  document.getElementById("resetZoom").addEventListener("click", () => fitTo(graph.nodes, 0.9, 1.6, 500));
  svg.on("click", clearSelection);

  document.getElementById("panelToggle").addEventListener("click", () =>
    setPanelCollapsed(!document.getElementById("panel").classList.contains("collapsed")));

  // On phones the controls start tucked away (and the legend closed inside
  // them) so the network gets the screen.
  if (narrow.matches) {
    setPanelCollapsed(true);
    document.getElementById("legend").open = false;
  }

  // Editing the #year in the address bar switches year.
  window.addEventListener("hashchange", () => {
    const y = +location.hash.slice(1);
    if (polls.has(y) && y !== state.year) setYear(y);
  });

  window.addEventListener("resize", () => {
    width = window.innerWidth;
    height = window.innerHeight;
  });
}
