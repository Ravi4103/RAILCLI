# RailTools standalone web page

The GitHub Pages version runs fare and refund estimates in the browser using
static train and fare data. PNR status remains available when a separate
`live_server.py` API is configured; Pages itself cannot run that Python API.

Build and preview the same static files used by GitHub Pages:

```powershell
python scripts/build_railtools_pages.py --output-dir .pages-build
python -m http.server 8080 --directory .pages-build
```

Open http://127.0.0.1:8080/. To enable PNR lookup, run `live_server.py`
separately and set the `rail-api-base` meta tag in `index.html` to its base URL.
