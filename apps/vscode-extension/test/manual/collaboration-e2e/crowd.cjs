'use strict';
// Everyone touching the table at the same moment, in no order (#1177): each
// person does random things with random pauses; when they stop, every page has
// to show the same table. A failure prints the seed: CROWD_SEED=<n> repeats
// the same choices (not the same milliseconds).

const SEED = Number(process.env.CROWD_SEED) || Date.now() % 100000;
/** Every table that ended up different: the run goes on, to find them all. */
const failures = [];
/** A small repeatable generator (mulberry32): one per person. */
function randomFrom(seed) {
  let at = seed >>> 0;
  return () => {
    at = (at + 0x6D2B79F5) >>> 0;
    let mixed = Math.imul(at ^ (at >>> 15), at | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** One person: `count` of the `actions` ({ name: (page, random) => ... }), 0 to 400 ms apart. */
async function wander(name, page, actions, count, seed) {
  const random = randomFrom(seed);
  const did = [];
  for (let index = 0; index < count; index += 1) {
    const [action, run] = Object.entries(actions)[Math.floor(random() * Object.keys(actions).length)];
    // A button that is not on the table at this moment is not an error: somebody else just changed it.
    const missed = await run(page, random).then(() => '', (error) => ' (' + String(error.message).split('\n')[0].slice(0, 60) + ')');
    did.push(action + missed);
    await page.waitForTimeout(Math.floor(random() * 400));
  }
  return `${name}: ${did.join(', ')}`;
}

/** Every page reads the same, and goes on doing so for two seconds. */
async function settled(people, read) {
  const since = Date.now();
  let same = 0; let values = {};
  while (Date.now() - since < 60000) {
    values = Object.fromEntries(await Promise.all(Object.entries(people).map(async ([name, page]) => [name, JSON.stringify(await page.evaluate(read))])));
    same = new Set(Object.values(values)).size === 1 && !/^(null|undefined|false|"not yet.*)$/.test(Object.values(values)[0]) ? same + 1 : 0;
    if (same === 5) { return { values, ms: Date.now() - since }; }
    await new Promise((resolve) => { setTimeout(resolve, 500); });
  }
  return { values, ms: null };
}

/**
 * Everybody at once, `rounds` times. `before` runs after each round and before
 * reading (to pause a playback, for instance).
 */
async function crowd(what, people, actions, read, { rounds = Number(process.env.CROWD_ROUNDS) || 2, count = 12, before = null } = {}) {
  for (let round = 1; round <= rounds; round += 1) {
    const seed = SEED + round * 100;
    const did = await Promise.all(Object.entries(people).map(([name, page], index) => wander(name, page, actions, count, seed + index)));
    await before?.();
    const { values, ms } = await settled(people, read);
    if (ms === null) {
      failures.push(`${what}, round ${round}`);
      console.log(`NOT THE SAME  ${what}, round ${round} (CROWD_SEED=${SEED})\n${JSON.stringify(values, null, 1)}\n${did.join('\n')}`);
      continue;
    }
    if (process.env.CROWD_LOG) { console.log(did.join('\n') + '\n' + Object.values(values)[0]); }
    console.log(`ok  ${what}${count ? `, ${count} actions each at once, round ${round}` : ''}: the same for all ${Object.keys(people).length} (${ms} ms)`);
  }
}

module.exports = { crowd, failures, SEED };
