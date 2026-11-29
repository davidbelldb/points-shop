import { useEffect, useState } from 'react';
import { assetUrl } from './scrollAssets.js';

const SCROLL_W = 1360;
const SCROLL_H = 1542;
const PARCHMENT_FALLBACK = 'linear-gradient(155deg, #f3e7c6 0%, #e8d39c 55%, #dcc488 100%)';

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

/* Full-size scroll reader — the opened scroll shown big on the parchment sprite
   (rendered as a real <img> so the whole scroll shows). Closed via the stamped
   wax-seal CLOSE button at the bottom.

   Editable mode (admin): pass `editable` + a controlled `draft` / `onDraftChange`
   and the body becomes an on-parchment textarea styled identically to the read
   view — same font, gradient, position and auto-sizing — exactly like composing
   a scroll in /chat. The wax seal then acts as SAVE (via `onSave`), and only the
   body changes; the "from …" line and "Sent …" stamp are never touched. */
export default function ScrollReader({
  scroll, settings = {}, onClose,
  editable = false, draft = '', onDraftChange, onSave, saving = false, cap = 320, savedMsg,
}) {
  const font = `${settings.scroll_font || 'AnandaNamaste'}, "UnifrakturMaguntia", "Cinzel Decorative", Georgia, serif`;
  const bgUrl = assetUrl(settings.scroll_bg_file);
  const sealStamped = assetUrl(settings.seal_stamped_file);
  const [sealBroken, setSealBroken] = useState(false);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!scroll) return null;

  // In edit mode the on-parchment text IS the draft; otherwise it's the stored body.
  const bodyText = editable ? draft : (scroll.body || '');

  const destLine = (scroll.dest_label || scroll.distance_km)
    ? `${scroll.dest_label || 'parts unknown'}${scroll.distance_km ? ` · ${Math.round(scroll.distance_km).toLocaleString()} km` : ''}`
    : null;

  // Mirror the composer, but with the enlarged text area the medium size now
  // holds all the way to the 300-char cap — adding words fills the extra lines
  // rather than shrinking the text. Only a <70-char note renders at the big size.
  const bodyLen = bodyText.replace(/\n/g, '').length;
  const bodyFontSize = bodyLen > 70
    ? 'clamp(1.0rem, 3.2vw, 1.6rem)'
    : 'clamp(1.3rem, 4.5vw, 2.2rem)';
  // Size the textarea to its actual content (≈26 chars/line) plus a spare line,
  // so it grows line-by-line as you type — never reserving a tall empty block
  // (which floated the text too high) nor showing a scrollbar. Caps at 16 lines,
  // enough for a full 300 VISIBLE chars plus several formatting line breaks (which
  // don't count toward the cap), shown right down to the last line.
  const estLines = bodyText.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 26)), 0);
  const editRows = Math.min(16, Math.max(3, estLines + 1));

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

        {/* Origin address + sent date — both at the top of the scroll roll. NEVER
            editable: the header is fixed for the life of the flight. */}
        <div className="absolute inset-x-0 text-center" style={{ top: '5.5%', fontFamily: font }}>
          {(scroll.from_label || scroll.origin_label) && (
            <p className="text-[11px] italic text-black/60">from {scroll.from_label || scroll.origin_label}</p>
          )}
          <p className="text-[11px] italic text-black/55">Sent {formatSent(scroll.sent_at)}</p>
        </div>

        {/* Message centred in the frame; destination + distance beneath (footer) */}
        {/* Message — top-anchored, grows downward as it's written. */}
        <div
          className="absolute inset-x-0 flex flex-col items-center text-center"
          style={{ top: '22%', paddingLeft: '16.5%', paddingRight: '16.5%' }}
        >
          {editable ? (
            <textarea
              autoFocus
              value={draft}
              onChange={(e) => onDraftChange?.(capBody(e.target.value, cap))}
              placeholder="Pen thy message…"
              rows={editRows}
              className="scroll-gradient-text w-full resize-none bg-transparent text-center focus:outline-none"
              style={{ fontFamily: font, fontSize: bodyFontSize, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}
            />
          ) : (
            <p
              className="scroll-gradient-text"
              style={{ fontFamily: font, fontSize: bodyFontSize, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}
            >
              {scroll.body}
            </p>
          )}
        </div>

        {/* Footer PINNED above the seal: char counter (edit mode) + destination and
            distance. Fixed position so however long the letter runs, it can never
            push these off the parchment. */}
        <div
          className="absolute inset-x-0 flex flex-col items-center text-center"
          style={{ bottom: '24%', paddingLeft: '12%', paddingRight: '12%', fontFamily: font }}
        >
          {editable && (
            <span className="text-[11px]" style={{ color: bodyLen >= cap ? '#b91c1c' : 'rgba(0,0,0,0.5)' }}>
              {bodyLen}/{cap}{savedMsg ? ` · ${savedMsg}` : ''}
            </span>
          )}
          {destLine && (
            <p className="mt-1 text-[11px] leading-tight text-black/70">to {destLine}</p>
          )}
        </div>

        {/* Bottom wax seal — CLOSE when reading, SAVE when editing (mirrors the
            composer's seal-to-send). */}
        <button
          type="button"
          onClick={editable ? onSave : onClose}
          disabled={editable && saving}
          title={editable ? 'Save' : 'Close'}
          className="absolute left-1/2 flex h-[91px] w-[91px] -translate-x-1/2 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-50"
          style={{ bottom: 'calc(15% - 35px)' }}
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

        {/* In edit mode the seal saves, so give an explicit way to close without
            saving (tap-outside also closes). */}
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
  );
}
