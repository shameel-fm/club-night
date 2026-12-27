// Self-check for data.js. Run: node check.cjs
const assert = require('assert');
global.window = {};
require('./data.js');
const D = window.CLUB, partners = new Set(), opponents = {}, everyone = new Set();
const pair = (a, b) => [a, b].sort().join('|');
const drawn = D.sessions.filter(s => !s.off);

for (const s of drawn) {
  const players = [...s.joined, ...s.multi, ...s.guests];
  assert.strictEqual(new Set(players).size, players.length, s.name + ': duplicate name');
  assert(players.length <= D.capacity);
  players.forEach(p => everyone.add(p));
  const courts = Math.min(6, Math.floor(players.length / 4)), sat = Object.fromEntries(players.map(p => [p, 0]));
  assert.strictEqual(s.rounds.length, 4);
  s.rounds.forEach((r, i) => {
    assert.strictEqual(r.courts.length, courts, s.name + ' court count');
    const seen = [...r.courts.flat(2), ...r.subs];
    assert.deepStrictEqual(seen.slice().sort(), players.slice().sort(), `${s.name} ${s.times[i]}: everyone exactly once`);
    r.subs.forEach(p => sat[p]++);
    for (const [a, b] of r.courts) {
      for (const t of [a, b]) { const key = pair(...t); assert(!partners.has(key), 'repeat partners ' + key); partners.add(key); }
      for (const x of a) for (const y of b) opponents[pair(x, y)] = (opponents[pair(x, y)] || 0) + 1;
    }
  });
  const n = Object.values(sat);
  assert(Math.max(...n) - Math.min(...n) <= 1, s.name + ' sit-outs differ by more than one');
  console.log(`${s.name}: ${players.length} players, ${courts} courts, ${s.rounds[0].subs.length} subs a round, sit-outs ${Math.min(...n)}-${Math.max(...n)}`);
}
const [s7, s8] = drawn;
assert.strictEqual(s7.joined.length + s7.multi.length, 31);
assert.strictEqual([...s8.joined, ...s8.multi, ...s8.guests].length, 30);
assert.deepStrictEqual(s7.rounds.map(r => r.courts.flat(2).includes('Sam')), [true, true, false, true]);
assert(s7.rounds[2].subs.includes('Sam'));
assert(![...s8.joined, ...s8.multi].includes('Sam'));
assert.strictEqual(s7.guests.length, 0);
// anyone in both sessions is Joined in exactly one of them
for (const p of [...s7.joined, ...s7.multi]) if ([...s8.joined, ...s8.multi].includes(p))
  assert.strictEqual([s7, s8].filter(s => s.joined.includes(p)).length, 1, p);
for (const p of D.spare) assert(!everyone.has(p));
// the signup sheet (signup.js): every prototype state, then the taps
const vm = require('vm'), fs = require('fs');
function sheet(state) {
  const ctx = vm.createContext({ window: { CLUB: D }, URLSearchParams, location: { search: '?state=' + state },
    document: { addEventListener() {}, documentElement: { classList: { add() {} } } } });
  for (const f of ['common.js', 'signup.js']) vm.runInContext(fs.readFileSync(__dirname + '/' + f, 'utf8'), ctx);
  const run = code => JSON.parse(vm.runInContext(`JSON.stringify(${code}) || "null"`, ctx));
  return { run, r: id => run(`roster('${id}')`), book: id => run(`book('${id}')`), cancel: id => run(`cancel('${id}')`),
    waits: id => run(`joinWaits('${id}')`) };
}
const names = r => [...r.joined, ...r.guests, ...r.multi];
const sound = (t, what) => { for (const id of ['7', '8']) {
  const r = t.r(id), all = [...names(r), ...r.waitlist];
  assert.strictEqual(new Set(all).size, all.length, `${what} ${id}: duplicate`);
  assert(r.count <= 32 && r.count === names(r).length, `${what} ${id}: count`);
} };
const counts = t => [t.r('7').count, t.r('8').count];
const sameAsDraw = (t, s) => assert.deepStrictEqual(names(t.r(s.id)).sort(), [...s.joined, ...s.multi, ...s.guests].sort(), 'not the draw: ' + s.id);
for (const [state, want] of Object.entries({ notopen: [0, 0], open: [30, 30], joined7: [31, 30], joinedboth: [31, 31], full: [31, 32], closed: [31, 30] })) {
  const t = sheet(state); assert.deepStrictEqual(counts(t), want, state); sound(t, state);
}
for (const state of ['joined7', 'closed']) drawn.forEach(s => sameAsDraw(sheet(state), s));
let t = sheet('joinedboth');
assert(t.r('7').joined.at(-1) === 'Sam' && t.r('8').multi.at(-1) === 'Sam');
assert(t.cancel('7').includes('now Joined for 8pm'));              // cancel the first, the other moves up
assert(t.r('8').joined.at(-1) === 'Sam' && !names(t.r('7')).includes('Sam')); sound(t, 'cancel first');
t = sheet('open'); t.book('7'); assert(t.book('8').includes('in for now for 8pm, number 31')); assert(t.r('8').multi.includes('Sam')); sound(t, '7 then 8');
t = sheet('open'); t.book('8'); t.book('7'); assert(t.r('8').joined.includes('Sam') && t.r('7').multi.includes('Sam')); sound(t, '8 then 7');
assert.strictEqual(sheet('joinedboth').run("standing('7')").note, 'You’re number 28');
t = sheet('changed');                                              // a drop-out: still everyone once, nobody who left
assert.strictEqual(t.run('changes').length, 2);
t.run("sess('7').rounds").forEach((r, i) => {
  const seen = [...r.courts.flat(2), ...r.subs];
  assert.strictEqual(new Set(seen).size, i ? 30 : 31); assert.strictEqual(seen.includes('Wiremu'), !i); assert.strictEqual(seen.length, i ? 30 : 31);
});
for (const n of ['changed', 'offline', 'off']) assert.strictEqual(sheet(n).run('S.state'), 'ready');
t = sheet('full');                                                 // full 8pm as an extra: Sam waits
assert.deepStrictEqual(t.r('8').waitlist, ['Aroha', 'Sam']);
t.cancel('8'); assert(t.waits('8')); assert(t.book('8').includes('number 2'));
t.cancel('7');                                                     // now 8pm is Sam's first: in, and Leilani drops off
assert(t.r('8').joined.includes('Sam')); assert.deepStrictEqual(t.r('8').waitlist, ['Leilani', 'Aroha']); sound(t, 'full, cancel 7');
t = sheet('full'); t.cancel('8'); t.cancel('7'); assert(!t.waits('8')); t.book('8');   // full 8pm as a first session: Join, not waitlist
assert(t.r('8').joined.includes('Sam') && t.r('8').count === 32); sound(t, 'full, first');
for (const [old, now] of Object.entries({ fornow: 'joinedboth', waitlisted: 'full', notready: 'closed', '': 'ready' }))
  assert.strictEqual(sheet(old).run('S.state'), now);

console.log(`${everyone.size} people, ${partners.size} partnerships with no repeat, ${Object.values(opponents).filter(v => v > 1).length} opponent pairs met twice or more. All checks passed.`);
