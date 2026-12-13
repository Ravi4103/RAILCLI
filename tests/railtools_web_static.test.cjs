const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { createFareEngine, pyRound } = require("../railtools-web/static-api.js");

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
