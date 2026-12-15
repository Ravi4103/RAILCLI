const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { createFareEngine, pyRound, findTrainsBetween } = require("../railtools-web/static-api.js");
const { createAvailabilityClient, shortformStatus, normalizeTrainItem } = require("../railtools-web/availability-api.js");

const root = path.resolve(__dirname, "..");
const readJson = (relativePath) => JSON.parse(fs.readFileSync(path.join(root, relativePath), "utf8"));
const categorized = readJson("data/processed/categorized_trains.json").categories;
const categoryByNumber = new Map(
  Object.entries(categorized).flatMap(([category, numbers]) => numbers.map((number) => [String(number), category]))
);
const trainFiles = ["Express_Mail.json", "Superfast.json"];
const rawTrains = Object.assign(
  {},
  ...trainFiles.map((file) => readJson(path.join("data", "Trains", file)))
);
const config = {
  fareRates: readJson("data/reference/fare_rates.json"),
  surcharges: readJson("data/reference/surcharges.json"),
  tatkalRules: readJson("data/reference/tatkal_rules.json")
};

function getTrain(number) {
  const raw = rawTrains[number];
  if (!raw) return null;
  return {
    train_number: number,
    train_name: raw.train_name,
    category: categoryByNumber.get(number) || "Superfast",
    classes: raw.classes || [],
    route: raw.route || []
  };
}

const engine = createFareEngine({ ...config, getTrain });

test("static fare calculation applies the sleeper minimum distance", async () => {
  const fare = await engine.calculateFare({
    train: "10103",
    from: "CSMT",
    to: "PNVL",
    class: "SL",
    quota: "GN",
    payment_method: "upi",
    pmode: 2,
    adults: 1,
    children: 0
  });

  assert.equal(fare.distance_km, 69);
  assert.equal(fare.chargeable_distance_km, 200);
  assert.equal(
    fare.base_fare + fare.superfast_surcharge + fare.reservation_fee
      + fare.gst_on_fare + fare.rounding_adjustment,
    150
  );
});

test("static Tatkal fare honors minimum chargeable distance", async () => {
  const fare = await engine.calculateFare({
    train: "10103",
    from: "CSMT",
    to: "RN",
    class: "SL",
    quota: "TATKAL",
    payment_method: "upi",
    pmode: 2,
    adults: 1,
    children: 0
  });

  assert.equal(fare.chargeable_distance_km, 500);
  assert.equal(fare.base_fare, 286);
  assert.equal(fare.tatkal_charge, 100);
});

test("static refund calculation handles waitlisted Tatkal tickets", async () => {
  const refund = await engine.calculateRefund({
    train: "12627",
    from: "SBC",
    to: "NDLS",
    class: "3A",
    quota: "TATKAL",
    status: "waiting",
    hours: 12,
    pax: 1,
    payment_method: "upi",
    pmode: 2,
    gateway: "irctc_ipay"
  });

  assert.equal(refund.cancellation_charge_per_pax, 60);
  assert.equal(refund.cancellation_gst_per_pax, 3);
  assert.ok(refund.net_refund_total > 200);
});

test("Python-compatible rounding uses ties-to-even", () => {
  assert.equal(pyRound(2.5), 2);
  assert.equal(pyRound(3.5), 4);
});

const fakeTrains = {
  "99999": {
    train_number: "99999", train_name: "FAKE RAJDHANI", category: "Rajdhani", classes: ["3A"],
    route: [
      { station_code: "MMCT", arrival: "-", departure: "17:00 (Day 1)", distance_km: 0 },
      { station_code: "NDLS", arrival: "08:32 (Day 2)", departure: "-", distance_km: 1384 }
    ]
  },
  "11111": {
    train_number: "11111", train_name: "FAKE EXPRESS", category: "Express/Mail", classes: ["SL"],
    route: [
      { station_code: "MMCT", arrival: "-", departure: "10:00 (Day 1)", distance_km: 0 },
      { station_code: "NDLS", arrival: "12:00 (Day 2)", departure: "-", distance_km: 1384 }
    ]
  },
  "22222": {
    train_number: "22222", train_name: "REVERSE ONLY", category: "Shatabdi", classes: ["CC"],
    route: [
      { station_code: "NDLS", arrival: "-", departure: "06:00 (Day 1)", distance_km: 0 },
      { station_code: "MMCT", arrival: "11:00 (Day 1)", departure: "-", distance_km: 1384 }
    ]
  }
};
const fakeStationTrains = async (code) => {
  const stops = {
    MMCT: [["99999"], ["11111"], ["22222"]],
    NDLS: [["99999"], ["11111"], ["22222"]]
  };
  return stops[String(code).toUpperCase()] || [];
};
const fakeGetTrain = async (number) => fakeTrains[String(number)] || null;

