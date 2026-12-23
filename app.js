'use strict';

const $ = (s) => document.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clone = (o) => JSON.parse(JSON.stringify(o));
const setText = (el, t) => { if (el.textContent !== t) el.textContent = t; };
const h = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };

/* ---------- Timer maths (pure, times in ms of this device's clock) ---------- */
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const remainingMs = (l, now) => l.status === 'running' ? l.endsAt - now : l.status === 'done' ? 0 : l.remaining;
function stage(l, now) {
  if (l.status === 'idle' || l.status === 'done') return 'normal';
  const rem = remainingMs(l, now);
  if (rem <= 0) return 'over';
  if (rem <= Math.min(60000, l.total * 0.1)) return 'last';
  if (rem <= clamp(l.total * 0.2, 30000, 300000)) return 'warn';
  return 'normal';
}
const sumSec = (items) => items.reduce((a, i) => a + i.sec, 0);
// The event's start time on the day nearest to now (so an event can cross midnight)
function eventStartMs(start, now) {
  const [hh, mm] = (start || '19:00').split(':').map(Number);
  const d = new Date(now);
  d.setHours(hh, mm, 0, 0);
  let t = d.getTime();
  if (t - now > 43200000) t -= 86400000;
  if (now - t > 43200000) t += 86400000;
  return t;
}
const plannedStartMs = (l, i, now) => eventStartMs(l.start, now) + sumSec(l.items.slice(0, i)) * 1000;
const plannedEndMs = (l, now) => plannedStartMs(l, l.items.length, now);
const projectedEndMs = (l, now) => now + Math.max(remainingMs(l, now), 0) + sumSec(l.items.slice(l.idx + 1)) * 1000;

const pad = (n) => String(n).padStart(2, '0');
function formatTimer(rem) {
  if (rem < 0) {
    const s = Math.floor(-rem / 1000);
    return '+' + Math.floor(s / 60) + ':' + pad(s % 60);
  }
  const s = Math.ceil(rem / 1000);
  return s >= 3600 ? Math.floor(s / 3600) + ':' + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60)
    : pad(Math.floor(s / 60)) + ':' + pad(s % 60);
}
const hhmm = (ms) => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const lengthText = (sec) => Math.floor(sec / 60) + ':' + pad(sec % 60);

/* ---------- State ---------- */
const newItem = (title = 'New item', who = '', sec = 600) => ({ id: uid(), title, who, sec });
function freshLive(ev) {
  const items = ev && ev.items && ev.items.length ? clone(ev.items) : [newItem('Item 1')];
  const total = items[0].sec * 1000;
  return { eventId: ev ? ev.id : uid(), name: ev ? ev.name : '', start: ev ? ev.start : '19:00', items, idx: 0,
    status: 'idle', endsAt: 0, remaining: total, total, startedAt: 0, message: '', flash: 0, screen: 'timer', rev: 0, by: '' };
}
function usable(d) {
  if (!d || !Array.isArray(d.items) || !d.items.length) return freshLive();
  d.idx = clamp(d.idx | 0, 0, d.items.length - 1);
  return d;
}
let live = usable(Sync.live);

// Every control action goes through here: change a copy, show it at once, send it.
function commit(change, { event = false } = {}) {
  const next = clone(live);
  change(next, Date.now());
  live = next;
  Sync.setLive(live);
  if (event) Sync.saveEvent(entryOf(live));
  render();
}
const entryOf = (l) => ({ id: l.eventId, name: l.name, start: l.start, items: clone(l.items) });

