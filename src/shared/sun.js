// A compact solar position for Shanghai. Hour is local civil time (UTC+8),
// dayOfYear is 1..365. Good enough to drive a day/night slider, not a nautical almanac.

const DEG = Math.PI / 180;

export function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v));
}

export function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Minutes by which the sundial runs ahead of mean solar time.
export function equationOfTime(dayOfYear) {
  const b = (2 * Math.PI / 364) * (dayOfYear - 81);
  return 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);
}

// Clock time is for the 120°E meridian; Shanghai lies 1.5° east of it, so its
// sun runs about six minutes ahead, plus or minus a quarter of an hour over
// the year from the equation of time.
export function sunVector(hour, dayOfYear = 172, latDeg = 31.23, lonDeg = 121.47) {
  const lat = latDeg * DEG;
  const decl = 23.44 * DEG * Math.sin((2 * Math.PI / 365) * (dayOfYear - 81));
  const solar = hour + (lonDeg - 120) / 15 + equationOfTime(dayOfYear) / 60;
  const ha = (solar - 12) * 15 * DEG;
  const sinAlt = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha);
  const altitude = Math.asin(clamp(sinAlt, -1, 1));
  const cosAlt = Math.cos(altitude);
  let cosAz = 0;
  if (cosAlt > 1e-4) {
    cosAz = (Math.sin(decl) - Math.sin(altitude) * Math.sin(lat)) / (cosAlt * Math.cos(lat));
  }
  cosAz = clamp(cosAz, -1, 1);
  let az = Math.acos(cosAz);
  if (ha > 0) az = Math.PI * 2 - az;
  const east = Math.sin(az) * cosAlt;
  const north = Math.cos(az) * cosAlt;
  const up = Math.sin(altitude);
  const len = Math.hypot(east, up, north) || 1;
  return { x: east / len, y: up / len, z: -north / len, altitude };
}

// Lights fade in while the sun is still a few degrees up, then the sky follows.
export function nightFactor(altitude) {
  return 1 - smoothstep(-6, 12, altitude * 180 / Math.PI);
}

export function daylight(altitude) {
  return smoothstep(-3, 14, altitude * 180 / Math.PI);
}

// Pale warm haze of the reference dusk. `dusk` forces it, `clear` keeps the
// analytic sky, and with no preset it follows the sun down through late afternoon.
export function duskHaze(altitudeDeg, preset) {
  if (preset === 'dusk') return 1;
  if (preset === 'clear') return 0;
  // Warm haze around sunset only; after the sun is down the sky turns to the
  // clear blue hour that photographs and films are shot in.
  return 0.75 * smoothstep(12, 3, altitudeDeg) * (1 - smoothstep(0.5, -4, altitudeDeg));
}

// Weight of the blue hour: the sun 3 to 8 degrees down, the window promo films
// are shot in. Zero by day and once the sky has gone fully dark at -13.
// How far the riverfront towers have joined the Pearl's light show. On
// show evenings the Lujiazui frontage runs a coordinated programme; here it
// runs from 20:00 to 21:30 scene time, fading in and out over ten minutes.
// pin: 'on' or 'off' from the address bar overrides the clock.
export function lightShow(hour, pin) {
  if (pin === 'on') return 1;
  if (pin === 'off') return 0;
  const h = ((Number(hour) % 24) + 24) % 24;
  return smoothstep(19.95, 20.12, h) * (1 - smoothstep(21.35, 21.52, h));
}

export function blueHour(altitudeDeg) {
  return smoothstep(1, -3, altitudeDeg) * (1 - smoothstep(-8, -13, altitudeDeg));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function hexToRgb(hex) {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

function mixRgb(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export function skyColors(altitude) {
  const day = daylight(altitude);
  const deg = altitude * 180 / Math.PI;
  const sunset = Math.exp(-(deg * deg) / 26);
  const dayZenith = hexToRgb(0x8ec6ee);
  const dayHorizon = hexToRgb(0xd7e8f4);
  const setZenith = hexToRgb(0x243056);
  const setHorizon = hexToRgb(0xee8648);
  const nightZenith = hexToRgb(0x070b16);
  const nightHorizon = hexToRgb(0x1c2a48);
  const zenith = mixRgb(mixRgb(nightZenith, setZenith, sunset * (1 - day)), dayZenith, day);
  const horizon = mixRgb(mixRgb(nightHorizon, setHorizon, Math.min(1, sunset * 1.15)), dayHorizon, day);
  const sun = mixRgb(hexToRgb(0xffb15a), hexToRgb(0xfff4dd), day);
  return { zenith, horizon, sun, day, night: nightFactor(altitude), sunset };
}

// Truncate once, in minutes. A whole minute represented in fractional
// hours can land just below its integer boundary (e.g. 01:01).
export function formatHour(hour) {
  const minutes = Math.floor(hour * 60 + 1e-9) % 1440;
  const h = Math.floor(minutes / 60);
  return `${String(h).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

// The time and date in Shanghai, whatever the visitor's own time zone.
export function shanghaiClock(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const dayOfYear = Math.round((Date.UTC(year, month - 1, day) - Date.UTC(year, 0, 0)) / 86400000);
  return { hour: get('hour') + get('minute') / 60, dayOfYear, month, day };
}
