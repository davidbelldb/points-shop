import { useEffect, useRef, useState } from 'react';
import { assetUrl } from './scrollAssets.js';

const SCROLL_W = 1360;
const SCROLL_H = 1542;
const PARCHMENT_FALLBACK = 'linear-gradient(155deg, #f3e7c6 0%, #e8d39c 55%, #dcc488 100%)';

// Font sizes are a FRACTION OF THE PARCHMENT'S MEASURED PIXEL WIDTH (see
// useParchmentWidth below), not the viewport and not a CSS feature. That makes
// the scroll render at identical proportions on literally any device — iPhone 15
// Pro, 17 Pro, desktop, anything — because the text always scales with the
// parchment itself. No reliance on container queries or vw.
const R_HEADER = 0.023;
const R_FOOTER = 0.023;
const R_BODY_LONG = 0.033;   // 70+ visible chars
const R_BODY_SHORT = 0.046;  // a short note

// Track the parchment's rendered width in px, updating on load/resize/rotate, so
// font sizes can be derived from it on every device.
function useParchmentWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

// Cap the message at `cap` VISIBLE characters — manual line breaks are kept but
// never counted (mirrors the composer's capMessage), so formatting newlines
// don't eat into the character budget.
function capBody(input, cap) {
  let count = 0; let out = '';
  for (const ch of String(input).replace(/\r\n?/g, '\n')) {
    if (ch === '\n') { out += ch; continue; }
    if (count >= cap) break;
    out += ch; count += 1;
  }
  return out;
}

