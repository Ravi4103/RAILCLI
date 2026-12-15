# RailTools standalone web page

Five tools: Fare Calculation, Refund Calculation, PNR Status, Station board,
and Trains + Seat Availability.

The GitHub Pages version runs fare, refund, and trains-between-stations
search in the browser using static train and fare data generated at build
time — no Python API needed for those. The remaining tools call their live
sources directly from the browser:

- PNR status — ConfirmTKT (`cttrainsapi.confirmtkt.com`)
- Station live board — RailRadar JSON API (falls back to the static
  scheduled timetable when live data is unavailable)
- Seat availability — ConfirmTKT route search, 6 days per class/quota

Build and preview the same static files used by GitHub Pages:

```powershell
python scripts/build_railtools_pages.py --output-dir .pages-build
python -m http.server 8080 --directory .pages-build
```

Open http://127.0.0.1:8080/. The optional `rail-api-base` /
`rail-live-api` meta tags in `index.html` can point at a separately hosted
`live_server.py` or station proxy when direct browser calls are blocked.
