import {
  getSettings, getFrames, updateSettings, replaceFrames,
  createScroll, listReceived, listIncoming, listThread, unreadCount, markRead, resolveDueScrolls,
  getActiveCrowFlights, listPerchScrolls, getScrollFlight, markSeen, getLiveScrollPreview, updateScrollBody,
  streetsAlong, streetMessage, WAYPOINT_FRACS, LANDING_FRAC,
  haversineKm, flightSeconds,
  pushStreetSubtitleUpdates, reissueStaleCrowActivities, saveLiveActivityToken,
  getForecastSettings, updateForecastSettings, runForecastScheduler, sendForecastNow,
} from './scrolls.repo.js';
import { findOtherUser, findPartner } from '../chat/chat.repo.js';
import { areFriends } from '../friends/friends.repo.js';
import { buildFlightPath } from './flightPath.js';
import { getEffectiveAccountId, getActualAccountId, isAdmin } from '../auth/auth.helpers.js';

// Background delivery resolver. A scroll only "arrives" once its crow has flown
// the distance; this timer flips due scrolls to delivered and fires the arrival
// push. listReceived also filters by deliver_at, so delivery is correct even if
// the timer is mid-cycle.
let resolverStarted = false;
function startResolver() {
  if (resolverStarted) return;
  resolverStarted = true;
  setInterval(() => { resolveDueScrolls().catch(() => {}); }, 5_000);
  // Narrate each in-flight crow past Cambridge streets as it travels. Polled
  // tightly so node updates land close to when the progress bar reaches them.
  setInterval(() => { pushStreetSubtitleUpdates().catch(() => {}); }, 2_000);
  // Daily weather forecast scroll — checked once a minute against the schedule.
  setInterval(() => { runForecastScheduler().catch(() => {}); }, 60_000);
  // Re-issue a fresh Live Activity every LA_CYCLE_MINUTES (4h default) for each
  // in-flight crow, so a multi-day flight keeps a live lock-screen / Dynamic
  // Island card the whole way (iOS otherwise force-ends an Activity after ~8h).
  // reissueStaleCrowActivities() only touches scrolls whose current card is older
  // than the cycle, pushes to a NEW broadcast channel on the device's own APNs
  // env (sandbox vs production), then ends the old one — one card, no stack.
  // NOTE: with true-raven-time flights lasting days, watch iOS's push-to-start
  // budget — if genuine new cards start getting dropped, lengthen the cycle or
  // clear stale test crows.
  setInterval(() => { reissueStaleCrowActivities().catch(() => {}); }, 60_000);
}

