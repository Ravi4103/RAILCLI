// GET /api/pnr?pnr=1234567890  -> ConfirmTKT lookup, same logic as pnr_lookup.py
// Only env var needed: ALLOWED_ORIGIN (e.g. https://ravi4103.github.io, no path)

const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN;
const HOST = "https://cttrainsapi.confirmtkt.com";
const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
  "Content-Type": "application/json",
  Origin: "https://www.confirmtkt.com",
  Referer: "https://www.confirmtkt.com/",
};
const NOT_FOUND_RE = /FLUSHED PNR|PNR NOT YET GENERATED|PNR NOT FOUND|INVALID PNR|NO PNR|NOT GENERATED/i;
const WL_TOKENS = ["WL", "GNWL", "CKWL", "PQWL", "RLWL", "RSWL", "RLGN", "GNRS", "RQWL", "TQWL", "DPWL", "PANEL"];

const fail = (res, status, code, error) => res.status(status).json({ found: false, error, code });

// ---------- small helpers (ported from pnr_lookup.py) ----------
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const has = (v) => (Array.isArray(v) ? v.length > 0 : Boolean(v));

function ci(obj, ...keys) {
  if (!isObj(obj)) return undefined;
  for (const k of keys) if (obj[k] != null) return obj[k];
  const lower = {};
  for (const [k, v] of Object.entries(obj)) lower[k.toLowerCase()] = v;
  for (const k of keys) if (lower[k.toLowerCase()] != null) return lower[k.toLowerCase()];
  return undefined;
}

function clean(v) {
  if (v == null) return null;
  const s = String(v).replace(/\s+/g, " ").trim();
  return !s || ["NULL", "NONE", "N/A", "NA", "-"].includes(s.toUpperCase()) ? null : s;
}

function normKind(text) {
  if (!text) return "UNKNOWN";
  const t = String(text).toUpperCase().trim();
  if (t.includes("CNF") || t.includes("CONFIRMED")) return "CNF";
  if (/\bRAC\b/.test(t) || t.startsWith("RAC")) return "RAC";
  if (t.includes("CANCEL") || /\bCAN\b/.test(t) || t.includes("REGRET")) return "CAN";
  if (/\bWL\b/.test(t) || WL_TOKENS.some((k) => t.includes(k)) || t.includes("WAITLIST") || t.includes("WAIT LIST")) return "WL";
  return "UNKNOWN";
}

function normStatus(text) {
  const raw = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!raw) return "";
  const kind = normKind(raw);
  const m = raw.match(/\d+/);
  if (kind === "CNF") return "CNF";
  if (kind === "RAC") return m ? `RAC ${m[0]}` : "RAC";
  if (kind === "WL") {
    const slash = raw.match(/\/\s*WL\s*\/?\s*(\d+)/i);
    const wl = raw.match(/\bWL\s*\/?\s*(\d+)/i);
    const num = slash ? slash[1] : wl ? wl[1] : m ? m[0] : null;
    return num ? `WL ${num}` : "WL";
  }
  if (kind === "CAN") return "CAN";
  return raw;
}

function stationPair(code, name) {
  const c = clean(code);
  const n = clean(name);
  if (c && n) return `${c.toUpperCase()} | ${n}`;
  return c ? c.toUpperCase() : n;
}

function splitCoachBerth(text) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!s || ["--", "-", "N/A", "NA"].includes(s)) return [null, null];
  const parts = s.split(/[/,|]+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) return [parts[0], parts[1]];
  const tokens = s.split(" ");
  if (tokens.length >= 2) return [tokens[0], tokens.slice(1).join(" ")];
  return [s, null];
}

// ---------- ConfirmTKT call ----------
function extractNode(payload) {
  const data = ci(payload, "data");
  if (isObj(data)) {
    const inner = ci(data, "pnrResponse", "pnrData", "pnrStatus");
    if (isObj(inner)) return inner;
    if (has(ci(data, "passengerStatus", "PassengerStatus", "trainNumber", "TrainNo"))) return data;
  }
  const direct = ci(payload, "pnrResponse", "pnrData", "pnrStatus");
  if (isObj(direct)) return direct;
  if (has(ci(payload, "passengerStatus", "PassengerStatus", "trainNumber", "TrainNo"))) return payload;
  return null;
}

async function fetchNode(pnr, signal) {
  const endpoints = [
    {
      method: "POST",
      url: `${HOST}/api/v2/ctpro/mweb/${pnr}?` +
        new URLSearchParams({ querysource: "ct-mweb", locale: "en", getHighChanceText: "true", livePnr: "true" }),
      body: { proPlanName: "CP7", emailId: "", tempToken: "" },
    },
    { method: "GET", url: `${HOST}/api/v1/pnr/${pnr}?locale=en` },
  ];
  let lastErr = "ConfirmTkt PNR request failed.";
  for (const ep of endpoints) {
    try {
      const resp = await fetch(ep.url, {
        method: ep.method,
        headers: HEADERS,
        body: ep.body ? JSON.stringify(ep.body) : undefined,
        signal,
      });
      if (resp.status !== 200) { lastErr = `ConfirmTkt returned HTTP ${resp.status}`; continue; }
      const payload = await resp.json();
      if (!isObj(payload)) { lastErr = "Unexpected ConfirmTkt PNR response format."; continue; }

      const errVal = ci(payload, "error", "errorMessage", "message");
      const errTxt = clean(isObj(errVal) ? ci(errVal, "message", "error", "msg") : errVal);
      const node = extractNode(payload);
      if (!node) { if (errTxt) lastErr = errTxt; continue; }

      const hasPax = has(ci(node, "passengerStatus", "PassengerStatus", "passengers"));
      const hasTrain = Boolean(clean(ci(node, "trainNumber", "TrainNo", "trainNo")));
      if (!hasPax && !hasTrain) {
        const nodeErr = clean(ci(node, "errorMessage", "error", "message"));
        if (errTxt || nodeErr) lastErr = errTxt || nodeErr;
        continue;
      }
      return { node };
    } catch (e) {
      if (e.name === "AbortError") throw e;
      lastErr = `Request failed: ${e.message}`;
    }
  }
  return { err: lastErr };
}

