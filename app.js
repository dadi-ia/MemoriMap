/* MemoriMap – Stage 1 (private, on-device mode)
   Sections:
   1. Helpers            5. Smart tools (tags, connections, recall)
   2. Database           6. "Ask My Memory" (local, no invention)
   3. Accounts           7. Screens (render functions)
   4. App state & routing 8. Start-up
*/
'use strict';

/* ============ 1. HELPERS ============ */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const parseDate = (s) => new Date(s + 'T00:00:00');
const fmtDate = (s) => parseDate(s).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const splitList = (s) => [...new Set(String(s || '').split(',').map((x) => x.trim()).filter(Boolean))];
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function resizeImage(file, max = 1024) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const r = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * r);
      c.height = Math.round(img.height * r);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.78));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This file could not be read as an image.')); };
    img.src = url;
  });
}

function haversineKm(a, b) {
  const R = 6371, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/* ============ 2. DATABASE (IndexedDB) ============ */
const DB = (() => {
  let db;
  const open = () => new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('This browser does not support local storage.'));
    const r = indexedDB.open('memorimap', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('users', { keyPath: 'id' }).createIndex('email', 'email', { unique: true });
      d.createObjectStore('memories', { keyPath: 'id' }).createIndex('userId', 'userId');
    };
    r.onsuccess = () => { db = r.result; resolve(); };
    r.onerror = () => reject(r.error);
  });
  const run = (store, mode, fn) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req && 'result' in req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage error'));
  });
  return {
    open,
    put: (store, obj) => run(store, 'readwrite', (s) => s.put(obj)),
    get: (store, id) => run(store, 'readonly', (s) => s.get(id)),
    del: (store, id) => run(store, 'readwrite', (s) => s.delete(id)),
    byIndex: (store, index, val) => run(store, 'readonly', (s) => s.index(index).getAll(IDBKeyRange.only(val))),
    userByEmail: (email) => run('users', 'readonly', (s) => s.index('email').get(email)),
  };
})();

/* ============ 3. ACCOUNTS (local, hashed passwords) ============ */
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
async function hashPassword(password, saltB64) {
  if (!crypto.subtle) throw new Error('Secure features need HTTPS. Open the app from its https:// address.');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: unb64(saltB64), iterations: 120000, hash: 'SHA-256' }, key, 256);
  return b64(bits);
}
async function signUp(name, email, password) {
  if (!name.trim()) throw new Error('Please enter your name.');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('Please enter a valid email address.');
  if (password.length < 8) throw new Error('Password must be at least 8 characters.');
  if (await DB.userByEmail(email)) throw new Error('An account with this email already exists on this device.');
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const user = { id: uid(), name: name.trim(), email, salt, hash: await hashPassword(password, salt), createdAt: Date.now() };
  await DB.put('users', user);
  return user;
}
async function logIn(email, password) {
  const user = await DB.userByEmail(email);
  const bad = new Error('Incorrect email or password.');
  if (!user) throw bad;
  if ((await hashPassword(password, user.salt)) !== user.hash) throw bad;
  return user;
}

/* ============ 4. APP STATE & ROUTING ============ */
const state = { user: null, memories: [], view: 'home', filterCat: 'All', query: '', chat: [], map: null, markers: null, installEvt: null };
const CATS = { Event: '🎉', People: '🧑‍🤝‍🧑', Place: '📍', Travel: '✈️', Study: '🎓', Family: '👨‍👩‍👧', Note: '📝', Other: '💭' };
const catIcon = (c) => CATS[c] || '💭';
const VIEWS = { home: 'Home', memories: 'My Memories', timeline: 'Timeline', add: 'Add Memory', map: 'Memory Map', assistant: 'AI Assistant', settings: 'Settings' };
const NAV_OF = { home: 'home', memories: 'memories', timeline: 'memories', add: 'add', map: 'map', assistant: 'assistant', settings: null };

function showScreen(name) {
  ['loading', 'onboarding', 'auth'].forEach((n) => ($('#screen-' + n).hidden = n !== name));
  $('#screen-main').hidden = name !== 'main';
  window.scrollTo(0, 0);
}

function go(view, opts = {}) {
  if (!state.user) return;
  closeSheet();
  if (view === 'add' && !opts.keepForm) resetForm();
  state.view = view;
  $$('.view').forEach((v) => (v.hidden = v.id !== 'view-' + view));
  const el = $('#view-' + view);
  el.classList.remove('enter'); void el.offsetWidth; el.classList.add('enter');
  $('#topTitle').textContent = view === 'add' && $('#mfId').value ? 'Edit Memory' : VIEWS[view];
  $$('.bottomnav button').forEach((b) => b.classList.toggle('active', b.dataset.go === NAV_OF[view]));
  if (opts.push !== false) history.pushState({ view }, '');
  ({ home: renderHome, memories: renderMemories, timeline: renderTimeline, map: renderMap, assistant: renderAssistant, settings: renderSettings }[view] || (() => {}))();
  window.scrollTo(0, 0);
}

