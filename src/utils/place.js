const MIN_RADIUS_M = 100; // phones are rarely more exact than this
const MAX_RADIUS_M = 2000;

const number = (value) => (value === null || value === '' || typeof value === 'boolean' ? NaN : Number(value));

/** A clean { lat, lon, radius, label, setHere } from a request body, or null when the spot is not a real one. */
function parsePlace(body = {}) {
  const lat = number(body.lat);
  const lon = number(body.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const asked = number(body.radius);
  const radius = Math.min(MAX_RADIUS_M, Math.max(MIN_RADIUS_M, Math.round(Number.isFinite(asked) ? asked : 150)));
  const label = String(body.label || '').trim().slice(0, 60) || null;
  return { lat, lon, radius, label, setHere: body.set_here === true };
}

/** Metres between two spots (haversine). */
function distanceM(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

module.exports = { parsePlace, distanceM, MIN_RADIUS_M, MAX_RADIUS_M };
