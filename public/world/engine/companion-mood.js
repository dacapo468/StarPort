export const CLINGY_IDLE_SECONDS = 600;
export const INITIAL_PENSIVE_CHANCE = .35;

function changeMood(state, value, random) {
  state.value = value;
  state.seconds = 0;
  state.interactions = 0;
  state.next = (value === 'idle' ? 300 : 240) + random() * 240;
}

export function createCompanionMood(random = Math.random, { initial } = {}) {
  const state = { unattended: 0 };
  changeMood(state, initial ?? (random() < INITIAL_PENSIVE_CHANCE ? 'pensive' : 'idle'), random);
  state.seconds = random() * state.next * .5;
  return state;
}

export function advanceCompanionMood(state, personality, dt, {
  active = true, busy = false, random = Math.random,
} = {}) {
  if (!active || busy || !(dt > 0)) return state.value;
  // Count only the fixed simulation step, even if a caller supplies a wall-clock gap.
  const step = Math.min(dt, .05);
  state.seconds += step;
  state.unattended += step;
  if (state.value === 'idle') {
    const ready = personality === 'clingy' ? state.unattended + 1e-6 >= CLINGY_IDLE_SECONDS : state.seconds >= state.next;
    if (ready) changeMood(state, 'pensive', random);
  } else if (state.seconds >= state.next) {
    state.unattended = 0;
    changeMood(state, 'idle', random);
  }
  return state.value;
}

export function noteCompanionInteraction(state, personality, { soothe = false, random = Math.random } = {}) {
  state.unattended = 0;
  if (!soothe || state.value !== 'pensive') return;
  state.interactions++;
  if (personality === 'energetic' || (personality === 'clingy' && state.interactions >= 5)) {
    changeMood(state, 'idle', random);
  }
}

export function soothePensiveLightly(state, personality, {
  advanceSeconds = 50, clingyCredit = true, now = 0, cooldown = 4, random = Math.random,
} = {}) {
  state.unattended = 0;
  if (state.value !== 'pensive' || now - (state.lastItemSootheAt ?? -Infinity) < cooldown) return;
  state.lastItemSootheAt = now;
  state.seconds += advanceSeconds;
  const credit = clingyCredit && personality === 'clingy';
  if (credit) state.interactions++;
  if (state.seconds >= state.next || (credit && state.interactions >= 5)) changeMood(state, 'idle', random);
}

export const bothFree = (playerBusy, mood) => !playerBusy && mood === 'idle';

export class BedtimeClock {
  previous = null;
  lastReminder = -Infinity;

  suspend() { this.previous = null; }

  check(env, now) {
    if (!env || !Number.isFinite(env.minute) || env.minute < 0 || env.minute >= 1440 ||
        env.source === 'manual' || env.source === 'preview' ||
        !(env.source === 'custom' || env.source === 'real' || env.clockMode === 'real')) {
      this.suspend();
      return null;
    }
    const hour = Math.floor(env.minute / 60);
    const current = { source: env.source === 'custom' ? 'custom' : 'real', hour,
      day: env.dayIndex ?? env.date, minute: env.minute };
    const previous = this.previous;
    this.previous = current;
    if (!previous || previous.source !== current.source || previous.hour === hour ||
        (hour !== (previous.hour + 1) % 24) || (hour > 4 && hour < 22) ||
        now - this.lastReminder < 1_800_000) return null;
    // Ignore clock corrections and jumps. Continuous fastest custom mode reaches
    // the first seconds of a new hour on its next environment update.
    const delta = current.minute - previous.minute + (hour === 0 ? 1440 : 0);
    if (!(delta > 0 && delta <= 15) || (hour !== 0 && previous.day !== current.day)) return null;
    return hour;
  }

  played(now) { this.lastReminder = now; }
}