test("findTrainsBetween honors direction, distance, duration and rank sort", async () => {
  const deps = { getTrain: fakeGetTrain, getStationTrains: fakeStationTrains };
  const forward = await findTrainsBetween("MMCT", "NDLS", deps);
  assert.deepEqual(forward.map((t) => t.train_number), ["99999", "11111"]);
  assert.equal(forward[0].distance_km, 1384);
  assert.equal(forward[0].duration, "15h 32m");
  assert.equal(forward[0].from_departure, "17:00 (Day 1)");

  const reverse = await findTrainsBetween("NDLS", "MMCT", deps);
  assert.deepEqual(reverse.map((t) => t.train_number), ["22222"]);

  const filtered = await findTrainsBetween("MMCT", "NDLS", { ...deps, category: "Express/Mail" });
  assert.deepEqual(filtered.map((t) => t.train_number), ["11111"]);

  assert.deepEqual(await findTrainsBetween("NDLS", "NDLS", deps), []);
});

test("shortformStatus matches the Python seat status rules", () => {
  assert.equal(shortformStatus("AVAILABLE-42"), "AVBL 42");
  assert.equal(shortformStatus("GNWL137/WL65"), "WL 65");
  assert.equal(shortformStatus("RLWL 12/RAC 3"), "WL 12");
  assert.equal(shortformStatus("RAC15"), "RAC 15");
  assert.equal(shortformStatus("NOT AVAILABLE"), "REGRET");
  assert.equal(shortformStatus("CURR_AVBL"), "CURR AVBL");
  assert.equal(shortformStatus(""), "—");
});

function fakeConfirmTrain() {
  return {
    trainNumber: "12951",
    trainName: "MUMBAI RAJDHANI",
    avlClasses: ["2A", "3A"],
    allowedQuotas: ["GN", "TQ"],
    runningDays: "1111111",
    fromStnCode: "MMCT",
    toStnCode: "NDLS",
    departureTime: "17:00",
    arrivalTime: "08:32",
    distance: 1384,
    duration: 932,
    availabilityCache: {
      "2A": {
        quota: "GN", availability: "RLWL16/WL11", availabilityDisplayName: "WL 11",
        fare: "3970", predictionPercentage: 29, predictionDisplayName: "Low Chance"
      }
    },
    availabilityCacheTatkal: {},
    availabilityCacheForQuota: {}
  };
}

test("normalizeTrainItem parses GN entries and applies TQ ARP / quota placeholders", () => {
  const today = new Date(2026, 11, 15);
  const tomorrow = new Date(2026, 11, 16);

  const gn = normalizeTrainItem(fakeConfirmTrain(), tomorrow, "GN", today);
  assert.equal(gn.availability["2A"].status, "WL 11");
  assert.equal(gn.availability["2A"].total_fare, 3970);
  assert.equal(gn.availability["2A"].cp_percentage, 29);
  assert.equal(gn.duration, "15h 32m");

  const farTq = normalizeTrainItem(fakeConfirmTrain(), new Date(2026, 11, 20), "TQ", today);
  assert.equal(farTq.availability["2A"].status, "ARP");
  assert.equal(farTq.availability["2A"].raw_status, "OUTSIDE TATKAL ARP");

  const ladies = normalizeTrainItem(fakeConfirmTrain(), tomorrow, "LD", today);
  assert.equal(ladies.availability["2A"].raw_status, "QUOTA NOT OFFERED");
});

const fixedNow = () => new Date(2026, 11, 15, 12, 0, 0);

test("availability client shares one route fetch per date across classes", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { status: 200, json: async () => ({ data: { trainList: [fakeConfirmTrain()] } }) };
  };
  const client = createAvailabilityClient({ fetchImpl, now: fixedNow, retryDelayMs: 0 });

  const all = await client.getAllClasses("12951", "MMCT", "NDLS", "2026-12-16", ["2A", "3A"], "GN");
  assert.equal(calls, 6);
  assert.equal(all["2A"].dates.length, 6);
  assert.equal(all["2A"].dates[0].status, "WL 11");
  assert.equal(all["2A"].dates[0].date_label, "16 Dec");

  await client.getAvailability("12951", "MMCT", "NDLS", "2026-12-16", "2A", "GN");
  assert.equal(calls, 6);
});

test("availability client isolates a failed date and marks absent trains", async () => {
  const fetchImpl = async (url) => {
    const date = new URL(url).searchParams.get("dateOfJourney");
    if (date === "18-12-2026") return { status: 500, json: async () => ({}) };
    return { status: 200, json: async () => ({ data: { trainList: [fakeConfirmTrain()] } }) };
  };
  const client = createAvailabilityClient({ fetchImpl, now: fixedNow, retryDelayMs: 0 });
  const result = await client.getAvailability("12951", "MMCT", "NDLS", "2026-12-16", "2A", "GN");
  assert.equal(result.dates[2].status, "ERR");
  assert.equal(result.dates[0].status, "WL 11");

  const emptyClient = createAvailabilityClient({
    fetchImpl: async () => ({ status: 200, json: async () => ({ data: { trainList: [] } }) }),
    now: fixedNow,
    retryDelayMs: 0
  });
  const absent = await emptyClient.getAvailability("12951", "MMCT", "NDLS", "2026-12-16", "2A", "GN");
  assert.equal(absent.dates[0].status, "—");
  assert.equal(absent.dates[0].raw_status, "TRAIN NOT RUNNING");
});