export default async function scrollRoutes(fastify) {
  startResolver();

  // ----- Config (read open, write admin-only) -----
  fastify.get('/api/scrolls/config', async () => {
    const [settings, frames] = await Promise.all([getSettings(), getFrames()]);
    return {
      settings,
      send: frames.filter((f) => f.layer === 'send'),
      land: frames.filter((f) => f.layer === 'land'),
    };
  });

  fastify.put('/api/scrolls/config/settings', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(403).send({ error: 'Admin only' });
    return updateSettings(req.body ?? {});
  });

  fastify.put('/api/scrolls/config/frames/:layer', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(403).send({ error: 'Admin only' });
    const { layer } = req.params;
    if (layer !== 'send' && layer !== 'land') {
      return reply.code(400).send({ error: 'layer must be send or land' });
    }
    const frames = Array.isArray(req.body?.frames) ? req.body.frames : [];
    return replaceFrames(layer, frames);
  });

  // Admin-only: preview the current live (in-flight) scroll with its body shown,
  // so the admin can see exactly what the recipient's reader will render on
  // arrival. Returns { scroll: null } when nothing is flying.
  fastify.get('/api/scrolls/admin/live-preview', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(403).send({ error: 'Admin only' });
    return { scroll: await getLiveScrollPreview() };
  });

  // Admin-only: rewrite an in-flight scroll's body (what the recipient will read
  // on arrival). Only works while the crow is still flying. body: { body }
  fastify.put('/api/scrolls/admin/:id/body', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(403).send({ error: 'Admin only' });
    try {
      const scroll = await updateScrollBody(req.params.id, req.body?.body);
      return { scroll };
    } catch (e) {
      return reply.code(e.statusCode || 400).send({ error: e.message || 'Could not update scroll' });
    }
  });

  // ----- Daily weather forecast scroll (admin-only config) -----
  fastify.get('/api/scrolls/forecast-config', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(403).send({ error: 'Admin only' });
    return getForecastSettings();
  });

  fastify.put('/api/scrolls/forecast-config', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(403).send({ error: 'Admin only' });
    return updateForecastSettings(req.body ?? {});
  });

  // Send a test forecast immediately (admin), bypassing the schedule.
  fastify.post('/api/scrolls/forecast-test', async (req, reply) => {
    if (!isAdmin(req)) return reply.code(403).send({ error: 'Admin only' });
    const ok = await sendForecastNow();
    if (!ok) return reply.code(502).send({ error: 'Could not fetch the forecast just now — try again shortly.' });
    return { ok: true };
  });

  // ----- Scrolls -----
  // (Origin/destination geocoding is done client-side via Nominatim, reusing
  // the same pattern as the stories location sticker — no backend endpoint.)
  fastify.get('/api/scrolls', async (req) => {
    const accountId = getEffectiveAccountId(req);
    const [received, unread] = await Promise.all([
      listReceived(accountId), unreadCount(accountId),
    ]);
    return { scrolls: received, unread };
  });

  fastify.get('/api/scrolls/unread', async (req) => {
    const accountId = getEffectiveAccountId(req);
    return { unread: await unreadCount(accountId) };
  });

  // In-flight scrolls heading to you — for the "crow incoming" countdown.
  fastify.get('/api/scrolls/incoming', async (req) => {
    const accountId = getEffectiveAccountId(req);
    return { incoming: await listIncoming(accountId) };
  });

  // One conversation's scrolls, both directions, in-flight included — the
  // native Messages thread, which shows crows and chat in a single timeline.
  // Without `?with=` it falls back to the old "the other user" guess so nothing
  // that hasn't been taught about partners breaks.
  fastify.get('/api/scrolls/thread', async (req, reply) => {
    const accountId = getEffectiveAccountId(req);
    let other = req.query?.with
      ? await findPartner(accountId, req.query.with)
      : await findOtherUser(accountId);
    if (other && !(await areFriends(accountId, other.id))) other = null;
    if (!other) {
      if (req.query?.with) return reply.code(404).send({ error: 'No such person' });
      return { other: null, scrolls: [] };
    }
    return { other, scrolls: await listThread(accountId, other.id) };
  });

  // The caller's active crow flights — powers the in-app /crow-tracker live map
  // (opened by tapping the crow / weather Live Activity). Straight-line routes,
  // time-based progress; returns every in-flight + recently-landed crow (empty
  // when nothing is active). Recipient-scoped to the caller.
  fastify.get('/api/scrolls/active-flight', async (req) => {
    const accountId = getEffectiveAccountId(req);
    return { flights: await getActiveCrowFlights(accountId) };
  });

  // Scrolls held by the perched crows on the tracker (delivered messages + the day's
  // forecast). Full rows so the tracker opens them in the real scroll reader.
  fastify.get('/api/scrolls/perch-scrolls', async (req) => {
    return { scrolls: await listPerchScrolls(getEffectiveAccountId(req)) };
  });

  // Register a Live Activity push token (push-to-start or per-scroll update).
  // body: { kind: 'pts' | 'update', token, scrollId? }
  fastify.post('/api/scrolls/live-activity-token', async (req, reply) => {
    const accountId = getActualAccountId(req);
    const { kind, token, scrollId, app, environment } = req.body ?? {};
    if ((kind !== 'pts' && kind !== 'update') || !token) {
      return reply.code(400).send({ error: 'kind (pts|update) and token required' });
    }
    await saveLiveActivityToken({ accountId, kind, scrollId: scrollId || null, token, app, environment });
    return { ok: true };
  });

  fastify.post('/api/scrolls', async (req, reply) => {
    const { body, origin, dest, simulate, recipient_id: recipientIdInput } = req.body ?? {};

    // Simulation (the /new-chat test harness): the scroll loops back to your
    // own actual account — full pipeline, but the partner is never the
    // recipient, so they see nothing. We use the ACTUAL account id (not the
    // effective one) so a test scroll can never land on the partner even while
    // impersonating them.
    let senderId, recipientId;
    if (simulate) {
      senderId = recipientId = getActualAccountId(req);
    } else {
      senderId = getEffectiveAccountId(req);
      // An explicit recipient wins; without one we fall back to the old guess so
      // the existing web composer keeps working.
      let other = recipientIdInput
        ? await findPartner(senderId, recipientIdInput)
        : await findOtherUser(senderId);
      // You can only send a crow to someone you're connected to.
      if (other && !(await areFriends(senderId, other.id))) other = null;
      if (!other) {
        return reply.code(recipientIdInput ? 404 : 400).send({
          error: recipientIdInput ? 'No such person' : 'No recipient available',
        });
      }
      recipientId = other.id;
    }

    try {
      const scroll = await createScroll({
        senderId,
        recipientId,
        body,
        origin: origin ?? {},
        dest: dest ?? {},
        simulated: !!simulate,
      });
      return reply.code(201).send(scroll);
    } catch (err) {
      return reply.code(err.statusCode ?? 500).send({ error: err.message });
    }
  });

  fastify.post('/api/scrolls/:id/read', async (req) => {
    const accountId = getEffectiveAccountId(req);
    return markRead(req.params.id, accountId);
  });

  // Mark an arrived scroll as seen without destroying it. The web app's
  // /read is a reading ceremony that consumes the scroll; the native Messages
  // thread keeps it as a bubble, so it needs the badge cleared and the row kept.
  fastify.post('/api/scrolls/:id/seen', async (req) => {
    const accountId = getEffectiveAccountId(req);
    return { ok: await markSeen(req.params.id, accountId) };
  });

  // One crow's flight, for the tracker sheet that slides up from a chat bubble.
  // Either participant may watch it — unlike /active-flight, which is the
  // recipient's own inbox of incoming crows.
  fastify.get('/api/scrolls/:id/flight', async (req, reply) => {
    const accountId = getEffectiveAccountId(req);
    const flight = await getScrollFlight(req.params.id, accountId);
    if (!flight) return reply.code(404).send({ error: 'No such crow', code: 'no_route' });
    return { flight };
  });

  // Crow flight path — plots a road-following route between sender and recipient
  // for the in-app map / Live Activity to animate the crow along. Self-contained
  // (no push needed): the client polls/animates against flight_seconds itself.
  /**
   * The test rig's data source: everything about a hypothetical flight between
   * two points, without sending anything to anyone.
   *
   * Returns the straight line the crow takes, the three waypoints with the
   * street under each, and the exact narration the Live Activity would show at
   * each phase — so "as the crow flies, over these streets" can be checked
   * against a map rather than by sending a real message and waiting.
   *
   * body: { origin: {lat,lng,label}, dest: {lat,lng,label} }
   */
  fastify.post('/api/scrolls/flight-preview', async (req, reply) => {
    getEffectiveAccountId(req);
    const { origin, dest } = req.body ?? {};
    if (origin?.lat == null || origin?.lng == null || dest?.lat == null || dest?.lng == null) {
      return reply.code(400).send({ error: 'origin and dest {lat,lng} required' });
    }

    const shape = {
      origin_lat: origin.lat, origin_lng: origin.lng,
      dest_lat: dest.lat, dest_lng: dest.lng,
      origin_label: origin.label ?? null,
      dest_label: dest.label ?? null,
      id: 'preview',
    };

    const streets = await streetsAlong({
      originLat: origin.lat, originLng: origin.lng,
      destLat: dest.lat, destLng: dest.lng,
    });
    const withStreets = { ...shape, route_streets: streets };

    const fracs = [...WAYPOINT_FRACS, LANDING_FRAC];
    const waypoints = fracs.map((frac, index) => ({
      frac,
      lat: Number(origin.lat) + (Number(dest.lat) - Number(origin.lat)) * frac,
      lng: Number(origin.lng) + (Number(dest.lng) - Number(origin.lng)) * frac,
      // The landing beat has no street of its own; it names the destination.
      street: index < streets.length ? streets[index] : null,
      narration: streetMessage(index + 1, withStreets),
    }));

    const distanceKm = haversineKm(origin.lat, origin.lng, dest.lat, dest.lng);
    return {
      origin_label: origin.label ?? null,
      dest_label: dest.label ?? null,
      distance_km: Math.round(distanceKm * 100) / 100,
      // Both clocks, because they are deliberately different: a scroll is
      // compressed 60x, a message flies at a real 30mph.
      scroll_seconds: flightSeconds(distanceKm, await getSettings()),
      message_seconds: Math.round(Math.min(3600, Math.max(20, (distanceKm / 48) * 3600))),
      streets,
      waypoints,
    };
  });

  fastify.post('/api/scrolls/flight-path', async (req, reply) => {
    getEffectiveAccountId(req); // require an authenticated session
    const { origin, dest } = req.body ?? {};
    if (origin?.lat == null || origin?.lng == null || dest?.lat == null || dest?.lng == null) {
      return reply.code(400).send({ error: 'origin and dest {lat,lng} required' });
    }
    const path = await buildFlightPath({
      originLat: origin.lat, originLng: origin.lng,
      destLat: dest.lat, destLng: dest.lng,
    });
    return { ...path, origin_label: origin.label ?? null, dest_label: dest.label ?? null };
  });
}
