# Product website

Serve the site locally from the repository root with `python3 -m http.server 8000 --bind 127.0.0.1 --directory promoweb/public` and open `http://127.0.0.1:8000`.

| Directory | Contents |
| --- | --- |
| `public/` | Site pages, assets, desktop downloads and signed update feeds |
| `download-counter/` | Firebase Functions for the download links |
| `tests/` | Browser checks for analytics and consent |
| `brand/`, `artwork/`, `promo/` | Brand guide, artwork sources and marketing materials |

The public site and download counter use [firebase.web.json](../firebase.web.json). The [release guide](../release/UPDATES.md) describes how to prepare desktop update feeds.
