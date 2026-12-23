'use strict';
/*
 * Keeps every device's copy of the timer and the saved events in step.
 * Devices talk over a Supabase Realtime Broadcast channel; each one also keeps
 * a full copy in localStorage, so it carries on without internet.
 *
 * Interface: Sync.start(onChange), Sync.live, Sync.events, Sync.setLive(doc),
 * Sync.saveEvent(entry), Sync.setRole(role), Sync.status(), Sync.ready()
 */
const Sync = (() => {
  const URL_ = 'https://hcxebnkhpzhlaizfoske.supabase.co';
  const KEY = 'sb_publishable_h_3wQh0YGqAS0DfFIaoQVA_lsuruGj0';
  const CHANNEL = 'timekeeper-main';
  const STORE_LIVE = 'timekeeper-live', STORE_EVENTS = 'timekeeper-events', STORE_ID = 'timekeeper-device';

  const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } };

  const deviceId = read(STORE_ID) || Math.random().toString(36).slice(2, 10);
  write(STORE_ID, deviceId);

  let live = read(STORE_LIVE);                                  // null until something exists
  let events = (read(STORE_EVENTS) || {}).list || [];
  let role = 'home', onChange = () => {};

  const newer = (rev, by, than) => rev > (than ? than.rev : 0) || (!!than && rev === than.rev && rev > 0 && by > than.by);
  const stamp = () => events.length + ':' + events.reduce((a, e) => a + e.updatedAt, 0);

  /* ----- connection ----- */
  let client = null, channel = null, generation = 0, joined = false;
  let reason = '', downSince = Date.now(), builtAt = 0, lastSendOk = 0, lastPeerAt = 0;
  let retryTimer = 0, backoff = 1000;
  let displayAt = 0, displayRev = 0, unconfirmed = false, changedAt = 0;
  const waiting = [];                                           // resolvers for ready()

  function teardown() {
    generation++;
    joined = false;
    const c = client, ch = channel;
    client = channel = null;
    try { if (c && ch) c.removeChannel(ch); } catch (e) { /* already gone */ }
    try { if (c && c.realtime) c.realtime.disconnect(); } catch (e) { /* already gone */ }
  }

  function build() {
    clearTimeout(retryTimer); retryTimer = 0;
    teardown();
    const mine = generation;
    builtAt = Date.now();
    try {
      client = window.supabase.createClient(URL_, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
      channel = client.channel(CHANNEL, { config: { broadcast: { self: false, ack: false } } });
      for (const [event, handler] of [['state', onState], ['beat', onBeat], ['need', sendState], ['events', onEvents]]) {
        channel.on('broadcast', { event }, (m) => { if (mine === generation) { lastPeerAt = Date.now(); handler(m.payload || {}); } });
      }
      channel.subscribe((status) => {
        if (mine !== generation) return;
        if (status === 'SUBSCRIBED') {
          joined = true; downSince = 0; reason = ''; backoff = 1000; lastSendOk = Date.now();
          beat();
          onChange('status');
          setTimeout(() => { if (mine === generation && !lastPeerAt) settle(); }, 2500);
        } else {
          retry(status === 'TIMED_OUT' ? 'timed out' : status === 'CLOSED' ? 'connection closed' : 'server unreachable');
        }
      });
    } catch (e) {
      retry('could not start');
    }
  }

  function retry(why) {
    reason = navigator.onLine === false ? 'this device is offline' : why;
    downSince = downSince || Date.now();
    teardown();
    if (!retryTimer) {
      retryTimer = setTimeout(build, backoff);
      backoff = Math.min(5000, backoff * 2);
    }
    onChange('status');
  }

  // Coming back from the background on iOS: sockets are often silently dead
  function reconnect() {
    if (Date.now() - builtAt < 1500 && !retryTimer) return;
    backoff = 1000;
    downSince = downSince || Date.now();
    build();
  }

  async function send(event, payload) {
    const ch = channel, mine = generation;
    // Never send unless joined: the library would fall back to HTTP
    if (!ch || !joined || ch.state !== 'joined' || (client.realtime && client.realtime.isConnected && !client.realtime.isConnected())) return;
    try {
      const result = await ch.send({ type: 'broadcast', event, payload });
      if (result === 'ok' && mine === generation) lastSendOk = Date.now();
    } catch (e) { /* the watchdog rebuilds */ }
  }

  /* ----- protocol ----- */
  const last = {};
  const throttled = (name, ms, fn) => { if (Date.now() - (last[name] || 0) >= ms) { last[name] = Date.now(); fn(); } };
  const statePayload = () => ({ live, rev: live.rev, by: live.by, now: Date.now() });
  const sendState = () => { if (live) throttled('state', 900, () => send('state', statePayload())); };
  const sendEvents = () => throttled('events', 900, () => send('events', { list: events }));
  const beat = () => send('beat', { from: deviceId, role, rev: live ? live.rev : 0, by: live ? live.by : '', eventsStamp: stamp() });

  function settle() { waiting.splice(0).forEach((done) => done()); }

  function onState(msg) {
    if (!msg.live || !Array.isArray(msg.live.items) || !newer(msg.rev, msg.by, live)) { settle(); return; }
    const doc = msg.live;
    const shift = Date.now() - msg.now;                         // sender's clock -> this clock
    if (doc.endsAt) doc.endsAt += shift;
    if (doc.startedAt) doc.startedAt += shift;
    doc.rev = msg.rev; doc.by = msg.by;
    const before = live;
    live = doc;
    unconfirmed = false;
    write(STORE_LIVE, live);
    beat();
    onChange('live', before);
    settle();
  }

  function onBeat(msg) {
    if (msg.role === 'display') {
      displayAt = Date.now(); displayRev = msg.rev;
      if (live && msg.rev === live.rev) unconfirmed = false;
    }
    if (newer(msg.rev, msg.by, live)) throttled('need', 1000, () => send('need', {}));
    else {
      if (live && (msg.rev < live.rev || (msg.rev === live.rev && msg.by < live.by))) sendState();
      settle();
    }
    if (msg.eventsStamp !== stamp()) sendEvents();
    onChange('status');
  }

  function mergeEvents(list) {
    let changed = false;
    for (const entry of list) {
      if (!entry || typeof entry.id !== 'string' || !(entry.deleted || Array.isArray(entry.items))) continue;
      const i = events.findIndex((e) => e.id === entry.id);
      if (i < 0) events.push(entry);
      else if (entry.updatedAt > events[i].updatedAt) events[i] = entry;
      else continue;
      changed = true;
    }
    if (changed) write(STORE_EVENTS, { list: events });
    return changed;
  }
  function onEvents(msg) { if (Array.isArray(msg.list) && mergeEvents(msg.list)) onChange('events'); }

  /* ----- public ----- */
  return {
    get live() { return live; },
    get events() { return events.filter((e) => !e.deleted); },
    start(listener) {
      onChange = listener;
      build();
      setInterval(() => {
        const t = Date.now();
        if (joined) {
          beat();
          if (t - lastSendOk > 8000) retry('not sending');
          // another device was talking to us and went quiet: try a fresh connection once
          else if (lastPeerAt > builtAt && t - lastPeerAt > 10000) reconnect();
        } else if (!retryTimer && t - builtAt > 12000) retry('timed out');
      }, 2000);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reconnect(); });
      addEventListener('pageshow', reconnect);
      addEventListener('online', reconnect);
      addEventListener('offline', () => retry('this device is offline'));
    },
    setRole(r) { role = r; if (joined) beat(); },
    setLive(doc) {
      doc.rev = Math.max((live ? live.rev : 0) + 1, Date.now());
      doc.by = deviceId;
      live = doc;
      unconfirmed = true; changedAt = Date.now();
      write(STORE_LIVE, live);
      last.state = Date.now();
      send('state', statePayload());
    },
    saveEvent(entry) {
      const old = events.find((e) => e.id === entry.id);
      mergeEvents([{ ...entry, updatedAt: Math.max(Date.now(), old ? old.updatedAt + 1 : 0) }]);
      sendEvents();
      onChange('events');
    },
    findEvent(id) { return events.find((e) => e.id === id && !e.deleted); },
    status() {
      return { joined, reason, downFor: downSince ? Date.now() - downSince : 0,
        display: joined && Date.now() - displayAt < 7000, sameRev: !!live && displayRev === live.rev,
        unconfirmed, changeAge: Date.now() - changedAt };
    },
    // Resolves once we have heard the current state from others, or nobody answers
    ready() {
      return new Promise((resolve) => {
        if (joined && lastPeerAt) return resolve();
        waiting.push(resolve);
        setTimeout(resolve, 4500);
      });
    },
  };
})();