document.addEventListener('click', (e) => {
  const nav = e.target.closest('[data-go]');
  if (nav) { go(nav.dataset.go); return; }
  const mem = e.target.closest('[data-open]');
  if (mem) { openDetail(mem.dataset.open); return; }
  const ask = e.target.closest('[data-ask]');
  if (ask) { ask$(ask.dataset.ask); return; }
  if (e.target.closest('[data-close]')) closeSheet();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeSheet();
  if (e.key === 'Enter' && e.target.matches('.mcard[data-open]')) openDetail(e.target.dataset.open);
});
window.addEventListener('popstate', (e) => { if (state.user) go((e.state && e.state.view) || 'home', { push: false, keepForm: true }); });

async function loadMemories() {
  const all = await DB.byIndex('memories', 'userId', state.user.id);
  state.memories = all.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
}

async function enterApp(user, startView) {
  state.user = user;
  localStorage.setItem('mm_session', user.id);
  await loadMemories();
  state.chat = [];
  showScreen('main');
  history.replaceState({ view: startView }, '');
  go(startView, { push: false });
}

/* ============ 5. SMART TOOLS (all run on the device) ============ */
const STOP = new Set(('during while after before also just very really together then than so a an the i me my we our you your is are was were am be been being do did does done of in on at to for from with and or but about what where when who whom which how why that this these those it its into by as have has had any all some there their them they he she his her him not no yes can could would should will may might remember saved memory memories ask tell show find met meet meeting been go went visit visited have like ' +
  'le la les un une des de du et ou où quand qui que quoi comment pourquoi dans sur avec pour par est sont ai as avons ont mon ma mes ton ta tes son sa ses je tu il elle nous vous ils elles').split(' '));
const stem = (w) => w.replace(/(ing|ed|es|s)$/, '');
function tokens(text, keepStop = false) {
  return norm(text).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && (keepStop || !STOP.has(w))).map(stem);
}
const NOT_NAMES = new Set('I Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September October November December The A An We My Our It This That There Then When Where Who What How Why After Before Today Yesterday Tomorrow'.split(' '));
const CAT_WORDS = {
  Study: 'exam class lecture university course professor homework study school cours examen fac lab',
  Travel: 'trip flight hotel beach travel vacation holiday airport voyage plage',
  Family: 'mom dad mother father sister brother family grandma grandpa cousin famille maman papa',
  Event: 'party wedding birthday concert festival ceremony celebration match anniversaire mariage fete',
  Place: 'restaurant cafe museum park garden market library visited',
  People: 'friend introduced colleague neighbour neighbor ami',
  Note: 'note idea important reminder todo',
};

function analyze(text) {
  const t = String(text || '').trim();
  const out = { tags: [], category: 'Other', people: [], places: [], summary: '' };
  if (!t) return out;
  // people: capitalised words that are not at the start of a sentence
  const names = new Set();
  t.split(/(?<=[.!?\n])\s+/).forEach((sentence) => {
    sentence.split(/\s+/).slice(1).forEach((w) => {
      const c = w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
      if (/^\p{Lu}\p{Ll}{2,}$/u.test(c) && !NOT_NAMES.has(c)) names.add(c);
    });
  });
  // places: "at/in/near X" followed by a capitalised phrase
  const places = new Set();
  for (const m of t.matchAll(/\b(?:at|in|near|à|au|chez|dans)\s+(?:the\s+|la\s+|le\s+)?(\p{Lu}[\p{L}'-]+(?:\s+\p{Lu}[\p{L}'-]+){0,2})/gu)) places.add(m[1]);
  out.places = [...places].slice(0, 3);
  const placeWords = new Set([...places].flatMap((p) => p.split(/\s+/)));
  out.people = [...names].filter((n) => !places.has(n) && !placeWords.has(n)).slice(0, 5);
  // category
  const nt = tokens(t, true); let best = 0;
  Object.entries(CAT_WORDS).forEach(([cat, words]) => {
    const hits = words.split(' ').filter((w) => nt.includes(stem(w))).length;
    if (hits > best) { best = hits; out.category = cat; }
  });
  // tags: most frequent meaningful words
  const freq = {};
  const skip = new Set([...out.people, ...placeWords].map(norm));
  norm(t).split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !STOP.has(w) && !skip.has(w)).forEach((w) => (freq[w] = (freq[w] || 0) + 1));
  out.tags = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([w]) => w);
  // summary: first two sentences, shortened
  const sents = t.split(/(?<=[.!?])\s+/);
  let s = sents.slice(0, 2).join(' ');
  if (s.length > 220) s = s.slice(0, 217).trimEnd() + '…';
  out.summary = s;
  return out;
}

function placeName(m) { return m.location && m.location.name ? m.location.name : ''; }

