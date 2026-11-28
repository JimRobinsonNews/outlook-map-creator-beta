# Outlook Map Creator

Interactive, NOAA-style **seasonal outlook maps** (temperature and precipitation) driven by Meteomatics data.

- Smooth, contour-style bands. The probability field is sampled per pixel and upsampled, so there are no hard polygons.
- Light and dark map themes.
- **Export PNG** snapshot (2000×1546, title, legend and logo included).
- **Connect to Meteomatics** button (OAuth 2.0 authorization code + PKCE; the token stays on the server).
- Alaska and Hawaii insets (Albers USA projection).

Without a connection the page shows clearly labelled **synthetic demo data**.

## Run

```bash
node server.js          # http://localhost:8080  (Node 18+, no npm install needed)
```

## Connect to Meteomatics

No setup needed. The button signs in through the Meteomatics MCP server's OAuth
(`mcp.meteomatics.com`: dynamic client registration, authorization code + PKCE, scope `weather:read`).
Users log in with their Meteomatics MCP credentials; the token stays on the server and the browser calls
`POST /mcp`, which the server forwards (JSON-RPC `tools/call`) with the bearer token.
Optional: `PORT`, `METEOMATICS_OAUTH_REDIRECT_URI`, `METEOMATICS_MCP_BASE`.

## How the live outlook is built (experimental)

The account exposes no seasonal ensemble through the MCP server (only `mix`), so the map is a **trend + mix outlook**:

1. ~230 land points on a 2° × 2.5° grid. `mix` `t_2m` / `precip_24h` is sampled over the season, **skipping the first 3 weeks** (that part is real weather, not seasonal signal).
2. The same dates for 18 past seasons (1991–2025) give a 1991–2020 mean and standard deviation per point (the normal range) and a linear trend. Cached in the browser after the first run (a few minutes).
3. Expected value = trend prediction for the target year, moved halfway (`mixWeight`) toward what `mix` shows. Converted to above/below-normal probabilities with a normal assumption, a damped shift (`skill`) and a capped z-score.
4. Probabilities are interpolated with a Gaussian kernel (400 km) into a smooth field and drawn as bands.

It is **not** a probabilistic seasonal forecast like NOAA's, and the map footer says so. Two header sliders tune it live: **Skip** (weeks skipped at the start; new values refetch history once) and **Mix weight** (0 = trend only, 1 = `mix` only; instant). Other tunables are in `MM` in `web/outlook.js`.
If a seasonal ensemble model becomes available, replace `loadMeteomaticsField` and keep the rest.

## Legacy

`legacy/draw-polygons.html` is the original Leaflet tool for drawing outlook polygons by hand.