/* ---------- Timer actions ---------- */
function load(l, i, run, t) {
  l.idx = i;
  l.total = l.remaining = l.items[i].sec * 1000;
  l.status = run ? 'running' : 'idle';
  l.endsAt = run ? t + l.total : 0;
  l.startedAt = run ? t : 0;
}
function playPause() {
  commit((l, t) => {
    if (l.status === 'done') load(l, 0, false, t);
    else if (l.status === 'running') { l.remaining = l.endsAt - t; l.status = 'paused'; }
    else { l.startedAt = l.startedAt || t; l.endsAt = t + l.remaining; l.status = 'running'; }
  });
}
function adjust(min) {
  commit((l, t) => {
    if (l.status === 'done') return;
    const rem = remainingMs(l, t);
    let next = rem + min * 60000;
    if (min < 0) next = rem > 0 ? Math.max(0, next) : rem;
    const diff = next - rem;
    l.total = Math.max(0, l.total + diff);
    if (l.status === 'running') l.endsAt += diff; else l.remaining += diff;
  });
}

let undoState = null, toastTimer = 0;
const TIMER_FIELDS = ['idx', 'status', 'endsAt', 'remaining', 'total', 'startedAt'];
function toast(text, withUndo, ms = 8000) {
  setText($('#c-toast span'), text);
  $('#c-toast button').hidden = !withUndo;
  $('#c-toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, ms);
}
function hideToast() { undoState = null; $('#c-toast').hidden = true; }
function jump(label, change) {
  const state = { eventId: live.eventId, fields: TIMER_FIELDS.map((k) => [k, live[k]]), id: live.items[live.idx].id };
  commit(change);
  undoState = state;
  toast(label, true);
}
function undo() {
  const u = undoState;
  hideToast();
  if (!u || u.eventId !== live.eventId) return;
  commit((l) => {
    u.fields.forEach(([k, v]) => { l[k] = v; });
    const i = l.items.findIndex((x) => x.id === u.id);
    l.idx = i >= 0 ? i : clamp(l.idx, 0, l.items.length - 1);
  });
}
const goNext = () => live.idx >= live.items.length - 1
  ? jump('Finished', (l) => { l.status = 'done'; l.remaining = 0; l.endsAt = 0; })
  : jump('Moved to next item', (l, t) => load(l, l.idx + 1, true, t));
const goPrev = () => jump('Went back', (l, t) => {
  if (l.status === 'done') load(l, l.items.length - 1, false, t);
  else load(l, Math.max(0, l.idx - 1), l.status === 'running', t);
});
const restart = () => jump('Restarted', (l, t) => load(l, l.idx, l.status === 'running', t));

// Change the rundown, keeping the timer on the same item.
function editItems(change) {
  commit((l, t) => {
    const cur = l.items[l.idx], oldSec = cur.sec, oldIdx = l.idx;
    change(l);
    const i = l.items.findIndex((x) => x.id === cur.id);
    if (i < 0) {
      const done = l.status === 'done';
      load(l, Math.min(oldIdx, l.items.length - 1), l.status === 'running', t);
      if (done) { l.status = 'done'; l.remaining = 0; }
      return;
    }
    l.idx = i;
    const diff = (l.items[i].sec - oldSec) * 1000;
    if (!diff || l.status === 'done') return;
    if (l.status === 'idle') l.total = l.remaining = l.items[i].sec * 1000;
    else {
      l.total = Math.max(0, l.total + diff);
      if (l.status === 'running') l.endsAt += diff; else l.remaining += diff;
    }
  }, { event: true });
}

/* ---------- Display ---------- */
let digitMetrics = null, shownDigits = '';
function drawDigits(text) {
  if (text === shownDigits) return;
  const svg = $('#d-digits');
  if (!digitMetrics) {
    const c = document.createElement('canvas').getContext('2d');
    c.font = '800 100px Timer';
    const widths = [...'0123456789'].map((d) => c.measureText(d).width);
    digitMetrics = { cell: Math.max(...widths) * 1.04, colon: c.measureText(':').width * 1.3,
      plus: c.measureText('+').width * 1.1, asc: c.measureText('0').actualBoundingBoxAscent || 72 };
  }
  const m = digitMetrics;
  let x = 0;
  svg.replaceChildren(...[...text].map((ch) => {
    const w = ch === ':' ? m.colon : ch === '+' ? m.plus : m.cell;
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    el.textContent = ch;
    el.setAttribute('x', x + w / 2);
    el.setAttribute('y', m.asc + 2);
    el.setAttribute('text-anchor', 'middle');
    el.setAttribute('font-size', '100');
    x += w;
    return el;
  }));
  svg.setAttribute('viewBox', '0 0 ' + x + ' ' + (m.asc + 4));
  $('#d-time').setAttribute('aria-label', text);
  shownDigits = text;
}

function fitTitle() {
  const el = $('#d-title');
  const vh = innerHeight / 100, min = Math.max(Math.min(5 * vh, innerWidth * 0.065), 22);
  let size = Math.max(Math.min(8.5 * vh, innerWidth * 0.08), min);
  el.style.fontSize = size + 'px';
  while (size > min && (el.scrollHeight > size * 1.08 * 2 + 2 || el.scrollWidth > el.clientWidth + 1)) {
    size -= 2;
    el.style.fontSize = size + 'px';
  }
}
function fitMessage() {
  const box = $('#d-message');
  if (box.hidden) return;
  const p = box.firstElementChild, cs = getComputedStyle(box);
  const maxH = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const maxW = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  p.style.width = maxW + 'px';
  let lo = 12, hi = Math.ceil(maxH);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    p.style.fontSize = mid + 'px';
    if (p.offsetHeight <= maxH && p.scrollWidth <= maxW + 1) lo = mid; else hi = mid - 1;
  }
  p.style.fontSize = lo + 'px';
}