function connections(m, all) {
  return all.filter((o) => o.id !== m.id).map((o) => {
    let score = 0; const why = [];
    const sp = m.people.filter((p) => o.people.some((q) => norm(q) === norm(p)));
    if (sp.length) { score += 3 * sp.length; why.push('same person: ' + sp.join(', ')); }
    const a = m.location, b = o.location;
    if (a && b && ((a.name && norm(a.name) === norm(b.name)) || (a.lat != null && b.lat != null && haversineKm(a, b) < 1))) { score += 3; why.push('same place'); }
    const st = m.tags.filter((t) => o.tags.some((u) => norm(u) === norm(t)));
    if (st.length) { score += 2 * st.length; why.push('shared tags: ' + st.join(', ')); }
    if (m.category === o.category && m.category !== 'Other') { score += 1; }
    if (Math.abs(parseDate(m.date) - parseDate(o.date)) <= 7 * 864e5) { score += 1; why.push('close dates'); }
    return { memory: o, score, why };
  }).filter((x) => x.score >= 2 && x.why.length).sort((x, y) => y.score - x.score);
}

function topPairs(limit = 3) {
  const seen = new Set(), pairs = [];
  state.memories.forEach((m) => {
    connections(m, state.memories).slice(0, 2).forEach((c) => {
      const key = [m.id, c.memory.id].sort().join('|');
      if (!seen.has(key)) { seen.add(key); pairs.push({ a: m, b: c.memory, score: c.score, why: c.why }); }
    });
  });
  return pairs.sort((x, y) => y.score - x.score).slice(0, limit);
}

function smartRecall() {
  const mems = state.memories; if (!mems.length) return null;
  const now = new Date();
  const same = mems.find((m) => { const d = parseDate(m.date); return d.getMonth() === now.getMonth() && d.getDate() === now.getDate() && d.getFullYear() < now.getFullYear(); });
  if (same) return { label: 'On this day', memory: same, text: `${now.getFullYear() - parseDate(same.date).getFullYear()} year(s) ago today.` };
  const old = mems.filter((m) => (now - parseDate(m.date)) / 864e5 > 30);
  const pool = old.length ? old : mems;
  const day = Math.floor(now / 864e5);
  const pick = pool[day % pool.length];
  return { label: old.length ? 'Rediscover' : 'Your latest', memory: pick, text: old.length ? 'A memory worth revisiting today.' : 'Keep adding memories to unlock more recall.' };
}

