(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.RailToolsLiveTrain = api;
})(typeof globalThis === "undefined" ? this : globalThis, function () {
  "use strict";

  // Live train status from RailRadar's web JSON endpoint (the same backend its
  // own site uses). It reflects the request Origin in
  // access-control-allow-origin, so a plain browser fetch can read it.
  // ?haltsOnly=true keeps the payload to halting stations only, and
  // ?date=YYYY-MM-DD selects the journey start date (omit = current run).
  const LIVE_BASE = "https://railradar.in/app/v1/trains";

  function hhmm(value) {
    const text = String(value || "");
    if (text.includes("T")) return text.split("T")[1].slice(0, 5);
    const match = text.match(/\b(\d{1,2}):(\d{2})\b/);
    return match ? `${match[1].padStart(2, "0")}:${match[2]}` : "";
  }

  // Calendar date in Asia/Kolkata, shifted by offsetDays (0 = today IST).
  function istDateString(offsetDays = 0, now = new Date()) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(now);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const base = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)));
    base.setUTCDate(base.getUTCDate() + Number(offsetDays || 0));
    return base.toISOString().slice(0, 10);
  }

  function shapeStation(stop) {
    const predicted = String(stop.provenance || "") === "predicted";
    const actualArrival = hhmm(stop.actualArrival);
    const actualDeparture = hhmm(stop.actualDeparture);
    return {
      station_code: String(stop.stationCode || "").trim().toUpperCase(),
      station_name: String(stop.stationName || "").trim(),
      day: stop.arrivalDay ?? stop.departureDay ?? "",
      arrival_day: stop.arrivalDay ?? null,
      departure_day: stop.departureDay ?? null,
      distance_km: stop.distance ?? "",
      platform: stop.platform !== undefined && stop.platform !== null && String(stop.platform).trim() !== ""
        ? String(stop.platform).trim()
        : "",
      scheduled_arrival: hhmm(stop.scheduledArrival),
      scheduled_departure: hhmm(stop.scheduledDeparture),
      actual_arrival: predicted ? "" : actualArrival,
      actual_departure: predicted ? "" : actualDeparture,
      expected_arrival: predicted ? actualArrival : "",
      expected_departure: predicted ? actualDeparture : "",
      delay_arrival: stop.delayArrival ?? null,
      delay_departure: stop.delayDeparture ?? null,
      status: String(stop.status || ""),
      is_halt: Boolean(stop.isHalt),
      sequence: stop.sequence ?? null
    };
  }

  function shapeLocation(location) {
    if (!location || typeof location !== "object") return null;
    return {
      station_code: String(location.stationCode || "").trim().toUpperCase(),
      station_name: String(location.stationName || "").trim(),
      sequence: location.sequence ?? null,
      status: String(location.status || ""),
      is_halt: Boolean(location.isHalt),
      distance_from_origin_km: location.distanceFromOriginKm ?? null,
      distance_from_last_station_km: location.distanceFromLastStationKm ?? null,
      segment_progress: location.segmentProgress ?? null,
      speed_kmh: location.speedKmh ?? null,
      delay_minutes: location.delayMinutes ?? null
    };
  }

  function shapeHalt(halt) {
    if (!halt || typeof halt !== "object") return null;
    return {
      station_code: String(halt.stationCode || "").trim().toUpperCase(),
      station_name: String(halt.stationName || "").trim(),
      sequence: halt.sequence ?? null,
      distance_km: halt.distance ?? null
    };
  }

  function codeName(value) {
    if (!value || typeof value !== "object") return { code: "", name: "" };
    return {
      code: String(value.code || "").trim().toUpperCase(),
      name: String(value.name || "").trim()
    };
  }

  function normalizeLivePayload(payload, fallbackNumber = "") {
    // A proxy may already return the normalised shape.
    if (payload && payload.train_status && Array.isArray(payload.stations)) return payload;

    const data = (payload && payload.data && typeof payload.data === "object") ? payload.data : (payload || {});
    const train = data.train || {};
    const source = codeName(train.source || data.source);
    const destination = codeName(train.destination || data.destination);
    const currentLocation = shapeLocation(data.currentLocation);

    return {
      train_number: String(data.trainNumber || train.number || fallbackNumber || ""),
      train_name: String(train.name || data.trainName || ""),
      train_type: String(train.type || ""),
      source_code: source.code,
      source_name: source.name,
      destination_code: destination.code,
      destination_name: destination.name,
      route: source.code && destination.code ? `${source.code} → ${destination.code}` : "",
      date: data.startDate || "",
      train_status: String(data.status || ""),
      is_live: Boolean(data.isLive),
      tracking_mode: String(data.trackingMode || ""),
      delay_minutes: data.delayMinutes ?? null,
      last_updated_at: data.lastUpdatedAt || "",
      current_station_code: currentLocation?.station_code || "",
      current_location: currentLocation,
      previous_halt: shapeHalt(data.previousHalt),
      next_halt: shapeHalt(data.nextHalt),
      exceptions: Array.isArray(data.exceptions) ? data.exceptions : [],
      stations: (Array.isArray(data.route) ? data.route : []).map(shapeStation),
      // Train-level stats (RailRadar stats strip); null when the payload omits them.
      run_days: Array.isArray(train.runDays) ? train.runDays.map((day) => String(day)) : [],
      total_distance_km: train.distance ?? null,
      duration_minutes: train.duration ?? null,
      avg_speed_kmh: train.avgSpeed ?? null,
      max_speed_kmh: train.maxSpeed ?? null,
      total_halts: train.totalHalts ?? null
    };
  }

  // Fraction (0..1) of the route covered at currentKm, clamped. Null if unknown.
  function distanceFraction(stations, currentKm) {
    if (currentKm === null || currentKm === undefined || currentKm === "") return null;
    const total = Number((stations || []).length ? stations[stations.length - 1].distance_km : NaN);
    const current = Number(currentKm);
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(current)) return null;
    return Math.max(0, Math.min(1, current / total));
  }

  function liveError(message, code) {
    const error = new Error(message);
    error.code = code || "";
    return error;
  }

  function createLiveTrainClient({
    fetchImpl = globalThis.fetch,
    proxyBase = "",
    now = () => new Date()
  } = {}) {
    const proxy = String(proxyBase || "").trim().replace(/\/+$/, "");

    function buildDirectUrl(trainNumber, date, haltsOnly) {
      const params = new URLSearchParams({ haltsOnly: haltsOnly ? "true" : "false" });
      if (date) params.set("date", date);
      return `${LIVE_BASE}/${encodeURIComponent(trainNumber)}/live?${params}`;
    }

    async function fetchPayload(url) {
      let response;
      try {
        response = await fetchImpl(url, { headers: { Accept: "application/json" } });
      } catch {
        throw liveError("Could not reach the live train service. Check your internet and try again.", "network");
      }
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (response.status === 404) {
        throw liveError("Train not found, or no live run available for it.", "TRAIN_NOT_FOUND");
      }
      if (!response.ok) {
        throw liveError(`Live train service returned HTTP ${response.status}.`, "source_error");
      }
      if (!payload) {
        throw liveError("Live train service returned an unreadable reply.", "source_error");
      }
      if (payload.success === false || payload.error) {
        const err = payload.error || {};
        const code = String(err.code || payload.code || "");
        const message = String(err.message || payload.message || "Live status unavailable.");
        if (code === "TRAIN_NOT_RUNNING") {
          throw liveError(message, code);
        }
        throw liveError(message, code || "source_error");
      }
      return payload;
    }

    async function getLiveStatus(trainNumber, { date = null, startDay = null, haltsOnly = true } = {}) {
      const number = String(trainNumber || "").trim();
      if (!/^[0-9A-Za-z\s_/-]{1,20}$/.test(number)) {
        throw liveError("Enter a valid train number.", "invalid_train");
      }
      let useDate = date;
      if (!useDate && startDay !== null && startDay !== undefined && Number(startDay) > 0) {
        useDate = istDateString(-Number(startDay), now());
      }

      try {
        const payload = await fetchPayload(buildDirectUrl(number, useDate, haltsOnly));
        return normalizeLivePayload(payload, number);
      } catch (error) {
        if (!proxy) throw error;
        const params = new URLSearchParams({ number, haltsOnly: haltsOnly ? "true" : "false" });
        if (useDate) params.set("date", useDate);
        const payload = await fetchPayload(`${proxy}/api/train-live?${params}`);
        return normalizeLivePayload(payload, number);
      }
    }

    return { getLiveStatus };
  }

  return { createLiveTrainClient, normalizeLivePayload, istDateString, distanceFraction, LIVE_BASE };
});
