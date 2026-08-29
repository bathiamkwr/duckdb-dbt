/* runwatch — a small client-side dbt run monitor
 * Reads dbt's manifest.json + run_results.json (produced under target/)
 * entirely in the browser. Nothing is uploaded anywhere.
 */

(() => {
  "use strict";

  /* ------------------------------------------------------------------
   * DEFAULT_TARGET_DIR — set this to your dbt project's target dir to
   * have runwatch load it automatically on page open. Can be:
   *   - a relative path, e.g. "./target"   (page must be served over
   *     http/https from a folder that can see it — file:// won't work
   *     due to browser restrictions on reading local files via fetch,
   *     and the path is resolved against your http server's document
   *     root, not your OS filesystem — an absolute path like
   *     "/Users/you/project/target" will not resolve unless your
   *     server root actually is "/")
   *   - an absolute URL, e.g. "http://localhost:8080/target"
   *
   * This can also be set per-load without editing this file, via:
   *   - a URL query param:  index.html?target=./target
   *   - the "target dir" field in the top bar (persisted in this
   *     browser via localStorage, so it's remembered next time)
   * Priority: URL query param > localStorage > this constant.
   *
   * If your dbt project lives on disk and you're not running a local
   * http server, skip this entirely and use "Connect folder…" in the
   * top bar instead — it reads the two JSON files straight off disk.
   * ------------------------------------------------------------------ */
  const DEFAULT_TARGET_DIR = "";

  const LS_KEY = "runwatch:targetPath";

  const state = {
    manifest: null,
    runResults: null,
    nodes: [],      // merged, enriched per-executed-node records
    nodesById: new Map(),
    dirHandle: null, // set when loaded via the File System Access API
  };

  const STATUS_ORDER = ["error", "fail", "warn", "skipped", "success", "pass"];
  const STATUS_META = {
    success: { label: "Success", color: "var(--ok)", cls: "success" },
    pass:    { label: "Pass",    color: "var(--ok)", cls: "pass" },
    error:   { label: "Error",   color: "var(--fail)", cls: "error" },
    fail:    { label: "Fail",    color: "var(--fail)", cls: "fail" },
    warn:    { label: "Warn",    color: "var(--warn)", cls: "warn" },
    skipped: { label: "Skipped", color: "var(--skip)", cls: "skipped" },
  };

  const isFailStatus = s => s === "error" || s === "fail";
  const isOkStatus = s => s === "success" || s === "pass";

  /* ----------------------------------------------------------------
     Boot / tabs
  ---------------------------------------------------------------- */
  document.querySelectorAll(".rail-tab").forEach(tab => {
    tab.addEventListener("click", () => switchTab(tab.dataset.tab));
  });

  function switchTab(name) {
    document.querySelectorAll(".rail-tab").forEach(t => {
      const active = t.dataset.tab === name;
      t.classList.toggle("is-active", active);
      t.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".panel").forEach(p => {
      p.hidden = p.dataset.panel !== name;
    });
    const titles = {
      overview: ["Overview", "Run status, timing and headline numbers."],
      failures: ["Failures", "Every model or test that errored, failed, or produced a warning."],
      timeline: ["Timeline", "What ran, in what order, and for how long."],
      lineage:  ["Lineage", "Dependency graph of the executed models."],
    };
    const [title, sub] = titles[name] || ["", ""];
    document.getElementById("pageTitle").textContent = title;
    document.getElementById("pageSub").textContent = sub;
  }

  /* ----------------------------------------------------------------
     File loading
  ---------------------------------------------------------------- */
  const fileManifest = document.getElementById("fileManifest");
  const fileRunResults = document.getElementById("fileRunResults");

  fileManifest.addEventListener("change", e => handleFile(e, "manifest"));
  fileRunResults.addEventListener("change", e => handleFile(e, "runResults"));

  function handleFile(e, kind) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const json = JSON.parse(reader.result);
        state[kind] = json;
        document.getElementById(kind === "manifest" ? "dotManifest" : "dotRunResults")
          .classList.add("is-loaded");
        tryBuild();
      } catch (err) {
        alert(`Couldn't parse ${file.name} as JSON:\n${err.message}`);
      }
    };
    reader.readAsText(file);
  }

  /* ----------------------------------------------------------------
     Load from a target-dir path (fetch) or a connected folder
     (File System Access API)
  ---------------------------------------------------------------- */
  const pathInput = document.getElementById("targetPathInput");
  const pathStatus = document.getElementById("pathStatus");
  const btnLoadPath = document.getElementById("btnLoadPath");
  const btnConnectFolder = document.getElementById("btnConnectFolder");
  const btnRefreshPath = document.getElementById("btnRefreshPath");

  const urlParams = new URLSearchParams(window.location.search);

  // Only show "Connect folder" where the File System Access API exists
  // (Chrome/Edge; not Firefox/Safari, and not over plain file:// in some browsers).
  if ("showDirectoryPicker" in window) {
    btnConnectFolder.hidden = false;
    btnConnectFolder.addEventListener("click", connectFolder);
  }

  btnLoadPath.addEventListener("click", () => loadFromPath(pathInput.value.trim()));
  pathInput.addEventListener("keydown", e => {
    if (e.key === "Enter") loadFromPath(pathInput.value.trim());
  });
  btnRefreshPath.addEventListener("click", () => {
    if (state.dirHandle) reloadFromFolder(state.dirHandle);
    else loadFromPath(pathInput.value.trim());
  });

  /**
   * Fetch manifest.json / run_results.json from a target-dir path.
   * The path is resolved as a URL against wherever this page is being
   * served from — it is NOT your OS filesystem. A relative path like
   * "target" or "./target" works if that folder is reachable from your
   * http server's document root; an absolute filesystem path like
   * "/Users/you/project/target" will 404 unless your server root is
   * literally "/". If you're not running a local server, use
   * "Connect folder…" instead — it reads files straight off disk.
   */

  function setPathStatus(msg, kind) {
    pathStatus.hidden = !msg;
    pathStatus.textContent = msg || "";
    pathStatus.className = "path-status" + (kind ? ` is-${kind}` : "");
  }

  function joinPath(base, file) {
    if (!base) return file;
    return base.endsWith("/") ? base + file : base + "/" + file;
  }

  async function loadFromPath(path) {
    if (!path) { setPathStatus("Enter a target dir path first.", "error"); return; }
    setPathStatus(`Loading from ${path} …`);
    const bust = `?_=${Date.now()}`; // avoid stale cache on refresh
    try {
      const [manifestRes, runResultsRes] = await Promise.all([
        fetch(joinPath(path, "manifest.json") + bust),
        fetch(joinPath(path, "run_results.json") + bust),
      ]);
      if (!manifestRes.ok) throw new Error(`manifest.json → HTTP ${manifestRes.status}`);
      if (!runResultsRes.ok) throw new Error(`run_results.json → HTTP ${runResultsRes.status}`);
      state.manifest = await manifestRes.json();
      state.runResults = await runResultsRes.json();
      state.dirHandle = null;

      localStorage.setItem(LS_KEY, path);
      document.getElementById("dotManifest").classList.add("is-loaded");
      document.getElementById("dotRunResults").classList.add("is-loaded");
      btnRefreshPath.hidden = false;
      setPathStatus(`Loaded from ${path}`, "ok");
      tryBuild();
    } catch (err) {
      setPathStatus(
        `Couldn't load from "${path}": ${err.message}. ` +
        `If you're opening this file directly (file://), browsers block reading local files this way — ` +
        `serve the folder over http, or use "Connect folder…" instead. See the README.`,
        "error"
      );
    }
  }

  async function connectFolder() {
    try {
      const handle = await window.showDirectoryPicker();
      await reloadFromFolder(handle);
    } catch (err) {
      // user cancelled the picker — not an error worth surfacing
      if (err && err.name !== "AbortError") setPathStatus(`Couldn't read folder: ${err.message}`, "error");
    }
  }

  async function reloadFromFolder(handle) {
    setPathStatus(`Reading ${handle.name}/ …`);
    try {
      const manifestFile = await (await handle.getFileHandle("manifest.json")).getFile();
      const runResultsFile = await (await handle.getFileHandle("run_results.json")).getFile();
      state.manifest = JSON.parse(await manifestFile.text());
      state.runResults = JSON.parse(await runResultsFile.text());
      state.dirHandle = handle;

      pathInput.value = handle.name + "/  (connected folder)";
      document.getElementById("dotManifest").classList.add("is-loaded");
      document.getElementById("dotRunResults").classList.add("is-loaded");
      btnRefreshPath.hidden = false;
      setPathStatus(`Loaded from connected folder "${handle.name}/"`, "ok");
      tryBuild();
    } catch (err) {
      setPathStatus(
        `Couldn't find manifest.json / run_results.json in "${handle.name}/": ${err.message}. ` +
        `Make sure you selected your dbt target/ folder.`,
        "error"
      );
    }
  }

  // Resolve initial path: ?target= query param > localStorage > the
  // DEFAULT_TARGET_DIR constant at the top of this file.
  const initialPath = urlParams.get("target") || localStorage.getItem(LS_KEY) || DEFAULT_TARGET_DIR;
  pathInput.value = initialPath;
  if (initialPath) {
    loadFromPath(initialPath).catch(() => {});
  }

  function tryBuild() {
    if (!state.manifest || !state.runResults) return;
    build();
    document.getElementById("emptyState").hidden = true;
    document.querySelectorAll(".panel").forEach(p => p.hidden = p.dataset.panel !== "overview");
    switchTab("overview");
  }

  /* ----------------------------------------------------------------
     Build merged node model
  ---------------------------------------------------------------- */
  function build() {
    const manifestNodes = Object.assign({}, state.manifest.nodes || {}, state.manifest.sources || {});
    const results = state.runResults.results || [];

    const nodes = results.map(r => {
      const m = manifestNodes[r.unique_id] || {};
      const timing = r.timing || [];
      const execTiming = timing.find(t => t.name === "execute") || timing[timing.length - 1] || null;
      const compileTiming = timing.find(t => t.name === "compile") || timing[0] || null;
      const startedAt = compileTiming ? new Date(compileTiming.started_at) :
                         (execTiming ? new Date(execTiming.started_at) : null);
      const completedAt = execTiming ? new Date(execTiming.completed_at) :
                           (compileTiming ? new Date(compileTiming.completed_at) : null);

      const dependsOn = (m.depends_on && m.depends_on.nodes) ? m.depends_on.nodes : [];

      return {
        id: r.unique_id,
        name: m.name || r.unique_id.split(".").pop(),
        resourceType: m.resource_type || guessType(r.unique_id),
        status: (r.status || "unknown").toLowerCase(),
        executionTime: typeof r.execution_time === "number" ? r.execution_time : null,
        threadId: r.thread_id || "—",
        message: r.message || null,
        startedAt,
        completedAt,
        dependsOn: dependsOn.filter(id => results.some(rr => rr.unique_id === id)),
        schema: m.schema || null,
        materialized: (m.config && m.config.materialized) || null,
        rowsAffected: (r.adapter_response && (r.adapter_response.rows_affected ?? null)) ?? null,
      };
    });

    state.nodes = nodes;
    state.nodesById = new Map(nodes.map(n => [n.id, n]));

    renderRunMeta();
    renderOverview();
    renderFailures();
    renderTimeline();
    renderLineage();
  }

  function guessType(id) {
    return id.split(".")[0] || "node";
  }

  function fmtDuration(sec) {
    if (sec == null || isNaN(sec)) return "—";
    if (sec < 1) return `${Math.round(sec * 1000)}ms`;
    if (sec < 60) return `${sec.toFixed(2)}s`;
    const m = Math.floor(sec / 60);
    const s = (sec - m * 60).toFixed(1);
    return `${m}m ${s}s`;
  }

  function fmtTime(d) {
    if (!d) return "—";
    return d.toLocaleTimeString(undefined, { hour12: false });
  }

  /* ----------------------------------------------------------------
     Run meta (rail)
  ---------------------------------------------------------------- */
  function renderRunMeta() {
    const meta = state.runResults.metadata || {};
    const box = document.getElementById("runMeta");
    const val = document.getElementById("runInvocation");
    if (meta.invocation_id) {
      val.textContent = meta.invocation_id;
      box.hidden = false;
    } else {
      box.hidden = true;
    }
  }

  /* ----------------------------------------------------------------
     Overview
  ---------------------------------------------------------------- */
  function renderOverview() {
    const nodes = state.nodes;
    const total = nodes.length;
    const failed = nodes.filter(n => isFailStatus(n.status));
    const ok = nodes.filter(n => isOkStatus(n.status));
    const skipped = nodes.filter(n => n.status === "skipped");
    const warned = nodes.filter(n => n.status === "warn");

    const durations = nodes.map(n => n.executionTime).filter(v => typeof v === "number");
    const totalExec = durations.reduce((a, b) => a + b, 0);
    const avgExec = durations.length ? totalExec / durations.length : 0;

    const starts = nodes.map(n => n.startedAt).filter(Boolean);
    const ends = nodes.map(n => n.completedAt).filter(Boolean);
    const wallStart = starts.length ? new Date(Math.min(...starts.map(d => +d))) : null;
    const wallEnd = ends.length ? new Date(Math.max(...ends.map(d => +d))) : null;
    const wallSeconds = (state.runResults.elapsed_time != null)
      ? state.runResults.elapsed_time
      : (wallStart && wallEnd ? (wallEnd - wallStart) / 1000 : null);

    const slowest = [...nodes].filter(n => n.executionTime != null)
      .sort((a, b) => b.executionTime - a.executionTime)[0];

    const kpis = [
      { label: "Models run", value: total, sub: `${new Set(nodes.map(n=>n.resourceType)).size} resource type(s)`, accent: "var(--accent)" },
      { label: "Succeeded", value: ok.length, sub: total ? `${Math.round(ok.length/total*100)}% of run` : "", accent: "var(--ok)" },
      { label: "Failed", value: failed.length, sub: failed.length ? "needs attention" : "none — clean run", accent: "var(--fail)" },
      { label: "Skipped / warn", value: skipped.length + warned.length, sub: `${skipped.length} skipped · ${warned.length} warn`, accent: "var(--warn)" },
      { label: "Total run time", value: fmtDuration(wallSeconds), sub: wallStart ? `${fmtTime(wallStart)} → ${fmtTime(wallEnd)}` : "", accent: "var(--accent)" },
      { label: "Slowest model", value: slowest ? fmtDuration(slowest.executionTime) : "—", sub: slowest ? slowest.name : "", accent: "var(--warn)" },
      { label: "Avg. model time", value: fmtDuration(avgExec), sub: `${durations.length} timed models`, accent: "var(--accent)" },
      { label: "Sum of exec time", value: fmtDuration(totalExec), sub: "sequential total across models", accent: "var(--accent)" },
    ];

    const grid = document.getElementById("kpiGrid");
    grid.innerHTML = kpis.map(k => `
      <div class="kpi" style="--kpi-accent:${k.accent}">
        <div class="kpi__label">${k.label}</div>
        <div class="kpi__value">${k.value}</div>
        <div class="kpi__sub">${k.sub || "&nbsp;"}</div>
      </div>
    `).join("");

    // status breakdown bars
    const counts = {};
    nodes.forEach(n => { counts[n.status] = (counts[n.status] || 0) + 1; });
    const bars = document.getElementById("statusBars");
    const order = Object.keys(counts).sort((a, b) => STATUS_ORDER.indexOf(a) - STATUS_ORDER.indexOf(b));
    bars.innerHTML = order.map(status => {
      const meta = STATUS_META[status] || { label: status, color: "var(--text-faint)" };
      const pct = total ? Math.round(counts[status] / total * 100) : 0;
      return `
        <div class="status-bar">
          <div class="status-bar__label"><span class="status-bar__dot" style="background:${meta.color}"></span>${meta.label}</div>
          <div class="status-bar__track"><div class="status-bar__fill" style="width:${pct}%;background:${meta.color}"></div></div>
          <div class="status-bar__count">${counts[status]}</div>
        </div>`;
    }).join("") || `<p class="failures-empty">No results.</p>`;

    // slowest table
    const slowestBody = document.querySelector("#slowestTable tbody");
    const top = [...nodes].filter(n => n.executionTime != null)
      .sort((a, b) => b.executionTime - a.executionTime).slice(0, 6);
    slowestBody.innerHTML = top.map(n => `
      <tr>
        <td class="mono">${escapeHtml(n.name)}</td>
        <td class="mono">${fmtDuration(n.executionTime)}</td>
      </tr>
    `).join("") || `<tr><td colspan="2">No timing data.</td></tr>`;

    // run details
    const args = state.runResults.args || {};
    const meta2 = state.runResults.metadata || {};
    const details = [
      ["dbt version", meta2.dbt_version || "—"],
      ["Command", args.which || args.rpc_method || "—"],
      ["Target", args.target || "—"],
      ["Threads", args.threads || "—"],
      ["Generated at", meta2.generated_at ? new Date(meta2.generated_at).toLocaleString() : "—"],
      ["Wall time window", wallStart ? `${fmtTime(wallStart)} – ${fmtTime(wallEnd)}` : "—"],
    ];
    document.getElementById("runDetails").innerHTML = details.map(([label, value]) => `
      <div class="detail-item">
        <div class="detail-item__label">${label}</div>
        <div class="detail-item__value">${escapeHtml(String(value))}</div>
      </div>
    `).join("");

    // rail badge
    const badge = document.getElementById("failBadge");
    if (failed.length) { badge.hidden = false; badge.textContent = failed.length; }
    else { badge.hidden = true; }
  }

  /* ----------------------------------------------------------------
     Failures
  ---------------------------------------------------------------- */
  function renderFailures() {
    const failed = state.nodes.filter(n => isFailStatus(n.status) || n.status === "warn");
    document.getElementById("failCount").textContent = failed.length
      ? `${failed.length} item(s)` : "";

    const list = document.getElementById("failuresList");
    if (!failed.length) {
      list.innerHTML = `<div class="failures-empty">No failures or warnings in this run. 🎉</div>`;
      return;
    }
    list.innerHTML = failed
      .sort((a, b) => (a.status === b.status ? 0 : isFailStatus(a.status) ? -1 : 1))
      .map(n => `
        <div class="failure">
          <div class="failure__head">
            <span class="failure__name">${escapeHtml(n.name)}</span>
            <span class="failure__meta">${STATUS_META[n.status]?.label || n.status} · ${fmtDuration(n.executionTime)} · thread ${escapeHtml(n.threadId)}</span>
          </div>
          ${n.message ? `<div class="failure__msg">${escapeHtml(n.message)}</div>` : ""}
        </div>
      `).join("");
  }

  /* ----------------------------------------------------------------
     Timeline
  ---------------------------------------------------------------- */
  function renderTimeline() {
    const timed = state.nodes.filter(n => n.startedAt && n.completedAt);
    const scale = document.getElementById("timelineScale");
    const body = document.getElementById("timelineBody");

    if (!timed.length) {
      scale.innerHTML = "";
      body.innerHTML = `<p class="failures-empty">No timing data available in run_results.json.</p>`;
      return;
    }

    const ordered = [...timed].sort((a, b) => a.startedAt - b.startedAt);
    const globalStart = Math.min(...ordered.map(n => +n.startedAt));
    const globalEnd = Math.max(...ordered.map(n => +n.completedAt));
    const span = Math.max(globalEnd - globalStart, 1);

    // scale ticks (6 ticks across)
    const tickCount = 6;
    let ticks = "";
    for (let i = 0; i <= tickCount; i++) {
      const pct = (i / tickCount) * 100;
      const t = (span / 1000) * (i / tickCount);
      ticks += `<span style="left:${pct}%">+${t.toFixed(1)}s</span>`;
    }
    scale.innerHTML = ticks;

    body.innerHTML = ordered.map(n => {
      const left = ((+n.startedAt - globalStart) / span) * 100;
      const rawWidth = ((+n.completedAt - +n.startedAt) / span) * 100;
      const width = Math.max(rawWidth, 0.6);
      const meta = STATUS_META[n.status] || { cls: "skipped" };
      const title = `${n.name} · ${STATUS_META[n.status]?.label || n.status} · ${fmtDuration(n.executionTime)} · thread ${n.threadId}`;
      return `
        <div class="tl-row">
          <div class="tl-row__label" title="${escapeHtml(n.name)}">${escapeHtml(n.name)}</div>
          <div class="tl-row__track">
            <div class="tl-bar status-${meta.cls}" style="left:${left}%;width:${width}%" title="${escapeHtml(title)}">
              <div class="tl-bar__fill"></div>
              <span class="tl-bar__label">${fmtDuration(n.executionTime)}</span>
            </div>
          </div>
        </div>`;
    }).join("");
  }

  /* ----------------------------------------------------------------
     Lineage — layered DAG (longest-path leveling), rendered as SVG
  ---------------------------------------------------------------- */
  function renderLineage() {
    const nodes = state.nodes;
    const canvas = document.getElementById("lineageCanvas");
    const detail = document.getElementById("lineageDetail");
    detail.innerHTML = `<p class="lineage-detail__empty">Select a model to see its upstream and downstream dependencies.</p>`;

    if (!nodes.length) { canvas.innerHTML = ""; return; }

    const byId = state.nodesById;
    // children map
    const children = new Map(nodes.map(n => [n.id, []]));
    nodes.forEach(n => n.dependsOn.forEach(dep => {
      if (children.has(dep)) children.get(dep).push(n.id);
    }));

    // level = longest path from a root (node with no in-graph deps)
    const level = new Map();
    function computeLevel(id, seen) {
      if (level.has(id)) return level.get(id);
      if (seen.has(id)) return 0; // guard against cycles
      seen.add(id);
      const n = byId.get(id);
      const deps = n.dependsOn;
      const lvl = deps.length ? Math.max(...deps.map(d => computeLevel(d, seen))) + 1 : 0;
      level.set(id, lvl);
      return lvl;
    }
    nodes.forEach(n => computeLevel(n.id, new Set()));

    const maxLevel = Math.max(...[...level.values()]);
    const columns = [];
    for (let i = 0; i <= maxLevel; i++) columns.push([]);
    nodes.forEach(n => columns[level.get(n.id)].push(n));
    columns.forEach(col => col.sort((a, b) => a.name.localeCompare(b.name)));

    const colWidth = 190;
    const rowHeight = 40;
    const nodeW = 152;
    const nodeH = 26;
    const paddingX = 30, paddingY = 24;
    const maxRows = Math.max(...columns.map(c => c.length), 1);

    const width = paddingX * 2 + colWidth * (maxLevel + 1);
    const height = paddingY * 2 + rowHeight * maxRows;

    const pos = new Map();
    columns.forEach((col, ci) => {
      const colH = col.length * rowHeight;
      const offsetY = (height - colH) / 2;
      col.forEach((n, ri) => {
        pos.set(n.id, {
          x: paddingX + ci * colWidth,
          y: offsetY + ri * rowHeight + rowHeight / 2,
        });
      });
    });

    // edges
    let edgesSvg = "";
    nodes.forEach(n => {
      n.dependsOn.forEach(depId => {
        const p1 = pos.get(depId), p2 = pos.get(n.id);
        if (!p1 || !p2) return;
        const x1 = p1.x + nodeW, y1 = p1.y;
        const x2 = p2.x, y2 = p2.y;
        const mx = (x1 + x2) / 2;
        edgesSvg += `<path class="lin-edge" data-from="${depId}" data-to="${n.id}" d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" />`;
      });
    });

    // nodes
    let nodesSvg = "";
    nodes.forEach(n => {
      const p = pos.get(n.id);
      const meta = STATUS_META[n.status] || { color: "var(--skip)", cls: "skipped" };
      nodesSvg += `
        <g class="lin-node status-${meta.cls}" data-id="${n.id}" transform="translate(${p.x},${p.y - nodeH / 2})">
          <rect width="${nodeW}" height="${nodeH}" rx="6" fill="${meta.color}" stroke="rgba(0,0,0,.25)"></rect>
          <text x="${nodeW / 2}" y="${nodeH / 2 + 4}" text-anchor="middle">${escapeHtml(truncate(n.name, 20))}</text>
        </g>`;
    });

    canvas.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
        <g>${edgesSvg}</g>
        <g>${nodesSvg}</g>
      </svg>`;

    canvas.querySelectorAll(".lin-node").forEach(g => {
      g.addEventListener("click", () => selectLineageNode(g.dataset.id));
    });
  }

  function selectLineageNode(id) {
    const n = state.nodesById.get(id);
    if (!n) return;

    const canvas = document.getElementById("lineageCanvas");
    const upstream = new Set(n.dependsOn);
    const downstream = new Set(
      state.nodes.filter(m => m.dependsOn.includes(id)).map(m => m.id)
    );
    const related = new Set([id, ...upstream, ...downstream]);

    canvas.querySelectorAll(".lin-node").forEach(g => {
      const gid = g.dataset.id;
      g.classList.toggle("is-selected", gid === id);
      g.classList.toggle("is-dim", !related.has(gid));
    });
    canvas.querySelectorAll(".lin-edge").forEach(e => {
      const active = e.dataset.from === id || e.dataset.to === id;
      e.classList.toggle("is-active", active);
      e.classList.toggle("is-dim", !active);
    });

    const meta = STATUS_META[n.status] || { label: n.status, color: "var(--skip)" };
    const upList = n.dependsOn.map(id2 => state.nodesById.get(id2)).filter(Boolean);
    const downList = state.nodes.filter(m => m.dependsOn.includes(id));

    document.getElementById("lineageDetail").innerHTML = `
      <h4>${escapeHtml(n.name)}</h4>
      <span class="ld-status" style="background:${meta.color}22;color:${meta.color};border:1px solid ${meta.color}55">${meta.label}</span>
      <div class="detail-item">
        <div class="detail-item__label">Duration</div>
        <div class="detail-item__value">${fmtDuration(n.executionTime)}</div>
      </div>
      <div class="ld-section">
        <div class="ld-section__label">Depends on (${upList.length})</div>
        ${upList.length ? `<ul>${upList.map(u => `<li>${escapeHtml(u.name)}</li>`).join("")}</ul>` : `<div class="ld-empty">No upstream models in this run.</div>`}
      </div>
      <div class="ld-section">
        <div class="ld-section__label">Required by (${downList.length})</div>
        ${downList.length ? `<ul>${downList.map(d => `<li>${escapeHtml(d.name)}</li>`).join("")}</ul>` : `<div class="ld-empty">Nothing downstream in this run.</div>`}
      </div>
    `;
  }

  /* ----------------------------------------------------------------
     Helpers
  ---------------------------------------------------------------- */
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function truncate(str, n) {
    return str.length > n ? str.slice(0, n - 1) + "…" : str;
  }

})();