/* ============ 6. "ASK MY MEMORY" (local; answers only from saved memories) ============ */
function searchMemories(q) {
  const qt = tokens(q);
  if (!qt.length) return { qt, hits: [] };
  const hits = state.memories.map((m) => {
    const fields = [
      [tokens(m.people.join(' ')), 5], [tokens(m.tags.join(' ')), 3], [tokens(m.title), 3],
      [tokens(placeName(m)), 3], [tokens(m.category), 2], [tokens(m.description), 1],
    ];
    let score = 0;
    qt.forEach((t) => fields.forEach(([set, w]) => { if (set.includes(t)) score += w; }));
    return { m, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  return { qt, hits };
}

function answerQuestion(q) {
  const ql = norm(q);
  const kind = /\b(where|ou)\b/.test(ql) ? 'where' : /\b(who|qui)\b/.test(ql) ? 'who'
    : /\b(when|quand|what day|which date)\b/.test(ql) ? 'when' : /\b(how many|combien)\b/.test(ql) ? 'count' : 'general';
  if (!state.memories.length) return { text: "You haven't saved any memories yet, so I have nothing to answer from. Add one with the ＋ button!", sources: [] };
  const { qt, hits } = searchMemories(q);
  const top = hits.slice(0, 3).map((h) => h.m);

  if (qt.length && !hits.length) {
    return { text: "I couldn't find anything about that in your saved memories. I only answer from what you've saved, so I won't guess.", sources: [] };
  }
  if (qt.length) {
    const m = top[0];
    if (kind === 'where') {
      const person = m.people.find((p) => qt.includes(stem(norm(p))));
      const withLoc = top.find((x) => placeName(x));
      if (!withLoc) return { text: `I found “${m.title}” (${fmtDate(m.date)}), but no location was saved with it.`, sources: [m] };
      const verb = person && /\b(meet|met|rencontr)/.test(ql) ? `you met ${person}` : `“${withLoc.title}” happened`;
      return { text: `According to your saved memories, ${verb} at ${placeName(withLoc)} (${fmtDate(withLoc.date)}).`, sources: [withLoc] };
    }
    if (kind === 'when') return { text: `According to your saved memories, “${m.title}” was on ${fmtDate(m.date)}.`, sources: [m] };
    if (kind === 'who') {
      const ppl = [...new Set(top.flatMap((x) => x.people))];
      if (!ppl.length) return { text: `I found “${m.title}”, but no people were saved with it.`, sources: [m] };
      return { text: `In the matching memories you saved these people: ${ppl.join(', ')}.`, sources: top };
    }
    if (kind === 'count') return { text: `I found ${hits.length} memor${hits.length === 1 ? 'y' : 'ies'} that match your question.`, sources: top };
    const lines = top.map((x) => `• ${x.title} (${fmtDate(x.date)})${x.summary ? ' – ' + x.summary : x.description ? ' – ' + x.description.slice(0, 100) + (x.description.length > 100 ? '…' : '') : ''}`);
    return { text: 'Here is what your saved memories say:\n' + lines.join('\n'), sources: top };
  }
  // no specific keywords -> overview questions
  if (kind === 'who') {
    const count = {}; state.memories.forEach((x) => x.people.forEach((p) => (count[p] = (count[p] || 0) + 1)));
    const list = Object.entries(count).sort((a, b) => b[1] - a[1]).map(([p, n]) => `${p} (${n})`);
    return { text: list.length ? 'People in your memories: ' + list.join(', ') + '.' : "You haven't saved any people yet.", sources: [] };
  }
  if (kind === 'where') {
    const places = [...new Set(state.memories.map(placeName).filter(Boolean))];
    return { text: places.length ? 'Places in your memories: ' + places.join(', ') + '.' : "You haven't saved any places yet.", sources: [] };
  }
  const recent = state.memories.slice(0, 3);
  return { text: 'Your most recent memories:\n' + recent.map((x) => `• ${x.title} (${fmtDate(x.date)})`).join('\n'), sources: recent };
}

/* ============ 7. SCREENS ============ */
function memCard(m, i = 0) {
  const chips = [...m.people.slice(0, 2).map((p) => `<span class="chip person">${esc(p)}</span>`), ...m.tags.slice(0, 2).map((t) => `<span class="chip">#${esc(t)}</span>`)].join('');
  return `<article class="mcard" data-open="${esc(m.id)}" tabindex="0" style="animation-delay:${Math.min(i, 8) * 40}ms">
    ${m.photo ? `<img src="${esc(m.photo)}" alt="" loading="lazy">` : `<div class="ph">${catIcon(m.category)}</div>`}
    <div class="mc-body"><h3>${esc(m.title)}</h3>
      <p class="meta">${fmtDate(m.date)}${placeName(m) ? ' · ' + esc(placeName(m)) : ''}</p>
      <div class="chips">${chips}</div></div></article>`;
}
const emptyBox = (msg) => `<div class="empty"><span class="big">🌱</span>${esc(msg)}<br><button class="btn primary" data-go="add">Add a memory</button></div>`;

/* ----- Home ----- */
function renderHome() {
  const m = state.memories;
  $('#homeDate').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  $('#homeHello').textContent = `Hello, ${state.user.name.split(' ')[0]} 👋`;
  const people = new Set(m.flatMap((x) => x.people.map(norm)));
  const places = new Set(m.map((x) => placeName(x)).filter(Boolean).map(norm));
  $('#homeStats').innerHTML = `<div class="stat"><b>${m.length}</b><span>Memories</span></div><div class="stat"><b>${people.size}</b><span>People</span></div><div class="stat"><b>${places.size}</b><span>Places</span></div>`;
  $('#installBanner').hidden = !state.installEvt;

  const r = smartRecall();
  $('#homeRecall').innerHTML = r
    ? `<div class="recall"><span class="tag">${esc(r.label)}</span><h3>${esc(r.memory.title)}</h3><p>${fmtDate(r.memory.date)} · ${esc(r.text)}</p><button class="btn primary small" data-open="${esc(r.memory.id)}">Open memory</button></div>`
    : emptyBox('Your first memory will appear here.');

  const pairs = topPairs(3);
  $('#homeConnections').innerHTML = pairs.length
    ? pairs.map((p) => `<div class="conn" data-open="${esc(p.a.id)}"><div class="pair">${esc(p.a.title)} ↔ ${esc(p.b.title)}</div><div class="why">${esc(p.why.join(' · '))}</div></div>`).join('')
    : `<div class="empty">Connections appear when memories share people, places, tags or dates.</div>`;

  $('#homeRecent').innerHTML = m.length ? m.slice(0, 3).map(memCard).join('') : '';
}

/* ----- Memories list ----- */
function renderMemories() {
  const cats = ['All', ...Object.keys(CATS)];
  $('#memFilters').innerHTML = cats.map((c) => `<button class="chip action ${state.filterCat === c ? 'on' : ''}" data-cat="${esc(c)}">${c === 'All' ? 'All' : catIcon(c) + ' ' + esc(c)}</button>`).join('');
  const q = norm(state.query).trim();
  const list = state.memories.filter((m) => (state.filterCat === 'All' || m.category === state.filterCat) &&
    (!q || norm([m.title, m.description, m.people.join(' '), m.tags.join(' '), placeName(m), m.category].join(' ')).includes(q)));
  $('#memList').innerHTML = !state.memories.length ? emptyBox('No memories yet. Capture your first one!')
    : list.length ? list.map(memCard).join('') : '<div class="empty">No memory matches your search.</div>';
}
$('#memSearch').addEventListener('input', (e) => { state.query = e.target.value; renderMemories(); $('#memSearch').focus(); });
$('#memFilters').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) { state.filterCat = b.dataset.cat; renderMemories(); } });