let titleKey = '', messageKey = '';
function renderDisplay() {
  const t = Date.now(), l = live, item = l.items[l.idx], next = l.items[l.idx + 1], done = l.status === 'done';
  const s = stage(l, t), rem = remainingMs(l, t);
  const root = $('#display');
  if (root.dataset.stage !== s) { root.classList.remove('warn', 'last', 'over'); if (s !== 'normal') root.classList.add(s); root.dataset.stage = s; }

  const msg = l.message || '';
  if (msg !== messageKey) {
    messageKey = msg;
    $('#d-message').hidden = !msg;
    setText($('#d-message p'), msg);
    fitMessage(); titleKey = '';
  }

  const title = done ? 'Finished' : item.title;
  const who = done ? (l.name || '') : item.who;
  setText($('#d-title'), title);
  setText($('#d-who'), who);
  const key = [title, who, innerWidth, innerHeight].join('|');
  if (key !== titleKey) { titleKey = key; fitTitle(); }

  setText($('#d-label'), done ? '' : s === 'over' ? (l.status === 'paused' ? "Time's up · Paused" : "Time's up")
    : l.status === 'paused' ? 'Paused' : l.status === 'idle' ? 'Ready' : '');
  $('#d-time').style.visibility = $('#d-bar').style.visibility = done ? 'hidden' : '';
  drawDigits(formatTimer(rem));
  const frac = l.total > 0 ? clamp(rem / l.total, 0, 1) : 0;
  $('#d-bar i').style.transform = 'scaleX(' + frac.toFixed(4) + ')';
  setText($('#d-next'), done ? '' : next ? 'Next: ' + next.title + (next.who ? ' · ' + next.who : '') : 'Last item');
  setText($('#d-clock'), hhmm(t));
  $('#d-black').hidden = l.screen !== 'black';
  setText($('#d-net'), Sync.status().downFor > 7000 ? 'Offline, still counting' : '');
}

function flash() {
  const f = $('#d-flash');
  f.classList.remove('go');
  void f.offsetWidth;
  f.classList.add('go');
}

let wake = null, wakeFailed = false;
async function keepAwake() {
  if (location.hash !== '#display' || document.visibilityState !== 'visible' || (wake && !wake.released)) return;
  try { wake = await navigator.wakeLock.request('screen'); wakeFailed = false; }
  catch (e) { wakeFailed = true; }
  $('#d-sleep').hidden = !wakeFailed;
}

