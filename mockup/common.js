// Data helpers, prototype states, clicks and the print sheet. index.html supplies page(), which fills #app.
const D = window.CLUB, ME = D.me;
const Q = new URLSearchParams(location.search);
const S = {
  state: Q.get('state') || 'ready',           // ready | fornow | waitlisted | notready
  time: Q.get('time') || '19:10',             // the pretend "now" on the night
  view: Q.get('view') || 'draw',              // draw | me | regos
  session: Q.get('session') || (['fornow', 'waitlisted'].includes(Q.get('state')) ? '8' : '7'),
  rounds: {}                                  // round picked per session
};
if (Q.has('round')) S.rounds[S.session] = +Q.get('round');
if (Q.has('embed')) document.documentElement.classList.add('embed');

const sess = id => D.sessions.find(s => s.id === id);
const mins = t => { const [h, m] = t.split(':').map(Number); return (h < 12 ? h + 12 : h) * 60 + m; };

function people(id) {
  const s = sess(id);
  if (s.off) return null;
  let joined = s.joined.slice(), multi = s.multi.slice(), waitlist = [];
  const guests = s.guests.slice();
  if (S.state === 'waitlisted' && id === '8') {   // Sam's extra session is full
    joined = joined.concat(D.spare);
    waitlist = ['Aroha', ME];
  }
  if (S.state === 'fornow' && id === '8') multi.push(ME);
  return { joined, multi, guests, waitlist, count: joined.length + multi.length + guests.length };
}
const drawn = id => S.state === 'ready' && !sess(id).off;

// index.html replaces these two.
function satOut(r) { return `<strong>Sitting out</strong><br>You’re substitute ${r.sub}`; }
function setState(state) {
  S.state = state;
  S.session = ['fornow', 'waitlisted'].includes(state) ? '8' : '7';
}

// Sam's four rounds in a session, or null if Sam isn't drawn in it.
function myRounds(id) {
  if (!drawn(id)) return null;
  const s = sess(id);
  const out = s.rounds.map((r, i) => {
    const sub = r.subs.indexOf(ME);
    if (sub > -1) return { i, time: s.times[i], sub: sub + 1 };
    const c = r.courts.findIndex(c => c.flat().includes(ME));
    if (c < 0) return null;
    const mine = r.courts[c].findIndex(p => p.includes(ME));
    return { i, time: s.times[i], court: c + 1, partner: r.courts[c][mine].find(n => n !== ME), against: r.courts[c][1 - mine] };
  });
  return out.every(Boolean) ? out : null;
}
// "Where am I next?" Fixed to the pretend time; browsing the draw never changes it.
function nextUp() {
  const mine = myRounds('7');
  if (!mine) return null;
  const rest = mine.filter(r => mins(r.time) > mins(S.time));
  if (!rest.length) return { done: true, mine };
  return { ...rest[0], then: rest.find(r => r.court && r !== rest[0]), mine };
}
const roundOf = id => S.rounds[id] ?? (id === '7' ? (nextUp()?.i ?? 0) : 0);

// Messages for the three states with no draw yet.
const STATUS = {
  fornow: { title: 'You’re in for now', text: 'Your 8pm spot is confirmed at 5:30pm. You’re in for 7pm.' },
  waitlisted: { title: 'You’re waitlisted', text: 'Number 2 in line for 8pm. All 32 spots are taken. You’re in for 7pm.' },
  notready: { title: 'Draw not ready', text: 'Booking has closed and courts are being drawn. You’re in for 7pm.' }
};

const you = n => n === ME ? `<b class="me">${n}<span class="sr"> (you)</span></b>` : n;
const team = p => p.map(you).join(' &amp; ');
const btn = (key, val, on, inner, cls = '') =>
  `<button type="button" class="${cls}" data-set="${key}=${val}" data-k="${key}-${val}" aria-pressed="${on}">${inner}</button>`;

const countText = id => { const p = people(id); return p ? `${p.count} players` : 'Stay on'; };
const sessionBtns = () => `<div class="sessions" role="group" aria-label="Session">${D.sessions.map(s =>
  btn('session', s.id, S.session === s.id,
    `<strong>${s.name}</strong><span>${s.off ? 'Off' : people(s.id).count + ' in'}</span>`, 's' + s.id)).join('')}</div>`;
const viewBtns = () => `<div class="views" role="group" aria-label="Show">${[['draw', 'Draw'], ['me', 'Me'], ['regos', 'Regos']]
  .map(([v, l]) => btn('view', v, S.view === v, l)).join('')}</div>`;
const roundBtns = id => `<div class="rounds" role="group" aria-label="Round">${sess(id).times.map((t, i) =>
  btn('round', id + '.' + i, roundOf(id) === i, t)).join('')}</div>`;