/* ----- Timeline ----- */
function renderTimeline() {
  if (!state.memories.length) { $('#timelineBox').innerHTML = emptyBox('Your timeline is empty for now.'); $('#timelineBox').classList.remove('timeline'); return; }
  $('#timelineBox').classList.add('timeline');
  let html = '', last = '';
  state.memories.forEach((m, i) => {
    const key = parseDate(m.date).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (key !== last) { html += `<div class="tl-month">${esc(key)}</div>`; last = key; }
    html += `<div class="tl-item">${memCard(m, i)}</div>`;
  });
  $('#timelineBox').innerHTML = html;
}

/* ----- Add / edit form ----- */
$('#mfCat').innerHTML = Object.keys(CATS).map((c) => `<option value="${c}">${CATS[c]} ${c}</option>`).join('');
let pendingPhoto = null;

function resetForm(m = null) {
  $('#memForm').reset();
  $('#mfId').value = m ? m.id : '';
  $('#mfTitle').value = m ? m.title : '';
  $('#mfDesc').value = m ? m.description : '';
  $('#mfDate').value = m ? m.date : todayStr();
  $('#mfCat').value = m ? m.category : 'Other';
  $('#mfPeople').value = m ? m.people.join(', ') : '';
  $('#mfTags').value = m ? m.tags.join(', ') : '';
  $('#mfPlace').value = m && m.location ? m.location.name || '' : '';
  setCoords(m && m.location && m.location.lat != null ? m.location.lat : '', m && m.location && m.location.lng != null ? m.location.lng : '');
  setPhoto(m ? m.photo : null);
  $('#mfError').hidden = true;
  $('#mfSave').textContent = m ? 'Save changes' : 'Save memory';
  $('#mfSave').disabled = false;
}
function setCoords(lat, lng) {
  $('#mfLat').value = lat; $('#mfLng').value = lng;
  $('#geoStatus').textContent = lat !== '' ? `📌 Coordinates saved: ${(+lat).toFixed(4)}, ${(+lng).toFixed(4)}` : 'No coordinates saved. You can leave this empty.';
}
function setPhoto(dataUrl) {
  pendingPhoto = dataUrl || null;
  $('#photoPreview').hidden = !dataUrl;
  $('#btnPhotoPick').textContent = dataUrl ? 'Change photo' : 'Choose a photo';
  if (dataUrl) $('#photoImg').src = dataUrl;
}
function formError(msg) { const e = $('#mfError'); e.textContent = msg; e.hidden = !msg; if (msg) e.scrollIntoView({ block: 'center', behavior: 'smooth' }); }

$('#btnPhotoPick').addEventListener('click', () => $('#mfPhoto').click());
$('#btnPhotoRemove').addEventListener('click', () => { $('#mfPhoto').value = ''; setPhoto(null); });
$('#mfPhoto').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try { setPhoto(await resizeImage(f)); } catch (err) { toast(err.message, 'error'); }
});
$('#btnClearLoc').addEventListener('click', () => { $('#mfPlace').value = ''; setCoords('', ''); });
$('#btnGeo').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('Your browser cannot share its location.', 'error');
  const b = $('#btnGeo'); b.disabled = true; b.textContent = 'Locating…';
  navigator.geolocation.getCurrentPosition(
    (p) => { setCoords(p.coords.latitude, p.coords.longitude); if (!$('#mfPlace').value.trim()) $('#mfPlace').value = 'My location'; b.disabled = false; b.textContent = 'Use my location'; },
    (err) => { toast(err.code === 1 ? 'Location permission was denied. You can type a place name instead.' : 'Could not get your location.', 'error'); b.disabled = false; b.textContent = 'Use my location'; },
    { enableHighAccuracy: false, timeout: 10000 });
});
$('#btnFind').addEventListener('click', async () => {
  const q = $('#mfPlace').value.trim(); if (!q) return toast('Type a place name first.', 'error');
  const b = $('#btnFind'); b.disabled = true; b.textContent = 'Searching…';
  try {
    const res = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&q=' + encodeURIComponent(q), { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('search failed');
    const data = await res.json();
    if (!data.length) toast('No place found. Try a more precise name.', 'error');
    else { setCoords(+data[0].lat, +data[0].lon); toast('Place found and pinned.'); }
  } catch { toast('Could not search the map. Check your connection.', 'error'); }
  b.disabled = false; b.textContent = 'Find on map';
});
$('#btnSuggest').addEventListener('click', () => {
  const text = $('#mfTitle').value + '. ' + $('#mfDesc').value;
  if ($('#mfDesc').value.trim().length < 15) return toast('Write a short description first so I can suggest something.', 'error');
  const a = analyze(text);
  const merge = (id, extra) => { $(id).value = [...new Set([...splitList($(id).value), ...extra])].join(', '); };
  merge('#mfTags', a.tags); merge('#mfPeople', a.people);
  if ($('#mfCat').value === 'Other') $('#mfCat').value = a.category;
  if (!$('#mfPlace').value.trim() && a.places[0]) $('#mfPlace').value = a.places[0];
  toast('Suggestions added — please review them.');
});
$('#mfCancel').addEventListener('click', () => history.length > 1 ? history.back() : go('home'));

