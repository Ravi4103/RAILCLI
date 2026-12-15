#!/usr/bin/env python3
"""Assemble the static data files needed by the RailTools GitHub Pages app."""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TRAIN_DATA = ROOT / "data" / "Trains"
REFERENCE_DATA = ROOT / "data" / "reference"
PROCESSED_DATA = ROOT / "data" / "processed"
STATION_DATA = PROCESSED_DATA / "stations_letter-wise_data"

FILE_CATEGORIES = {
    "Amrit_Bharat.json": "Amrit Bharat",
    "Duronto.json": "Duronto",
    "Express_Mail.json": "Express/Mail",
    "Garib_Rath.json": "Garib Rath",
    "Humsafar.json": "Humsafar",
    "Jan_Shatabdi.json": "Jan Shatabdi",
    "Namo_Bharat.json": "Namo Bharat RRTS",
    "Passenger_Local.json": "Passenger/Local",
    "Rajdhani.json": "Rajdhani",
    "Shatabdi.json": "Shatabdi",
    "Superfast.json": "Superfast",
    "Suvidha.json": "Suvidha",
    "Vande_Bharat.json": "Vande Bharat",
}


def read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )


def build_stations(
    output_dir: Path,
    stops: dict[str, dict[str, list]],
    route_names: dict[str, str],
) -> None:
    """Write data/station-index.json and data/stations/<first 2 letters>.json."""
    meta: dict[str, dict] = {}
    for path in sorted(STATION_DATA.glob("stations_*.json")):
        for row in read_json(path):
            meta[str(row.get("code", "")).strip().upper()] = row

    index: list[list] = []
    shards: dict[str, dict[str, list]] = {}
    for code in sorted(stops):
        info = meta.get(code, {})
        index.append([
            code,
            info.get("name") or route_names.get(code, code),
            info.get("district", ""),
            info.get("state", ""),
            len(stops[code]),
        ])
        shards.setdefault(code[:2], {})[code] = list(stops[code].values())

    write_json(output_dir / "data" / "station-index.json", {"stations": index})
    for shard, stations in shards.items():
        write_json(output_dir / "data" / "stations" / f"{shard}.json", stations)


def build(output_dir: Path) -> None:
    shutil.copytree(ROOT / "railtools-web", output_dir, dirs_exist_ok=True)

    categorized = read_json(PROCESSED_DATA / "categorized_trains.json")
    category_by_number = {
        str(number): category
        for category, numbers in categorized.get("categories", {}).items()
        for number in numbers
    }

    index: list[dict] = []
    train_shards: dict[str, dict[str, dict]] = {}
    stops: dict[str, dict[str, list]] = {}
    route_names: dict[str, str] = {}
    for path in sorted(TRAIN_DATA.glob("*.json")):
        file_category = FILE_CATEGORIES.get(path.name)
        if not file_category:
            continue
        for raw_number, record in read_json(path).items():
            number = str(raw_number).strip()
            category = category_by_number.get(number, file_category)
            route = [
                {
                    "station_code": stop.get("station_code", ""),
                    "station_name": stop.get("station_name", ""),
                    "arrival": stop.get("arrival", ""),
                    "departure": stop.get("departure", ""),
                    "distance_km": stop.get("distance_km", 0),
                }
                for stop in record.get("route", [])
            ]
            train = {
                "train_number": number,
                "train_name": record.get("train_name", ""),
                "category": category,
                "classes": record.get("classes") or [],
                "route": route,
            }
            index.append({
                "n": number,
                "name": train["train_name"],
                "cat": category,
                "classes": train["classes"],
            })
            shard = number[:2] if len(number) >= 2 else number
            train_shards.setdefault(shard, {})[number] = train

            if route:
                first_code = str(route[0]["station_code"]).strip().upper()
                last_code = str(route[-1]["station_code"]).strip().upper()
                for stop in route:
                    code = str(stop["station_code"]).strip().upper()
                    if not code or code == "-":
                        continue
                    route_names.setdefault(code, stop["station_name"])
                    stops.setdefault(code, {})[number] = [
                        number, stop["arrival"], stop["departure"], first_code, last_code,
                    ]

    index.sort(key=lambda train: train["n"])
    write_json(output_dir / "data" / "train-index.json", {"trains": index})
    for shard, trains in train_shards.items():
        write_json(output_dir / "data" / "trains" / f"{shard}.json", trains)

    config = {
        "fare_rates": read_json(REFERENCE_DATA / "fare_rates.json"),
        "surcharges": read_json(REFERENCE_DATA / "surcharges.json"),
        "tatkal_rules": read_json(REFERENCE_DATA / "tatkal_rules.json"),
    }
    write_json(output_dir / "data" / "config.json", config)
    build_stations(output_dir, stops, route_names)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    build(args.output_dir.resolve())


if __name__ == "__main__":
    main()