let overlayTimer = 0;
function showOverlay() {
  const root = document.documentElement;
  $('#d-full').hidden = !(root.requestFullscreen || root.webkitRequestFullscreen);
  $('#d-sleep').hidden = !wakeFailed;
  $('#d-overlay').hidden = false;
  clearTimeout(overlayTimer);
  overlayTimer = setTimeout(() => { $('#d-overlay').hidden = true; }, 4000);
}

/* ---------- Control ---------- */
let listKey = '';
function truthLine(t) {
  const l = live;
  if (l.status === 'done') return 'Finished';
  if (l.status === 'idle' && l.idx === 0) {
    const planned = eventStartMs(l.start, t);
    if (t <= planned + 60000) return 'Starts ' + hhmm(planned) + ' · ends about ' + hhmm(plannedEndMs(l, t));
  }
  const end = projectedEndMs(l, t), diff = end - plannedEndMs(l, t);
  const min = Math.round(Math.abs(diff) / 60000);
  const word = Math.abs(diff) <= 60000 ? 'On time' : min + ' min ' + (diff > 0 ? 'behind' : 'ahead');
  return word + ' · ends about ' + hhmm(end);
}

function connectionLine() {
  const s = Sync.status();
  if (!s.joined) {
    if (!s.reason) return ['busy', 'Connecting…'];
    return ['bad', (s.unconfirmed ? 'Not on the display yet. ' : '') + 'No connection. Trying again… (' + s.reason + ')'];
  }
  if (!s.display) {
    return [s.unconfirmed ? 'bad' : 'busy', (s.unconfirmed ? 'Not on the display yet. ' : '') + 'Waiting for the display. Open this site on the iPad and tap Display.'];
  }
  if (s.unconfirmed && !s.sameRev) return s.changeAge < 2500 ? ['busy', 'Sending…'] : ['bad', 'Not on the display yet'];
  return ['', 'Display connected'];
}

function renderControl() {
  const t = Date.now(), l = live, item = l.items[l.idx], next = l.items[l.idx + 1], done = l.status === 'done';
  setText($('#c-event'), l.name || 'Untitled event');

  const conn = $('#c-conn'), [cls, words] = connectionLine();
  if (conn.className !== cls) conn.className = cls;
  setText(conn.lastElementChild, words);

  const s = stage(l, t), panel = $('#c-now');
  if (panel.className !== (s === 'normal' ? '' : s)) panel.className = s === 'normal' ? '' : s;
  setText($('#c-title'), done ? 'Finished' : item.title);
  const state = done ? '' : s === 'over' ? "Time's up" : l.status === 'paused' ? 'Paused' : l.status === 'idle' ? 'Ready' : '';
  setText($('#c-who'), [done ? '' : item.who, state].filter(Boolean).join(' · '));
  setText($('#c-time'), formatTimer(remainingMs(l, t)));
  setText($('#c-truth'), truthLine(t));

  setText($('#c-main'), done ? 'Start over' : l.status === 'running' ? 'Pause' : l.status === 'paused' ? 'Resume' : 'Start');
  setText($('#c-next'), next && !done ? 'Next: ' + next.title : 'Finish');
  $('#c-next').disabled = done;
  $('#c-prev').disabled = l.idx === 0 && !done;
  $('#c-restart').disabled = done;
  document.querySelectorAll('[data-adj]').forEach((b) => { b.disabled = done; });

  $('#c-on').hidden = !l.message;
  setText($('#c-on p'), l.message ? 'Showing: ' + l.message : '');
  setText($('#c-black'), l.screen === 'black' ? 'Show timer' : 'Black screen');
  for (const [input, value] of [[$('#c-name'), l.name], [$('#c-start'), l.start]]) {
    if (document.activeElement !== input && input.value !== value) input.value = value;
  }

  const key = JSON.stringify([l.items, l.idx, l.status, l.start, new Date(t).getDate()]);
  if (key !== listKey) {
    listKey = key;
    $('#c-list').replaceChildren(...l.items.map((it, i) => {
      const li = h('li', null, done || i < l.idx ? 'finished' : i === l.idx ? 'current' : '');
      const b = h('button'); b.type = 'button'; b.dataset.id = it.id;
      b.setAttribute('aria-label', 'Edit ' + it.title + (i === l.idx && !done ? ', current item' : ''));
      const mid = h('span', null, 't');
      mid.append(h('b', it.title), h('small', it.who));
      b.append(h('time', hhmm(plannedStartMs(l, i, t))), mid, h('span', lengthText(it.sec), 'len'));
      li.append(b);
      return li;
    }));
  }
}