$('#memForm').addEventListener('submit', async (e) => {
  e.preventDefault(); formError('');
  const title = $('#mfTitle').value.trim(), date = $('#mfDate').value;
  if (!title) return formError('Please give your memory a title.');
  if (!date) return formError('Please choose a date.');
  const btn = $('#mfSave'); btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const id = $('#mfId').value;
    const old = id ? state.memories.find((x) => x.id === id) : null;
    const lat = $('#mfLat').value, lng = $('#mfLng').value, pname = $('#mfPlace').value.trim();
    const location = pname || lat !== '' ? { name: pname, lat: lat !== '' ? +lat : null, lng: lng !== '' ? +lng : null } : null;
    const description = $('#mfDesc').value.trim();
    const m = {
      id: old ? old.id : uid(), userId: state.user.id, title, description, date, category: $('#mfCat').value,
      people: splitList($('#mfPeople').value), tags: splitList($('#mfTags').value).map((t) => t.replace(/^#/, '')),
      location, photo: pendingPhoto, summary: old && old.description === description ? old.summary || '' : '',
      createdAt: old ? old.createdAt : Date.now(), updatedAt: Date.now(),
    };
    await DB.put('memories', m);
    await loadMemories();
    toast(old ? 'Memory updated ✓' : 'Memory saved ✓');
    go('memories');
  } catch (err) {
    formError('Could not save: ' + (err && err.name === 'QuotaExceededError' ? 'your device storage is full.' : 'please try again.'));
    btn.disabled = false; btn.textContent = $('#mfId').value ? 'Save changes' : 'Save memory';
  }
});

/* ----- Detail sheet ----- */
function openDetail(id) {
  const m = state.memories.find((x) => x.id === id); if (!m) return;
  const rel = connections(m, state.memories).slice(0, 4);
  $('#sheetBody').innerHTML = `
    ${m.photo ? `<img class="d-photo" src="${esc(m.photo)}" alt="Photo for ${esc(m.title)}">` : ''}
    <h2 class="d-title">${esc(m.title)}</h2>
    <p class="meta">${catIcon(m.category)} ${esc(m.category)} · ${fmtDate(m.date)}</p>
    ${m.description ? `<p class="d-desc">${esc(m.description)}</p>` : ''}
    ${m.summary ? `<div class="d-box"><h4>✨ Summary</h4>${esc(m.summary)}</div>`
      : m.description.length > 60 ? `<button class="btn small" id="dSummarize">✨ Summarize</button>` : ''}
    ${m.people.length ? `<div class="d-box"><h4>People</h4><div class="chips">${m.people.map((p) => `<span class="chip person">${esc(p)}</span>`).join('')}</div></div>` : ''}
    ${m.tags.length ? `<div class="d-box"><h4>Tags</h4><div class="chips">${m.tags.map((t) => `<span class="chip">#${esc(t)}</span>`).join('')}</div></div>` : ''}
    ${m.location ? `<div class="d-box"><h4>Location</h4><span class="chip place">📍 ${esc(m.location.name || 'Pinned location')}</span>
      ${m.location.lat != null ? `<button class="btn small" id="dShowMap" style="margin-left:6px">Show on map</button>` : ''}</div>` : ''}
    ${rel.length ? `<div class="d-box"><h4>Connected memories</h4>${rel.map((r) => `<button class="d-rel" data-open="${esc(r.memory.id)}">${esc(r.memory.title)}<small>${esc(r.why.join(' · '))}</small></button>`).join('')}</div>` : ''}
    <div class="d-actions"><button class="btn" id="dEdit">Edit</button><button class="btn danger" id="dDelete">Delete</button></div>`;
  $('#sheet').hidden = false;
  const on = (sel, fn) => { const el = $(sel, $('#sheetBody')); if (el) el.addEventListener('click', fn); };
  on('#dEdit', () => { closeSheet(); resetForm(m); go('add', { keepForm: true }); });
  on('#dDelete', async () => {
    if (!confirm('Delete this memory? This cannot be undone.')) return;
    try { await DB.del('memories', m.id); await loadMemories(); closeSheet(); toast('Memory deleted'); go(state.view === 'add' ? 'memories' : state.view, { push: false }); }
    catch { toast('Could not delete. Please try again.', 'error'); }
  });
  on('#dSummarize', async () => {
    try { m.summary = analyze(m.description).summary; await DB.put('memories', m); openDetail(m.id); }
    catch { toast('Could not save the summary.', 'error'); }
  });
  on('#dShowMap', () => { closeSheet(); state.focusId = m.id; go('map'); });
}
function closeSheet() { $('#sheet').hidden = true; }

/* ----- Map (Leaflet, loaded only when needed) ----- */
let leafletPromise = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve();
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
    const js = document.createElement('script'); js.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    js.onload = resolve; js.onerror = () => { leafletPromise = null; reject(new Error('map library failed to load')); };
    document.head.append(css, js);
  });
  return leafletPromise;
}
async function renderMap() {
  const located = state.memories.filter((m) => m.location && m.location.lat != null);
  const msg = $('#mapMsg'), mapEl = $('#map');
  $('#mapNote').textContent = `${located.length} of ${state.memories.length} memories have a location.`;
  if (!located.length) {
    mapEl.hidden = true; msg.hidden = false;
    msg.innerHTML = `<span class="big">🗺️</span>No memory has coordinates yet.<br>When you add a memory, use “Find on map” or “Use my location”. Location is always optional.<br><button class="btn primary" data-go="add">Add a memory</button>`;
    return;
  }
  mapEl.hidden = false; msg.hidden = true;
  try { await loadLeaflet(); } catch {
    mapEl.hidden = true; msg.hidden = false;
    msg.innerHTML = `<span class="big">📡</span>The map needs an internet connection the first time. Your memories are still available in the other tabs.`;
    return;
  }
  if (!state.map) {
    state.map = L.map('map', { zoomControl: true }).setView([20, 0], 2);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(state.map);
    state.markers = L.layerGroup().addTo(state.map);
    $('#map').addEventListener('click', (e) => { const b = e.target.closest('[data-pop]'); if (b) openDetail(b.dataset.pop); });
  }
  state.markers.clearLayers();
  const pts = [];
  located.forEach((m) => {
    const pt = [m.location.lat, m.location.lng]; pts.push(pt);
    L.circleMarker(pt, { radius: 10, color: '#5b3fb5', weight: 3, fillColor: '#b9a4f5', fillOpacity: 0.9 })
      .bindPopup(`<div class="pop"><b>${esc(m.title)}</b>${fmtDate(m.date)}<br><button data-pop="${esc(m.id)}">Open</button></div>`).addTo(state.markers);
  });
  setTimeout(() => {
    state.map.invalidateSize();
    const focus = located.find((m) => m.id === state.focusId); state.focusId = null;
    if (focus) state.map.setView([focus.location.lat, focus.location.lng], 14);
    else if (pts.length === 1) state.map.setView(pts[0], 13);
    else state.map.fitBounds(pts, { padding: [40, 40] });
  }, 60);
}

