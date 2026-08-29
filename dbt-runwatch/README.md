# runwatch — a small dbt run monitor

A single-page, client-side web app for keeping an eye on your dbt runs:
failed models, execution times, an execution timeline, and a lineage
(dependency) view. Everything runs in your browser — no server, no
database, no data leaves your machine.


### 1. Point it at your `target dir` (recommended)

Type or paste the path to your dbt project's `target/` folder into the
**`target dir`** field and click **Load**. The app fetches
`manifest.json` and `run_results.json` from `<path>/manifest.json` and
`<path>/run_results.json`.

This requires the page (and the `target/` folder) to be served over
**http(s)**, not opened as a bare `file://` path — browsers block
`fetch()` of local files for security. The easiest way:

```bash
# from your dbt project root
python3 -m http.server 8000
```

then open `http://localhost:8000/dbt-runwatch/index.html` and set
`target dir` to `../../target` (relative to the app) or
`http://localhost:8000/dbt/target/` (absolute).

**Setting the path as a variable**, three ways, in priority order:

1. URL query string — bookmark or link directly to a run:
   `index.html?target=http://localhost:8000/dbt/target/`
2. Browser memory — whatever path you last typed into the field is
   saved in `localStorage` and reloaded automatically next time.
3. Hard-coded default — open `app.js` and change **one line** near the
   top of the file:
   ```js
   const DEFAULT_TARGET_DIR = "./target";
   ```

**Important:** the path is resolved as a URL against wherever your
http server's document root is — it is **not** your Mac/Linux/Windows
filesystem. An absolute path like `/Users/you/project/dbt/target` will
404 unless your server's root genuinely is `/`. If you started the
server from inside your dbt project folder, just use the relative
path `target` (or `./target`), not the full absolute path.

Click the **⟳** button that appears after a successful load to re-fetch
the same path — handy for checking on a run that's still in progress.

### 2. Connect the folder directly (Chrome / Edge) — recommended if you don't want to run a server

Click **"Connect folder…"** and pick your `target/` folder from the
native file dialog. This uses the File System Access API to read the
two JSON files straight off disk — no server, no path typing, and no
absolute-vs-relative path confusion. Click **⟳** afterwards to re-read
the same folder after a new dbt run. (Not available in Firefox/Safari,
which don't support this API yet — use option 1 or 3 instead.)

### 3. Upload files manually

Open **"Upload files manually"** in the top bar and pick
`manifest.json` and `run_results.json` individually. Works anywhere,
including plain `file://`, but you'll need to re-pick them after every
run.

---

Whichever method you use, the two files are read locally in your
browser — they are never uploaded anywhere.

## Where to find your dbt artifact files

Every time you run `dbt run`, `dbt build`, `dbt test`, or similar,
dbt writes its artifacts to the **`target/`** directory inside your
dbt project:

```
<your_dbt_project>/
└── target/
    ├── manifest.json      ← project structure & model dependencies
    ├── run_results.json   ← what ran, status, timing, error messages
    ├── catalog.json       ← (not used by this app)
    └── ...
```

- `manifest.json` is written on every `dbt` invocation that parses
  your project (`run`, `build`, `test`, `compile`, `docs generate`,
  etc.). It describes every model and its `depends_on` relationships
  — this is what powers the **Lineage** view.
- `run_results.json` is written after any invocation that actually
  executes nodes (`run`, `build`, `test`). It contains per-model
  status, `execution_time`, `timing` (compile/execute start & end
  timestamps), `thread_id`, and error `message`s — this is what
  powers **Overview**, **Failures**, and **Timeline**.

If you've customized dbt's `target-path` in `dbt_project.yml`, look
there instead of `target/`. In CI, make sure your pipeline uploads
these two files as build artifacts so you can download and drop them
into this app after a run.

**Tip:** run `dbt build` (not just `dbt run`) if you also want test
results included in the same `run_results.json`.

## Project structure

```
dbt-runwatch/
├── index.html   Page structure and layout
├── style.css    Visual design (dark, control-room style)
├── app.js       Parsing, computation, and rendering
└── README.md    This file
```

## Notes & limitations

- This is intentionally a static, front-end-only tool — there's no
  backend, no persistence, and no aggregation across multiple runs.
  Each time you load files, you're looking at a single run.
- Lineage is built only from nodes that are present in
  `run_results.json` (i.e. what was actually executed), using
  `depends_on` from `manifest.json` to draw edges between them.
- Timing bars use the `execute` phase of each node's `timing` array
  (falling back to `compile` if `execute` isn't present), so very
  fast models may render as a thin sliver — hover for the exact
  duration.
- Works fully offline once the page is open, except for the two
  Google Fonts used for typography (falls back to system fonts if
  offline).