function formatSent(ts) {
  try {
    return new Date(ts).toLocaleString(undefined, {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
  } catch { return ts; }
}

/* Full-size scroll reader — the opened scroll shown big on the parchment sprite.
   Closed via the stamped wax-seal button at the bottom.

   Editable mode (admin): pass `editable` + a controlled `draft` / `onDraftChange`
   and the body becomes an on-parchment textarea styled identically to the read
   view. The wax seal then acts as SAVE (via `onSave`); only the body changes, the
   "from …" line and "Sent …" stamp are never touched.

   Layout: all overlay text is sized off the parchment's measured width, and
   the message lives in a FIXED box (text-box) that scrolls internally if a letter
   is ever too long — so it can never spill over the pinned footer or the frame,
   and the admin edit view and the recipient's read view are the same render. */
export default function ScrollReader({
  scroll, settings = {}, onClose,
  editable = false, draft = '', onDraftChange, onSave, saving = false, cap = 320, savedMsg,
}) {
  const font = `${settings.scroll_font || 'AnandaNamaste'}, "UnifrakturMaguntia", "Cinzel Decorative", Georgia, serif`;
  const bgUrl = assetUrl(settings.scroll_bg_file);
  const sealStamped = assetUrl(settings.seal_stamped_file);
  const [sealBroken, setSealBroken] = useState(false);
  const [wrapRef, pw] = useParchmentWidth();
  // px helper — before the first measure, fall back to a sane rem so there's never
  // a flash of zero-size text.
  const px = (ratio, fallbackRem) => (pw ? `${Math.round(pw * ratio)}px` : fallbackRem);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!scroll) return null;

  const bodyText = editable ? draft : (scroll.body || '');
  const bodyLen = bodyText.replace(/\n/g, '').length;
  const bodyFontSize = px(bodyLen > 70 ? R_BODY_LONG : R_BODY_SHORT, bodyLen > 70 ? '1.05rem' : '1.5rem');
  const headerFontSize = px(R_HEADER, '0.72rem');
  const footerFontSize = px(R_FOOTER, '0.72rem');

  const destLine = (scroll.dest_label || scroll.distance_km)
    ? `${scroll.dest_label || 'parts unknown'}${scroll.distance_km ? ` · ${Math.round(scroll.distance_km).toLocaleString()} km` : ''}`
    : null;

  const bodyStyle = { fontFamily: font, fontSize: bodyFontSize, lineHeight: 1.5, whiteSpace: 'pre-wrap' };

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-3" onClick={onClose}>
      <div className="relative" onClick={(e) => e.stopPropagation()}>
        {bgUrl ? (
          <img src={bgUrl} alt="" draggable={false} className="block max-h-[94vh] w-auto max-w-[94vw] select-none" />
        ) : (
          <div
            className="rounded-2xl"
            style={{ aspectRatio: `${SCROLL_W} / ${SCROLL_H}`, width: 'min(94vw, 460px)', background: PARCHMENT_FALLBACK }}
          />
        )}

        {/* Overlay container — ref measures the parchment width for px font scaling. */}
        <div ref={wrapRef} className="absolute inset-0">
          {/* Origin + sent date — fixed header, never editable. */}
          <div className="absolute inset-x-0 text-center" style={{ top: '5.5%', fontFamily: font }}>
            {(scroll.from_label || scroll.origin_label) && (
              <p className="italic text-black/60" style={{ fontSize: headerFontSize }}>from {scroll.from_label || scroll.origin_label}</p>
            )}
            <p className="italic text-black/55" style={{ fontSize: headerFontSize }}>Sent {formatSent(scroll.sent_at)}</p>
          </div>

          {/* Message — fixed box between the header and the footer. Scrolls inside
              if a letter runs longer than the frame can show, so it never overlaps
              anything. Top-anchored, like a letter. */}
          <div
            className="absolute inset-x-0 overflow-y-auto"
            style={{ top: '22%', bottom: '28%', paddingLeft: '16.5%', paddingRight: '16.5%' }}
          >
            {editable ? (
              <textarea
                autoFocus
                value={draft}
                onChange={(e) => onDraftChange?.(capBody(e.target.value, cap))}
                placeholder="Pen thy message…"
                className="scroll-gradient-text h-full w-full resize-none bg-transparent text-center focus:outline-none"
                style={bodyStyle}
              />
            ) : (
              <p className="scroll-gradient-text text-center" style={bodyStyle}>{scroll.body}</p>
            )}
          </div>

          {/* Footer PINNED above the seal: char counter (edit) + destination/distance. */}
          <div
            className="absolute inset-x-0 flex flex-col items-center text-center"
            style={{ bottom: '22%', paddingLeft: '12%', paddingRight: '12%', fontFamily: font }}
          >
            {editable && (
              <span style={{ fontSize: footerFontSize, color: bodyLen >= cap ? '#b91c1c' : 'rgba(0,0,0,0.5)' }}>
                {bodyLen}/{cap}{savedMsg ? ` · ${savedMsg}` : ''}
              </span>
            )}
            {destLine && (
              <p className="leading-tight text-black/70" style={{ fontSize: footerFontSize }}>to {destLine}</p>
            )}
          </div>

          {/* Bottom wax seal — CLOSE when reading, SAVE when editing. */}
          <button
            type="button"
            onClick={editable ? onSave : onClose}
            disabled={editable && saving}
            title={editable ? 'Save' : 'Close'}
            className="absolute left-1/2 flex h-[91px] w-[91px] -translate-x-1/2 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-50"
            style={{ bottom: 'calc(8% - 20px)' }}
          >
            {sealStamped && !sealBroken
              ? <img src={sealStamped} alt="" onError={() => setSealBroken(true)} className="h-[91px] w-[91px] object-contain" draggable={false} />
              : <span className="h-[76px] w-[76px] rounded-full shadow-lg" style={{ background: 'radial-gradient(circle at 35% 30%, #b3402f, #7c1d12)' }} />}
            <span
              className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm font-bold tracking-[0.04em]"
              style={{ color: '#ffffff', textShadow: '0 1px 3px rgba(60,15,5,0.7)', fontFamily: font }}
            >
              {editable ? (saving ? '···' : 'Save') : 'Close'}
            </span>
          </button>

          {/* Edit mode: explicit close (seal saves instead). */}
          {editable && (
            <button
              type="button"
              onClick={onClose}
              title="Close"
              className="absolute right-[5%] top-[4%] flex h-8 w-8 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur transition active:scale-95"
            >
              ✕
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