/* ----- Assistant ----- */
function renderAssistant() {
  if (!state.chat.length) state.chat.push({ role: 'ai', text: `Hi ${state.user.name.split(' ')[0]}! Ask me anything about your saved memories. For example: “Where did I meet Sarah?”`, sources: [] });
  $('#chat').innerHTML = state.chat.map((c) => c.typing ? `<div class="bubble ai"><span class="dots"><span></span><span></span><span></span></span></div>`
    : `<div class="bubble ${c.role}">${esc(c.text)}${c.sources && c.sources.length ? `<div class="srcs">${c.sources.map((s) => `<button class="src" data-open="${esc(s.id)}">📖 ${esc(s.title)}</button>`).join('')}</div>` : ''}</div>`).join('');
  $('#chat').lastElementChild.scrollIntoView({ block: 'end' });
}
function ask$(q) {
  q = q.trim(); if (!q) return;
  if (state.view !== 'assistant') go('assistant');
  state.chat.push({ role: 'user', text: q }, { role: 'ai', typing: true });
  renderAssistant();
  setTimeout(() => {
    state.chat = state.chat.filter((c) => !c.typing);
    let res;
    try { res = answerQuestion(q); } catch { res = { text: 'Sorry, something went wrong while searching your memories.', sources: [] }; }
    state.chat.push({ role: 'ai', ...res });
    renderAssistant();
  }, 450);
}
$('#askForm').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#askInput').value; $('#askInput').value = ''; ask$(v); });