// ---------- shape the data the way app.js reads it ----------
function parseNode(node) {
  const chartRaw = ci(node, "chartPrepared", "ChartPrepared", "isChartPrepared", "chart_prepared");
  let chart = null;
  if (typeof chartRaw === "boolean") chart = chartRaw;
  else if (chartRaw != null) {
    const s = String(chartRaw).trim().toLowerCase();
    if (["true", "1", "yes", "prepared", "chart prepared"].includes(s)) chart = true;
    else if (["false", "0", "no", "not prepared", "chart not prepared"].includes(s)) chart = false;
  }

  const rawPax = ci(node, "passengerStatus", "PassengerStatus", "passengers");
  const passengers = [];
  const statuses = [];
  (Array.isArray(rawPax) ? rawPax : []).forEach((item, i) => {
    if (!isObj(item)) return;
    const n = Number.parseInt(ci(item, "passengerSerialNumber", "number", "paxNo", "srNo"), 10);
    const bookingRaw = clean(ci(item, "bookingStatus", "BookingStatus", "bookingStatusNew", "booking_status")) || "";
    const currentRaw =
      clean(ci(item, "currentStatus", "CurrentStatus", "currentStatusNew", "status", "current_status")) || bookingRaw;
    const booking = bookingRaw ? normStatus(bookingRaw) : null;
    const current = currentRaw ? normStatus(currentRaw) : null;
    const kind = normKind(currentRaw || bookingRaw);

    let coach = clean(ci(item, "coach", "Coach", "coachId"));
    let berth = clean(ci(item, "berth", "Berth", "berthNo", "seatNo"));
    if (!coach && !berth) {
      const cb = clean(ci(item, "coachBerth", "coachPosition"));
      if (cb) [coach, berth] = splitCoachBerth(cb);
    }
    // ConfirmTKT puts the WL/RAC number in `berth` when not confirmed
    if (kind === "WL") { coach = null; berth = null; }
    else if (kind === "RAC") berth = null;

    if (booking) statuses.push(booking);
    if (current) statuses.push(current);
    passengers.push({
      number: Number.isNaN(n) ? i + 1 : n,
      booking_status: booking,
      current_status: current,
      kind,
      coach,
      berth,
    });
  });

  return {
    train_number: clean(ci(node, "trainNumber", "TrainNo", "trainNo", "train_number")),
    train_name: clean(ci(node, "trainName", "TrainName", "train_name")),
    journey_date: clean(ci(node, "doj", "journeyDate", "JourneyDate", "dateOfJourney", "boardingDate")),
    source_station:
      stationPair(ci(node, "fromStnCode", "SourceDoj", "sourceStationCode", "from"),
                  ci(node, "fromStnName", "sourceStationName", "boardingPoint")) ||
      clean(ci(node, "source_station")),
    destination_station:
      stationPair(ci(node, "toStnCode", "DestinationDoj", "destinationStationCode", "to"),
                  ci(node, "toStnName", "destinationStationName")) ||
      clean(ci(node, "destination_station")),
    travel_class: clean(ci(node, "class", "Class", "travelClass", "journeyClass")),
    quota: clean(ci(node, "quota", "Quota")),
    chart_prepared: chart,
    passengers,
    statuses,
  };
}

// ---------- handler ----------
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
  if (!ALLOWED_ORIGIN) return fail(res, 500, "not_configured", "PNR service is not configured.");

  const pnr = req.query.pnr;
  if (typeof pnr !== "string" || !/^\d{10}$/.test(pnr)) {
    return fail(res, 400, "invalid_pnr", "PNR must be exactly 10 digits.");
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000); // one limit for both attempts
  try {
    const { node, err } = await fetchNode(pnr, ctrl.signal);
    if (!node) {
      return NOT_FOUND_RE.test(err) ? fail(res, 404, "pnr_not_found", err) : fail(res, 502, "provider_error", err);
    }
    const errMsg = clean(ci(node, "errorMessage", "error", "message"));
    if (errMsg && NOT_FOUND_RE.test(errMsg)) return fail(res, 404, "pnr_not_found", errMsg);

    const parsed = parseNode(node);
    if (!parsed.passengers.length && !parsed.train_number && errMsg) {
      return fail(res, 502, "provider_error", errMsg);
    }
    return res.status(200).json({ found: true, pnr, ...parsed });
  } catch (e) {
    if (e.name === "AbortError") return fail(res, 504, "provider_timeout", "ConfirmTKT took too long.");
    return fail(res, 502, "provider_error", "Could not reach ConfirmTKT.");
  } finally {
    clearTimeout(timer);
  }
};
