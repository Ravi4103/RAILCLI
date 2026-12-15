// GET /api/station?code=TNKU&hours=6
// Scrapes https://railradar.in/station/<code> (same method as station_live.py).
// Only env var: ALLOWED_ORIGIN (e.g. https://ravi4103.github.io, no path)

const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN;
const DAY_ORDER = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 };

const fail = (res, status, code, error) => res.status(status).json({ found: false, error, code });

const hhmm = (iso) => (iso && String(iso).includes("T") ? String(iso).split("T")[1].slice(0, 5) : "");
const railradarHours = (h) => (h <= 2 ? 2 : h <= 4 ? 4 : h <= 6 ? 6 : 8);

function runDays(raw) {
  if (!Array.isArray(raw)) return { days: [], freq: "" };
  const seen = [];
  for (const d of raw) {
    const k = String(d).trim().toLowerCase().slice(0, 3);
    if (k in DAY_ORDER && !seen.includes(k)) seen.push(k);
  }
  seen.sort((a, b) => DAY_ORDER[a] - DAY_ORDER[b]);
  const n = seen.length;
  const freq = n === 7 ? "Daily" : n === 1 ? "Weekly" : n === 2 ? "Bi-Weekly" : n === 3 ? "Tri-Weekly" : n ? `${n} Days/Wk` : "";
  return { days: seen.map((d) => d[0].toUpperCase() + d.slice(1)), freq };
}

// Read one JSON object that starts at s[start] === "{" (JS has no raw_decode).
function readObject(s, start) {
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return JSON.parse(s.slice(start, i + 1));
  }
  throw new Error("unterminated JSON");
}

// Next.js hides page data in <script>self.__next_f.push([1,"..."])</script> chunks.
function findBoard(html) {
  let big = "";
  for (const m of html.matchAll(/<script[^>]*>\s*self\.__next_f\.push\(\[1,(.*?)\]\);?\s*<\/script>/gs)) {
    try { big += JSON.parse(m[1]); } catch { /* skip bad chunk */ }
  }
  const win = big.search(/"window"\s*:\s*\{\s*"from"\s*:/);
  if (win < 0) return null;
  let start = -1;
  for (const m of big.slice(0, win).matchAll(/\{\s*"station"\s*:/g)) start = m.index; // last one before "window"
  if (start < 0) return null;
  return readObject(big, start);
}

function shape(board, code) {
  const station = board.station || {};
  const trains = [];
  for (const entry of board.trains || []) {
    const tr = entry.train || {}, st = entry.stop || {}, lv = entry.live || {};
    const number = String(tr.number || "").trim();
    if (!number) continue;

    const nameOf = (v) => (v && typeof v === "object" ? v.name || v.code || "" : String(v || ""));
    const codeOf = (v) => String((v && typeof v === "object" ? v.code : v) || "").toUpperCase();

    const pf = String(st.platform || "").trim();
    const arrRaw = String(st.arrival || "").trim();
    const depRaw = String(st.departure || "").trim();
    const arr = !arrRaw || arrRaw === "-" || codeOf(tr.source) === code ? "SRC" : arrRaw;
    const dep = !depRaw || depRaw === "-" || codeOf(tr.destination) === code ? "DSTN" : depRaw;

    const delay = parseInt(lv.delayMinutes, 10) || 0;
    const liveType = String(lv.type || "").toLowerCase();
    const status =
      liveType === "cancelled" ? "cancelled" :
      delay > 0 ? "late" :
      arr === "SRC" ? "departed" :
      dep === "DSTN" ? "arrived" : "on_time";

    const { days, freq } = runDays(tr.runDays);
    trains.push({
      train_number: number,
      train_name: tr.name || "",
      category: tr.type || "",
      origin: nameOf(tr.source),
      destination: nameOf(tr.destination),
      platform: pf && !["-", "\u2013", "\u2014"].includes(pf) ? `PF${pf}` : "",
      scheduled_arrival: arr,
      scheduled_departure: dep,
      actual_arrival: arr !== "SRC" ? hhmm(lv.expectedArrivalTime) : "SRC",
      actual_departure: dep !== "DSTN" ? hhmm(lv.expectedDepartureTime) : "DSTN",
      delay_min: delay,
      live_type: liveType,
      run_days: days,
      frequency: freq,
      status,
    });
  }
  return {
    found: true,
    station_code: code,
    station_name: station.name || station.city || "",
    window: board.window || {},
    trains,
  };
}

module.exports = async function handler(req, res) {
  const origin = req.headers.origin;
  if (origin && origin === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") return fail(res, 405, "method_not_allowed", "Use GET.");
  if (origin && origin !== ALLOWED_ORIGIN) return fail(res, 403, "origin_not_allowed", "Origin not allowed.");
  if (!ALLOWED_ORIGIN) return fail(res, 500, "not_configured", "Service is not configured.");

  const code = typeof req.query.code === "string" ? req.query.code.trim().toUpperCase() : "";
  if (!/^[A-Z0-9]{1,10}$/.test(code)) return fail(res, 400, "invalid_station", "Station code must be 1-10 letters or digits.");
  const hoursIn = req.query.hours === undefined ? 6 : Number(req.query.hours);
  if (!Number.isInteger(hoursIn) || hoursIn < 1 || hoursIn > 8) return fail(res, 400, "invalid_hours", "Hours must be a whole number from 1 to 8.");

  const url = `https://railradar.in/station/${code.toLowerCase()}?hours=${railradarHours(hoursIn)}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const r = await fetch(url, {
        signal: ctrl.signal,
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.5",
          "Cache-Control": "no-cache",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          Referer: `https://railradar.in/station/${code.toLowerCase()}`,
        },
      });
      if (r.status === 404) return fail(res, 404, "station_not_found", `Station code '${code}' not found.`);
      if (r.status !== 200) return fail(res, 502, "source_error", `Source returned HTTP ${r.status}.`);

      let board = null;
      try { board = findBoard(await r.text()); } catch { board = null; }
      if (board) {
        res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=120");
        return res.status(200).json(shape(board, code));
      }
      if (attempt === 1) await new Promise((ok) => setTimeout(ok, 500)); // same one retry as the Python
    }
    return fail(res, 502, "parse_failed", "Could not read the station page. The site layout may have changed.");
  } catch (e) {
    if (e.name === "AbortError") return fail(res, 504, "source_timeout", "The source took too long.");
    return fail(res, 502, "source_unreachable", "Could not reach the source site.");
  } finally {
    clearTimeout(timer);
  }
};