/* ----- Settings ----- */
async function renderSettings() {
  $('#setName').textContent = state.user.name; $('#setEmail').textContent = state.user.email;
  $('#setAvatar').textContent = state.user.name.trim().charAt(0).toUpperCase();
  $('#setInstall').hidden = !state.installEvt;
  try {
    if (navigator.storage && navigator.storage.estimate) { const { usage } = await navigator.storage.estimate(); $('#setStorage').textContent = (usage / 1048576).toFixed(1) + ' MB used'; }
    else $('#setStorage').textContent = 'on this device';
  } catch { $('#setStorage').textContent = 'on this device'; }
}
$('#setExport').addEventListener('click', () => {
  const data = { app: 'MemoriMap', exportedAt: new Date().toISOString(), user: { name: state.user.name, email: state.user.email }, memories: state.memories };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = `memorimap-export-${todayStr()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('Export downloaded');
});
$('#setDeleteMem').addEventListener('click', async () => {
  if (!state.memories.length) return toast('You have no memories to delete.');
  if (!confirm(`Delete all ${state.memories.length} memories? This cannot be undone.`)) return;
  try { for (const m of state.memories) await DB.del('memories', m.id); await loadMemories(); toast('All memories deleted'); renderSettings(); }
  catch { toast('Could not delete everything. Please try again.', 'error'); }
});
function logout() { localStorage.removeItem('mm_session'); state.user = null; state.memories = []; state.chat = []; showScreen('auth'); setAuthMode('login'); }
$('#setLogout').addEventListener('click', logout);
$('#setDeleteAcc').addEventListener('click', async () => {
  if (!confirm('Delete your account and ALL its memories from this device? This cannot be undone.')) return;
  try { for (const m of state.memories) await DB.del('memories', m.id); await DB.del('users', state.user.id); toast('Account deleted'); logout(); }
  catch { toast('Could not delete the account. Please try again.', 'error'); }
});
async function install() {
  if (!state.installEvt) return;
  state.installEvt.prompt();
  const { outcome } = await state.installEvt.userChoice;
  if (outcome === 'accepted') { state.installEvt = null; $('#installBanner').hidden = true; $('#setInstall').hidden = true; }
}
$('#installBtn').addEventListener('click', install);
$('#setInstall').addEventListener('click', install);
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); state.installEvt = e; if (state.user && state.view === 'home') $('#installBanner').hidden = false; });
window.addEventListener('appinstalled', () => { state.installEvt = null; $('#installBanner').hidden = true; toast('MemoriMap installed 🎉'); });

/* ----- Onboarding & auth ----- */
let obIndex = 0;
function setOnboarding(i) {
  obIndex = i;
  $$('.ob-slide').forEach((s, n) => s.classList.toggle('active', n === i));
  $$('#obDots i').forEach((d, n) => d.classList.toggle('on', n === i));
  $('#obNext').textContent = i === 2 ? 'Get started' : 'Next';
}
function finishOnboarding() { localStorage.setItem('mm_onboarded', '1'); showScreen('auth'); }
$('#obNext').addEventListener('click', () => (obIndex < 2 ? setOnboarding(obIndex + 1) : finishOnboarding()));
$('#obSkip').addEventListener('click', finishOnboarding);

let authMode = 'login';
function setAuthMode(mode) {
  authMode = mode;
  $$('[data-auth]').forEach((b) => b.classList.toggle('active', b.dataset.auth === mode));
  $('#nameField').hidden = mode !== 'signup';
  $('#authTitle').textContent = mode === 'signup' ? 'Create your account' : 'Welcome back';
  $('#authSub').textContent = mode === 'signup' ? 'It takes less than a minute.' : 'Log in to see your memories.';
  $('#authSubmit').textContent = mode === 'signup' ? 'Create account' : 'Log in';
  $('#authPass').autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
  $('#authError').hidden = true;
}
$$('[data-auth]').forEach((b) => b.addEventListener('click', () => setAuthMode(b.dataset.auth)));
$('#authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#authError'); err.hidden = true;
  const btn = $('#authSubmit'), label = btn.textContent; btn.disabled = true; btn.textContent = 'Please wait…';
  try {
    const email = $('#authEmail').value.trim().toLowerCase(), pass = $('#authPass').value;
    const user = authMode === 'signup' ? await signUp($('#authName').value, email, pass) : await logIn(email, pass);
    $('#authForm').reset();
    await enterApp(user, new URLSearchParams(location.search).get('action') === 'add' ? 'add' : 'home');
  } catch (ex) { err.textContent = ex.message || 'Something went wrong. Please try again.'; err.hidden = false; }
  btn.disabled = false; btn.textContent = label;
});

/* ============ 8. START-UP ============ */
async function boot() {
  try {
    await DB.open();
    const sid = localStorage.getItem('mm_session');
    if (sid) {
      const user = await DB.get('users', sid);
      if (user) return enterApp(user, new URLSearchParams(location.search).get('action') === 'add' ? 'add' : 'home');
    }
    if (localStorage.getItem('mm_onboarded')) { showScreen('auth'); setAuthMode('login'); } else showScreen('onboarding');
  } catch (err) {
    $('#screen-loading').innerHTML = `<div class="logo-blob">⚠️</div><p style="text-align:center;max-width:300px">MemoriMap could not open its storage.<br><span class="muted">${esc(err.message || '')}<br>Private/incognito windows can block it. Try a normal window.</span></p>`;
  }
}
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
boot();
