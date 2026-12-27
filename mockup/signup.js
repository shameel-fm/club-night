// The signup sheet's booking rules (design section 5). No page code here, so check.cjs can run it.
// Sam's bookings are an ordered list; lists, counts and labels are all worked out from it.
const PRESET = { notopen: [], open: [], joined7: ['7'], joinedboth: ['7', '8'], full: ['7', '8'], closed: ['7'] };
S.state = { fornow: 'joinedboth', waitlisted: 'full', notready: 'closed' }[S.state] || S.state; // old links
PRESET.joinfail = [];                                  // the first Join doesn't save
const NOTICES = ['changed', 'offline', 'off'];          // the draw is out, plus something to say
const DROPPED = 'Wiremu', FULL_DRAW = sess('7').rounds, FULL_LIST = sess('7').joined;
let mine;

// A player leaves from round `from`: substitute 1 takes the seat and the others move up.
function dropOut(rounds, name, from) {
  const changes = [];
  const out = rounds.map((r, i) => {
    if (i < from) return r;
    const c = r.courts.findIndex(c => c.flat().includes(name));
    if (c < 0) return { ...r, subs: r.subs.filter(n => n !== name) };
    changes.push({ i, court: c + 1, name: r.subs[0] });
    return { subs: r.subs.slice(1), courts: r.courts.map(c => c.map(t => t.map(n => n === name ? r.subs[0] : n))) };
  });
  return { rounds: out, changes };
}
let changes = [];

function start(preset) {
  S.preset = preset;
  S.notice = NOTICES.includes(preset) ? preset : null;
  S.state = S.notice || !(preset in PRESET) ? 'ready' : preset;
  S.failNext = preset === 'joinfail';
  S.asking = S.busy = S.failed = null;
  mine = (PRESET[S.state] || []).slice();
  const cut = S.notice === 'changed' ? dropOut(FULL_DRAW, DROPPED, 1) : { rounds: FULL_DRAW, changes: [] };
  changes = cut.changes;
  sess('7').rounds = cut.rounds;
  sess('7').joined = changes.length ? FULL_LIST.filter(n => n !== DROPPED) : FULL_LIST;
}
start(S.state);

function setState(state) {
  S.session = '7';
  S.rounds = {};
  start(state);
}

// Tier 1 is Joined members and guests, then Added from multi in booking order. The top 32 play.
function roster(id, booked = mine) {
  if (S.state === 'notopen') return { joined: [], multi: [], guests: [], waitlist: [], count: 0 };
  const s = sess(id), others = n => n !== ME, full = S.state === 'full' && id === '8';
  const joined = s.joined.filter(others).concat(full ? D.spare : []);
  const guests = s.guests.slice();
  const extras = s.multi.filter(others).concat(full ? ['Aroha'] : []);
  // shortcut: a first session never gets waitlisted here (tier 1 is well under 32), so the
  // "waitlisted first session hands over to the next one" rule is left to the real booking function.
  if (booked[0] === id) joined.push(ME);
  else if (booked.includes(id)) extras.push(ME);
  const room = D.capacity - joined.length - guests.length;
  const multi = extras.slice(0, room), waitlist = extras.slice(room);
  return { joined, multi, guests, waitlist, count: joined.length + multi.length + guests.length };
}

const joinWaits = id => roster(id, [...mine, id]).waitlist.includes(ME);

// Where Sam stands in one session: null if not booked.
function standing(id) {
  if (!mine.includes(id)) return null;
  const r = roster(id), w = r.waitlist.indexOf(ME);
  if (w > -1) return { kind: 'wait', word: 'Waitlisted', note: `Number ${w + 1} in line`, place: w + 1 };
  const number = [...r.joined, ...r.guests, ...r.multi].indexOf(ME) + 1; // as listed on screen
  if (r.multi.includes(ME) && S.state !== 'closed') return { kind: 'fornow', word: 'In for now', note: `Number ${number}. Confirmed 5:30pm`, number };
  return { kind: 'in', word: 'Joined', note: `You’re number ${number}`, number };
}

// The big box at the top: "am I in?"
function headline() {
  if (S.state === 'notopen') return ['Booking opens Tuesday 9pm', 'Names show here as players join.'];
  const booked = D.sessions.filter(s => mine.includes(s.id));
  const inFor = booked.filter(s => standing(s.id).kind !== 'wait');
  if (S.state === 'closed') return ['Booking has closed', `${inFor.length ? `You’re in for ${inFor[0].name}. ` : ''}Courts are being drawn.`];
  if (!booked.length) return ['Booking is open', 'Closes Wednesday 5:30pm.'];
  const lead = inFor.find(s => standing(s.id).kind === 'in') || inFor[0] || booked[0];
  const rest = booked.filter(s => s !== lead).map(s => {
    const me = standing(s.id);
    return me.kind === 'wait' ? `Waitlisted for ${s.name}, number ${me.place} in line.`
      : me.kind === 'fornow' ? `In for now for ${s.name}, confirmed at 5:30pm.` : `In for ${s.name} too.`;
  });
  return [`You’re ${inFor.length ? 'in' : 'waitlisted'} for ${lead.name}`, rest.join(' ') || 'Booking closes Wednesday 5:30pm.'];
}

// book() and cancel() return what to announce.
function book(id) {
  if (!mine.includes(id)) mine.push(id);
  const n = sess(id).name, me = standing(id);
  return me.kind === 'wait' ? `You’re on the ${n} waitlist, number ${me.place} in line.`
    : me.kind === 'fornow' ? `You’re in for now for ${n}, number ${me.number}. Confirmed at 5:30pm.`
    : `You joined ${n}. You’re number ${me.number}.`;
}
function cancel(id) {
  const before = mine.filter(x => x !== id).map(x => [x, standing(x).kind]);
  mine = mine.filter(x => x !== id);
  const moved = before.filter(([x, kind]) => kind !== 'in' && standing(x).kind === 'in').map(([x]) => ` You’re now Joined for ${sess(x).name}.`);
  return `You cancelled ${sess(id).name}.${moved.join('')}`;
}
