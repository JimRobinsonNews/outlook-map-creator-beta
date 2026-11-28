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

Set the OAuth client details before starting the server:

```bash
export METEOMATICS_OAUTH_CLIENT_ID=...
export METEOMATICS_OAUTH_AUTHORIZE_URL=...
export METEOMATICS_OAUTH_TOKEN_URL=...
export METEOMATICS_OAUTH_CLIENT_SECRET=...        # optional for public clients
export METEOMATICS_OAUTH_REDIRECT_URI=http://localhost:8080/auth/callback
node server.js
```

Never commit these values. The browser calls `/api/...`, and the server adds the bearer token and forwards to `api.meteomatics.com`.

## Wiring real seasonal data

`web/outlook.js` → `MM.query` is the one place to set the seasonal product. The renderer expects a grid of
**signed probability in percent** (above normal positive, below normal negative, |value| < 33 = equal chances).
Replace the placeholder query with your plan's seasonal ensemble/probability parameters, or compute the
tercile probabilities from ensemble members there.

## Legacy

`legacy/draw-polygons.html` is the original Leaflet tool for drawing outlook polygons by hand.