/* Edit sheet */
let editId = null;
const editIndex = () => live.items.findIndex((x) => x.id === editId);
function disarm(btn) { if (btn.dataset.label) { btn.textContent = btn.dataset.label; delete btn.dataset.label; } }
// Returns true on the second tap
function confirmTap(btn, ask) {
  if (btn.dataset.label) { disarm(btn); return true; }
  btn.dataset.label = btn.textContent;
  btn.textContent = ask;
  setTimeout(() => disarm(btn), 4000);
  return false;
}
function openEdit(id) {
  editId = id;
  const i = editIndex(), it = live.items[i];
  if (!it) return;
  $('#e-title').value = it.title;
  $('#e-who').value = it.who;
  $('#e-min').value = Math.floor(it.sec / 60);
  $('#e-sec').value = it.sec % 60;
  $('#e-up').disabled = i === 0;
  $('#e-down').disabled = i === live.items.length - 1;
  $('#e-del').disabled = live.items.length === 1;
  disarm($('#e-del'));
  if (!$('#edit').open) $('#edit').showModal();
}
function formItem() {
  const sec = clamp(Math.round((+$('#e-min').value || 0) * 60 + (+$('#e-sec').value || 0)), 5, 21600);
  return { title: $('#e-title').value.trim() || 'Untitled', who: $('#e-who').value.trim(), sec };
}
// Saves the form first, then runs the extra change, then closes the sheet
function applyEdit(extra) {
  const values = formItem();
  if (editIndex() >= 0) {
    editItems((l) => {
      const i = l.items.findIndex((x) => x.id === editId);
      Object.assign(l.items[i], values);
      if (extra) extra(l.items, i);
    });
  }
  $('#edit').close();
}
const move = (by) => applyEdit((items, i) => { items.splice(i + by, 0, items.splice(i, 1)[0]); });

/* ---------- Share links ---------- */
function shareLink(ev) {
  const data = { name: ev.name, start: ev.start, items: ev.items.map(({ title, who, sec }) => ({ title, who, sec })) };
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return location.href.split('#')[0] + '#import=' + b64;
}
// Returns a clean event, or null if the link is not usable
function parseShared(b64) {
  try {
    const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
    const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 120) : '');
    if (!Array.isArray(data.items) || !data.items.length || data.items.length > 60) return null;
    const items = data.items.map((it) => {
      if (!Number.isFinite(it.sec)) throw new Error('bad length');
      return { title: text(it.title) || 'Untitled', who: text(it.who), sec: clamp(Math.round(it.sec), 5, 21600) };
    });
    const start = /^([01]\d|2[0-3]):[0-5]\d$/.test(data.start) ? data.start : '19:00';
    return { name: text(data.name), start, items };
  } catch (e) { return null; }
}
const content = (ev) => JSON.stringify([ev.name, ev.start, ev.items.map((i) => [i.title, i.who, i.sec])]);
function hash(s) {
  let n = 2166136261;
  for (let i = 0; i < s.length; i++) n = Math.imul(n ^ s.charCodeAt(i), 16777619);
  return (n >>> 0).toString(36);
}
async function importLink(b64) {
  history.replaceState(null, '', '#control');
  route();
  const data = parseShared(b64);
  if (!data) { toast('That link could not be read. Copy it again and retry.', false); return; }
  toast('Importing…', false);
  let id = 'imp-' + hash(content(data));
  // never overwrite an imported event that was edited since
  while (Sync.findEvent(id) && content(Sync.findEvent(id)) !== content(data)) id += '-copy';
  const ev = { id, ...data, items: data.items.map((it, i) => ({ id: id + '-' + i, ...it })) };
  if (!Sync.findEvent(id)) Sync.saveEvent(ev);
  await Sync.ready();                       // learn whether a timer is running elsewhere
  if (live.status === 'running') toast('Saved to Events. A timer is running, so it was not opened.', false);
  else { openEvent(ev); toast('Event imported', false); }
}

