import { useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';
import { assetUrl, haversineKm, flightSeconds, humanizeSeconds } from './scrollAssets.js';

// scroll_blank.png is 1360 x 1542.
const SCROLL_W = 1360;
const SCROLL_H = 1542;
const PARCHMENT_FALLBACK = 'linear-gradient(155deg, #f3e7c6 0%, #e8d39c 55%, #dcc488 100%)';
const DROPDOWN_BG = '#d2a469';

// Cambridge, UK bounding box for the destination lookup.
const CAMBRIDGE_VIEWBOX = '0.02,52.27,0.25,52.12';
// Ellesmere Port area (Cheshire) — searched instead of Cambridge when the query is a
// CH65 or CH66 postcode, so scrolls can be sent there too. Format: lonW,latN,lonE,latS.
const ELLESMERE_VIEWBOX = '-3.06,53.34,-2.82,53.22';
const isEllesmereQuery = (q) => /^\s*ch\s?6[56]/i.test(q);

// Chennai → Pondicherry corridor (Tamil Nadu / Puducherry, India) — searched when
// the query is an Indian PIN code in the 600xxx–605xxx range (Chennai down the ECR
// through Mahabalipuram to Puducherry) or names a place along it. Lets scrolls be
// sent anywhere in that area while Squishy's out there. Format: lonW,latN,lonE,latS.
const CHENNAI_PONDI_VIEWBOX = '79.60,13.35,80.45,11.80';
const INDIA_PLACES_RE = /\b(chennai|madras|pondicherry|puducherry|pondy|mahabalipuram|mamallapuram|ecr|east coast road|kanchipuram|chengalpattu|tindivanam|villupuram|auroville|marakkanam|cuddalore)\b/i;
// India if the query names a corridor place, OR holds a 6-digit PIN in
// 600000–605999 (spaces anywhere ignored, so "605 004" still matches).
const isIndiaQuery = (q) => INDIA_PLACES_RE.test(q) || /\b60[0-5]\d{3}\b/.test(q.replace(/\s/g, ''));

// Resolve which region a destination query belongs to: its country filter, OSM
// bounding box, and whether to accept postcode/place results (no street road).
function resolveRegion(query) {
  if (isIndiaQuery(query)) return { cc: 'in', viewbox: CHENNAI_PONDI_VIEWBOX, loose: true };
  if (isEllesmereQuery(query)) return { cc: 'gb', viewbox: ELLESMERE_VIEWBOX, loose: true };
  return { cc: 'gb', viewbox: CAMBRIDGE_VIEWBOX, loose: false };
}

// Message constraints. Up to SHRINK_AT characters render at full size; beyond
// that the text steps down to a medium size so up to MAX_TOTAL chars still fit
// the parchment. The text wraps NATURALLY (CSS) and lives in a fixed, internally
// scrolling box, so it always fits the frame on any screen.
const MAX_TOTAL = 320;
const SHRINK_AT = 70;

// Cap the message at MAX_TOTAL characters (manual newlines allowed, not counted).
function capMessage(input) {
  let count = 0; let out = '';
  for (const ch of String(input).replace(/\r\n?/g, '\n')) {
    if (ch === '\n') { out += ch; continue; }
    if (count >= MAX_TOTAL) break;
    out += ch; count += 1;
  }
  return out;
}

/* Destination picker — Nominatim lookup limited to Cambridge, UK. Styled to sit
   on the parchment: ImperialBlack font, single centred field, dropdown in black
   on #d2a469. */
// Curated destinations that OSM's bounded street search doesn't surface. They
// appear in the dropdown when the query matches; precise coords are resolved in
// the browser on selection (full-address lookup), with a fallback if that fails.
const CUSTOM_PLACES = [
  {
    road: 'Bishops Court',
    query: '49-54 Bishops Court, Cambridge, UK',
    lat: 52.2053, lng: 0.1192, // Cambridge fallback; refined on select
    aliases: ['bishop', 'bishops', "bishop's", 'bishops court', "bishop's court"],
  },
  {
    // Katie's house (Blinco Grove). Pinned to exact coords (52°11'09.0"N
    // 0°08'31.0"E) — `fixed` skips the on-select Nominatim refine so it always
    // lands on this precise spot.
    road: "Katie's House",
    query: 'Blinco Grove, Cambridge, UK',
    lat: 52.185833, lng: 0.141944,
    aliases: ['katie', 'katies', "katie's", 'katies house', "katie's house", 'blinco', 'blinco grove'],
    fixed: true,
  },
];

function customMatches(query) {
  const ql = query.trim().toLowerCase();
  if (!ql) return [];
  return CUSTOM_PLACES
    .filter((p) => p.road.toLowerCase().includes(ql) || p.aliases.some((a) => a.startsWith(ql)))
    .map((p) => ({ custom: true, fixed: p.fixed, road: p.road, query: p.query, lat: p.lat, lng: p.lng, place_id: `custom-${p.road}` }));
}

function DestinationPicker({ value, onPick, font }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const debounceRef = useRef(null);

  async function search(query) {
    if (!query.trim()) { setResults([]); setOpen(false); return; }
    const customs = customMatches(query);
    // The query picks its region: an Indian PIN (600xxx–605xxx) or corridor place
    // searches the Chennai→Pondicherry box; CH65 / CH66 the Cheshire box; everything
    // else stays bounded to Cambridge. In the "loose" regions we also accept
    // postcode/place results (no street road), so a full PIN like "605004" or a
    // postcode like "CH66 3AB" is selectable.
    const region = resolveRegion(query);
    setBusy(true);
    let streets = [];
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}`
        + `&limit=6&addressdetails=1&countrycodes=${region.cc}&viewbox=${region.viewbox}&bounded=1`,
        { headers: { 'Accept-Language': 'en' } },
      );
      const data = await res.json();
      // Street names, de-duplicated. In the loose regions, fall back to the postcode/PIN
      // (or the first part of the address) when there's no road, so postcodes still appear.
      const seen = new Set();
      for (const r of (Array.isArray(data) ? data : [])) {
        const label = r.address?.road
          || (region.loose ? (r.address?.postcode || r.display_name?.split(',')[0].trim()) : null);
        if (!label || seen.has(label)) continue;
        seen.add(label);
        streets.push({ ...r, road: label });
      }
    } catch { /* fall back to customs only */ }
    // Curated matches first (e.g. Bishop's Court), then OSM streets.
    const existing = new Set(streets.map((s) => s.road));
    setResults([...customs.filter((c) => !existing.has(c.road)), ...streets]);
    setOpen(true);
    setBusy(false);
  }

  function onInput(e) {
    const v = e.target.value;
    setQ(v);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => search(v), 400);
  }

  async function choose(r) {
    const lbl = r.road || r.display_name?.split(',')[0].trim() || r.display_name;
    let lat = Number(r.lat);
    let lng = Number(r.lon ?? r.lng);
    if (r.custom && !r.fixed) {
      // Resolve precise coords for the curated address in the browser.
      try {
        const res = await fetch(
          `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(r.query)}&limit=1`,
          { headers: { 'Accept-Language': 'en' } },
        );
        const d = await res.json();
        if (Array.isArray(d) && d[0]) { lat = Number(d[0].lat); lng = Number(d[0].lon); }
      } catch { /* keep fallback coords */ }
    }
    onPick({ label: lbl, lat, lng });
    setQ(lbl);
    setResults([]);
    setOpen(false);
  }

  return (
    <div className="relative mx-auto w-[78%]">
      <input
        value={q}
        onChange={onInput}
        onFocus={() => results.length && setOpen(true)}
        placeholder="Destination"
        style={{ background: 'transparent', border: 'none', fontFamily: font }}
        className="w-full px-3 py-1.5 text-center text-base text-black placeholder-black/50 focus:outline-none"
      />
      {busy && <span className="absolute right-2 top-2 text-[10px] text-black/40">…</span>}
      {open && results.length > 0 && (
        <ul
          className="absolute left-0 z-10 mt-1 max-h-44 w-full overflow-auto rounded-lg shadow-lg"
          style={{ background: DROPDOWN_BG, border: '1px solid rgba(90,60,20,0.45)' }}
        >
          {results.map((r) => (
            <li key={r.place_id}>
              <button
                type="button"
                onClick={() => choose(r)}
                className="block w-full px-3 py-1.5 text-left text-sm text-black hover:bg-black/10"
                style={{ fontFamily: font }}
              >
                {r.road || r.display_name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* Compose modal — the scroll_blank parchment is shown in full (no cropping) with
   content overlaid. Sender location is requested automatically; only the
   destination is chosen, centred. */
export default function ScrollComposeModal({ settings = {}, testMode = false, onSend, onSent, onClose }) {
  const [body, setBody] = useState('');
  const [origin, setOrigin] = useState(null); // auto from geolocation
  const [dest, setDest] = useState(null);
  const [stamping, setStamping] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [sealBroken, setSealBroken] = useState(false);
  const [kbHeight, setKbHeight] = useState(0);

  const font = `${settings.scroll_font || 'AnandaNamaste'}, "UnifrakturMaguntia", "Cinzel Decorative", Georgia, serif`;
  const bgUrl = assetUrl(settings.scroll_bg_file);
  const sealOpen = assetUrl(settings.seal_open_file);
  const sealStamped = assetUrl(settings.seal_stamped_file);

  const flight = useMemo(() => {
    const km = haversineKm(origin?.lat, origin?.lng, dest?.lat, dest?.lng);
    return { km, secs: flightSeconds(km, settings) };
  }, [origin, dest, settings]);

  // Request the sender's location automatically (no field shown).
  useEffect(() => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(async (pos) => {
      try {
        const { latitude, longitude } = pos.coords;
        const res = await fetch(
          `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&addressdetails=1`,
          { headers: { 'Accept-Language': 'en' } },
        );
        const data = await res.json();
        const lbl = data.address?.road || data.display_name?.split(',')[0].trim() || 'your location';
        setOrigin({ label: lbl, lat: latitude, lng: longitude });
      } catch { setOrigin({ label: 'your location', lat: pos.coords.latitude, lng: pos.coords.longitude }); }
    }, () => { /* denied — origin stays unknown */ }, { timeout: 10000 });
  }, []);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !sending) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, sending]);

  // Native: the scroll is vertically centred, so the keyboard would cover its
  // writable half. Lift it into the centre of the space ABOVE the keyboard
  // (translate up by half the keyboard height) so the message area + destination
  // stay visible while typing.
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return undefined;
    let showSub, hideSub;
    Keyboard.addListener('keyboardWillShow', (info) => setKbHeight(info?.keyboardHeight || 0))
      .then((h) => { showSub = h; }).catch(() => {});
    Keyboard.addListener('keyboardWillHide', () => setKbHeight(0))
      .then((h) => { hideSub = h; }).catch(() => {});
    return () => { showSub?.remove?.(); hideSub?.remove?.(); };
  }, []);

  async function fireSend() {
    if (!body.trim() || sending) return;
    setError(null);
    setStamping(true);
    await new Promise((r) => setTimeout(r, 650));
    setSending(true);
    try {
      const scroll = await onSend({
        body: body.trim(),
        origin: origin ? { label: origin.label, lat: origin.lat, lng: origin.lng } : {},
        dest: dest ? { label: dest.label, lat: dest.lat, lng: dest.lng } : {},
      });
      onSent?.(scroll);
    } catch (err) {
      setError(err.message || 'The raven refused to fly. Try again.');
      setStamping(false);
      setSending(false);
    }
  }

  // Scale every text size off the parchment's MEASURED pixel width (not the
  // viewport, not a CSS feature), so the composer renders at identical proportions
  // on any device and matches what the recipient sees. Line breaks don't count
  // toward the cap (capMessage), so the counter is visible-chars only.
  const parchRef = useRef(null);
  const [pw, setPw] = useState(0);
  useEffect(() => {
    const el = parchRef.current;
    if (!el) return undefined;
    const measure = () => setPw(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const px = (ratio, fb) => (pw ? `${Math.round(pw * ratio)}px` : fb);

  // The composer has less vertical room than the reader (it also holds the
  // destination picker + send seal), so the font auto-fits by length to keep the
  // WHOLE message visible while composing — no scrolling, nothing hidden. The
  // recipient's reader (and the admin "as she'll see it") render at full size.
  const bodyLenNoNl = body.replace(/\n/g, '').length;
  const composeRatio = bodyLenNoNl <= 70 ? 0.050
    : bodyLenNoNl <= 160 ? 0.0363
      : bodyLenNoNl <= 240 ? 0.031
        : 0.027;
  const composeFontSize = px(composeRatio, '1.1rem');

  const previewText = origin && dest
    ? `≈ ${Math.round(flight.km).toLocaleString()} km · arrives in ${humanizeSeconds(flight.secs)}`
    : dest
      ? 'Allow location to time the crow’s journey.'
      : 'Choose a destination.';

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-3"
      onClick={() => !sending && onClose()}
    >
      <div
        className="relative"
        onClick={(e) => e.stopPropagation()}
        style={{
          transform: kbHeight ? `translateY(-${Math.round(kbHeight / 2)}px)` : undefined,
          transition: 'transform 0.25s ease-out',
        }}
      >
        {/* Full scroll image (no crop). Fallback box if not yet supplied. */}
        {bgUrl ? (
          <img src={bgUrl} alt="" draggable={false} className="block max-h-[94vh] w-auto max-w-[94vw] select-none" />
        ) : (
          <div
            className="max-h-[94vh] max-w-[94vw] rounded-2xl"
            style={{ aspectRatio: `${SCROLL_W} / ${SCROLL_H}`, width: 420, background: PARCHMENT_FALLBACK }}
          />
        )}

        {/* Overlay container — ref measures the parchment width for px font scaling,
            giving identical proportions on any device. */}
        <div ref={parchRef} className="absolute inset-0" style={{ fontFamily: font }}>
          <h2 className="absolute inset-x-0 text-center text-black" style={{ top: '6.5%', fontSize: px(0.036, '1.3rem'), letterSpacing: '0.5px' }}>
            New Sneaky Scroll
          </h2>

          {/* Message box — fixed region between title and footer; scrolls internally
              if a letter runs long, so it can never overflow the frame. */}
          <div className="absolute inset-x-0 overflow-y-auto" style={{ top: '22%', bottom: '36%', paddingLeft: '13%', paddingRight: '13%' }}>
            <textarea
              autoFocus
              value={body}
              onChange={(e) => setBody(capMessage(e.target.value))}
              placeholder="Pen thy message…"
              className="scroll-gradient-text h-full w-full resize-none bg-transparent text-center focus:outline-none"
              style={{ fontFamily: font, fontSize: composeFontSize, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}
            />
          </div>

          {/* Footer — counter + destination + flight preview + seal, pinned near the
              bottom so the growing message can never shove them off the parchment. */}
          <div className="absolute inset-x-0 flex flex-col items-center text-center" style={{ bottom: '5%', paddingLeft: '12%', paddingRight: '12%' }}>
            <div className="text-black/50" style={{ fontSize: px(0.023, '0.72rem') }}>{bodyLenNoNl}/{MAX_TOTAL}</div>
            <DestinationPicker value={dest} onPick={setDest} font={font} />
            <div className="mt-1 text-black/70" style={{ fontSize: px(0.023, '0.72rem') }}>{previewText}</div>
            {error && <p className="mt-1 text-red-700" style={{ fontSize: px(0.023, '0.72rem') }}>{error}</p>}

            {/* Wax seal = send button */}
            <button
              type="button"
              onClick={fireSend}
              disabled={!body.trim() || sending}
              title="Seal & send"
              className="relative mt-2 flex h-20 w-20 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-40"
            >
              <span
                className="relative flex h-20 w-20 items-center justify-center"
                style={{ animation: stamping ? 'scroll-seal-stamp 0.55s cubic-bezier(0.3,1.5,0.5,1) both' : undefined }}
              >
                {(() => {
                  const url = stamping ? (sealStamped || sealOpen) : sealOpen;
                  return url && !sealBroken
                    ? <img src={url} alt="wax seal" onError={() => setSealBroken(true)} className="h-20 w-20 object-contain" draggable={false} />
                    : <span className="h-16 w-16 rounded-full shadow-lg" style={{ background: 'radial-gradient(circle at 35% 30%, #b3402f, #7c1d12)' }} />;
                })()}
                <span
                  className="pointer-events-none absolute inset-0 flex items-center justify-center text-base font-bold tracking-[0.06em]"
                  style={{ color: '#ffffff', textShadow: '0 1px 3px rgba(60,15,5,0.7)', fontFamily: font }}
                >
                  {sending ? '···' : 'Seal'}
                </span>
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