const offCard = id => `<div class="note"><h3>Stay on and play</h3><p>Courts are open until 10pm.</p></div>`;
const waitCard = () => `<div class="note"><h3>${S.state === 'notready' ? 'No courts yet' : 'Courts are drawn at 5:30pm'}</h3><p>${S.state === 'notready' ? 'It’s on its way. Check back in a few minutes.' : 'Your court and partner will show here.'}</p></div>`;

function meHTML(id) {
  if (sess(id).off) return offCard(id);
  const mine = myRounds(id);
  if (mine) return `<ol class="mine">${mine.map(r => `<li class="${r.sub ? 'sit' : ''}"><span class="t">${r.time}</span>${r.sub
    ? `<span>${satOut(r)}</span>`
    : `<span><strong>Court ${r.court}</strong> with ${r.partner}<br>against ${team(r.against)}</span>`}</li>`).join('')}</ol>`;
  const p = people(id), n = sess(id).name;
  const text = p.waitlist.includes(ME) ? `You’re number ${p.waitlist.indexOf(ME) + 1} on the ${n} waitlist.`
    : p.multi.includes(ME) && S.state === 'fornow' ? `You’re in for now for ${n}, confirmed at 5:30pm.`
    : p.joined.includes(ME) ? `You’re in for ${n}.${S.state === 'ready' ? '' : ' Your games show here once the draw is out.'}`
    : `You’re not booked for ${n}.`;
  return `<div class="note"><p>${text}</p></div>`;
}
function regosHTML(id) {
  if (sess(id).off) return offCard(id);
  const p = people(id);
  const group = (title, list, tag = '') => list.length ? `<section class="group"><h3>${title} <span>${list.length}</span></h3><ol>${
    list.map(n => `<li>${you(n)}${tag}</li>`).join('')}</ol></section>` : '';
  return `<div class="regos"><p class="total">${p.count} of ${D.capacity} spots taken</p>${
    group('Joined', p.joined)}${group('Added from multi', p.multi)}${group('Guests', p.guests, ' <em>guest</em>')}${group('Waitlist', p.waitlist)}</div>`;
}

// A4, black and white, one session per page. Always shows the whole draw, whatever is on screen.
function printHTML() {
  const head = s => `<header><img src="logo.svg" alt=""><div><h2>Club Night ${s}</h2><p>${D.night}</p></div></header>`;
  if (S.state !== 'ready') return `<article class="sheet">${head('')}<p>The draw isn’t ready yet.</p></article>`;
  return D.sessions.filter(s => !s.off).map(s => `<article class="sheet">${head(s.name)}
    <table><thead><tr><th>Court</th>${s.times.map(t => `<th>${t}</th>`).join('')}</tr></thead>
    <tbody>${s.rounds[0].courts.map((_, c) => `<tr><th>${c + 1}</th>${s.rounds.map(r =>
      `<td>${team(r.courts[c][0])}<i>v</i>${team(r.courts[c][1])}</td>`).join('')}</tr>`).join('')}
    <tr><th>Subs</th>${s.rounds.map(r => `<td><ol>${r.subs.map(n => `<li>${you(n)}</li>`).join('')}</ol></td>`).join('')}</tr></tbody></table></article>`).join('');
}

function draw() {
  const k = document.activeElement?.dataset?.k;
  page();
  document.getElementById('print').innerHTML = printHTML();
  if (k) document.querySelector(`[data-k="${k}"]`)?.focus({ preventScroll: true });
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-set]');
  if (!b) return;
  const [key, val] = b.dataset.set.split('=');
  if (key === 'round') { const [id, i] = val.split('.'); S.rounds[id] = +i; }
  else S[key] = val;
  draw();
});
document.addEventListener('DOMContentLoaded', () => {
  const opt = (list, cur) => list.map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`).join('');
  document.body.insertAdjacentHTML('afterbegin', `<aside class="proto" aria-label="Prototype controls">
    <label>Preview <select id="p-state">${opt(window.PROTO_STATES || [['ready', 'Draw ready'], ['fornow', 'In for now'], ['waitlisted', 'Waitlisted'], ['notready', 'Draw not ready']], S.state)}</select></label>
    <label>Time <select id="p-time">${opt([['18:50', '6:50pm'], ['19:10', '7:10pm'], ['19:20', '7:20pm (sub next)'], ['20:00', '8:00pm (all played)']], S.time)}</select></label>
  </aside>`);
  document.getElementById('p-state').onchange = e => {
    setState(e.target.value);
    draw();
  };
  document.getElementById('p-time').onchange = e => { S.time = e.target.value; S.rounds = {}; draw(); };
  draw();
});