/* ---------- Events sheet ---------- */
function openEvent(ev) {
  // keep the event we are leaving, if it was never saved
  if (live.name && live.eventId !== ev.id && !Sync.findEvent(live.eventId)) Sync.saveEvent(entryOf(live));
  hideToast();
  commit((l) => { Object.assign(l, freshLive(ev), { flash: l.flash, screen: l.screen }); });
  $('#events').close();
}
function renderEvents() {
  if (!$('#events').open) return;
  const list = Sync.events.sort((a, b) => b.updatedAt - a.updatedAt);
  setText($('#ev-note'), list.length ? '' : 'No saved events yet.');
  const key = JSON.stringify([list, live.eventId]);
  const ul = $('#ev-list');
  if (ul.dataset.key === key) return;
  ul.dataset.key = key;
  ul.replaceChildren(...list.map((ev) => {
    const li = h('li'), name = ev.name || 'Untitled event', row = h('div');
    const info = (ev.id === live.eventId ? 'Open now · ' : '') + 'Starts ' + ev.start + ' · ' + ev.items.length + (ev.items.length === 1 ? ' item · ' : ' items · ') + Math.round(sumSec(ev.items) / 60) + ' min';
    const button = (label, cls, fn) => {
      const b = h('button', label, 'btn ' + cls);
      b.type = 'button';
      b.setAttribute('aria-label', label + ' ' + name);
      b.onclick = () => fn(b);
      row.append(b);
    };
    button('Open', '', (b) => {
      if (live.status === 'running' && !confirmTap(b, 'Timer is running. Tap again to switch')) return;
      openEvent(ev.id === live.eventId ? entryOf(live) : ev);
    });
    button('Duplicate', '', () => Sync.saveEvent({ ...clone(ev), id: uid(), name: name + ' (copy)' }));
    button('Copy link', '', async (b) => {
      const link = shareLink(ev);
      try {
        await navigator.clipboard.writeText(link);
        b.textContent = 'Copied';
        setTimeout(() => { b.textContent = 'Copy link'; }, 2000);
      } catch (e) {
        const field = h('input');
        field.readOnly = true; field.value = link;
        field.setAttribute('aria-label', 'Link for ' + name);
        li.querySelector('input')?.remove();
        li.append(h('p', 'Could not copy by itself. Select the link and copy it.'), field);
        field.focus(); field.select();
      }
    });
    button('Delete', 'danger', (b) => {
      if (confirmTap(b, 'Tap to delete')) Sync.saveEvent({ id: ev.id, deleted: true });
    });
    li.append(h('b', name), h('p', info), row);
    return li;
  }));
}

/* ---------- Wiring ---------- */
function render() {
  const r = location.hash;
  if (r === '#display') renderDisplay();
  else if (r === '#control') renderControl();
}
function route() {
  if (location.hash.startsWith('#import=')) { importLink(location.hash.slice(8)); return; }
  const r = location.hash === '#display' || location.hash === '#control' ? location.hash.slice(1) : 'home';
  for (const id of ['home', 'display', 'control']) $('#' + id).hidden = id !== r;
  document.body.classList.toggle('on-display', r === 'display');
  // Safari's top bar: always navy around the Display, otherwise follows light/dark
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    m.dataset.own = m.dataset.own || m.content;
    m.content = r === 'display' ? '#0B1536' : m.dataset.own;
  });
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  $('#d-overlay').hidden = true;
  titleKey = messageKey = shownDigits = '';
  $('#d-message').hidden = true;
  Sync.setRole(r);
  render();
  keepAwake();
  if (r !== 'display' && wake) { wake.release().catch(() => {}); wake = null; }
}
function onSync(what, before) {
  if (what === 'live') {
    live = usable(Sync.live);
    if (before && live.eventId !== before.eventId) hideToast();
    if (location.hash === '#display' && (live.flash > (before ? before.flash : 0)) && (before || live.flash === 1)) flash();
  }
  render();
  renderEvents();
}

