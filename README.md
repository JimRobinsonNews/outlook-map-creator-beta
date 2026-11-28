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

## Wiring real seasonal data

`web/outlook.js` → `MM.query` is the one place to set the seasonal product. The renderer expects a grid of
**signed probability in percent** (above normal positive, below normal negative, |value| < 33 = equal chances).
Replace the placeholder query with your plan's seasonal ensemble/probability parameters, or compute the
tercile probabilities from ensemble members there.

## Legacy

`legacy/draw-polygons.html` is the original Leaflet tool for drawing outlook polygons by hand.