$('#c-main').onclick = playPause;
$('#c-next').onclick = goNext;
$('#c-prev').onclick = goPrev;
$('#c-restart').onclick = restart;
document.querySelectorAll('[data-adj]').forEach((b) => { b.onclick = () => adjust(+b.dataset.adj); });
$('#c-toast button').onclick = undo;
const say = (message) => commit((l) => { l.message = message; });
document.querySelectorAll('.chips button').forEach((b) => { b.onclick = () => say(b.textContent); });
$('#c-form').onsubmit = (e) => {
  e.preventDefault();
  const text = $('#c-text').value.trim();
  if (!text) return;
  say(text);
  $('#c-text').value = '';
  $('#c-text').blur();
};
$('#c-clear').onclick = () => say('');
$('#c-flash').onclick = () => commit((l) => { l.flash = (l.flash || 0) + 1; });
$('#c-black').onclick = () => commit((l) => { l.screen = l.screen === 'black' ? 'timer' : 'black'; });
$('#c-name').onchange = (e) => commit((l) => { l.name = e.target.value.trim(); }, { event: true });
$('#c-start').onchange = (e) => { if (e.target.value) commit((l) => { l.start = e.target.value; }, { event: true }); };
$('#c-list').onclick = (e) => { const b = e.target.closest('button'); if (b) openEdit(b.dataset.id); };
$('#c-add').onclick = () => {
  const it = newItem();
  editItems((l) => { l.items.push(it); });
  openEdit(it.id);
};
$('#edit-form').onsubmit = (e) => { e.preventDefault(); applyEdit(); };
$('#e-up').onclick = () => move(-1);
$('#e-down').onclick = () => move(1);
$('#e-dup').onclick = () => applyEdit((items, i) => { items.splice(i + 1, 0, { ...items[i], id: uid() }); });
$('#e-del').onclick = (e) => { if (confirmTap(e.target, 'Tap again to delete')) applyEdit((items, i) => { items.splice(i, 1); }); };
$('#e-start').onclick = () => {
  const id = editId, title = formItem().title;
  applyEdit();
  jump('Started ' + title, (l, t) => load(l, Math.max(0, l.items.findIndex((x) => x.id === id)), true, t));
};
document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });
$('#c-events').onclick = () => { $('#events').showModal(); $('#ev-list').dataset.key = ''; renderEvents(); };
$('#ev-new').onclick = (e) => {
  if (live.status === 'running' && !confirmTap(e.target, 'Timer is running. Tap again to switch')) return;
  const ev = { id: uid(), name: '', start: '19:00', items: [newItem('Item 1')] };
  Sync.saveEvent(ev);
  openEvent(ev);
};

$('#display').addEventListener('click', (e) => { if (!e.target.closest('#d-overlay a, #d-overlay button')) showOverlay(); keepAwake(); });
$('#d-full').onclick = () => {
  const root = document.documentElement;
  const out = (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
  if (out && out.catch) out.catch(() => {});
  $('#d-overlay').hidden = true;
};

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });
addEventListener('hashchange', route);
addEventListener('resize', () => { titleKey = ''; render(); fitMessage(); });
// Redraw the digits and text once the real fonts are in
Promise.all([document.fonts.load('800 100px Timer'), document.fonts.load('800 20px "Sofia Sans"')]).then(() => {
  digitMetrics = null; shownDigits = titleKey = ''; render(); fitMessage();
});

Sync.start(onSync);
route();
setInterval(render, 200);
