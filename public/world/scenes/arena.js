import { createArenaCombat } from '../arena/combat.js';
import { arenaControls } from '../arena/controls.js';
import { arenaRoster, arenaLine } from '../arena/roster.js';
import { createArenaAudio } from '../arena/audio.js';
import { createArenaSession } from '../arena/session.js';
import { arenaCamera, createArenaView, loadArenaArt, renderArena } from '../arena/view.js';
import { modalText as t } from '../shell/world-modal.js';

const COUNTDOWN_STEPS = 54;
const directions = new Set(['up', 'down', 'left', 'right']);
const resultNames = { win: '这局你赢了', lose: '这局她赢了', draw: '打成平手' };
const defaultTheme = { panel: '#f6efeb', paper: '#fbf5ef', line: '#c5b7bb', ink: '#302439', accent: '#8669af' };

export function createArenaScene() {
  let scope, params, companion, profile, mapping, view, art, audio, session, combat, camera;
  let phase = 'invite', spirited = false, scored = false, runToken = 0, remaining = 0, lastCount;
  let result, face = '', faceUntil = 0, pauseHint = '', interrupted = false, pointerAim;
  const theme = { ...defaultTheme };
  let evening = false, touchQuery;
  const reasons = new Set();
  const current = token => !scope.signal.aborted && phase !== 'exited' && token === runToken;
  const failureMessages = {
    session_expired: '本局羁绊场次已超时失效',
    session_in_progress: '另一窗口已有羁绊场次',
    companion_not_in_room: '伙伴已离开原客厅，本局羁绊场次已失效',
  };
  let sessionFailure;

  function say(category, action) {
    const line = arenaLine(profile, companion.level, category);
    const name = action === 'ultimate' ? t(profile.ultimate) : action === 'skill' ? t(profile.skill) : '';
    view.say(name ? name + ' · ' + line : line);
    face = { invite: 'happy', skill: 'proud', dodge: 'surprise', hit: 'surprise', hurt: 'pout', resume: 'happy',
      win: 'happy', lose: 'proud', draw: 'happy' }[category];
    faceUntil = combat.ticks + 142;
    updatePortrait();
  }
  function updatePortrait() {
    if (!art) return;
    const rival = art[1];
    view.portrait(rival.faces[face] ?? rival.faces.happy ?? rival.image ?? rival.portrait);
  }
  function cancelInput() {
    scope?.keys.clear();
    combat?.clearInput();
    pointerAim = null;
    view?.releasePointers();
  }
  function pause(reason) {
    reasons.add(reason);
    if (reason === 'attention') interrupted = true;
    if (phase === 'invite') { showInvite(); return; }
    if (phase === 'unavailable') { showUnavailable(); return; }
    if (phase === 'result') { audio.stop(); return; }
    if (!['countdown', 'starting', 'playing', 'paused'].includes(phase)) return;
    runToken++;
    cancelInput();
    audio.stop();
    void session.edge(true)?.catch(() => {});
    phase = 'paused';
    pauseHint = '';
    showPause();
  }
  function resume(reason) {
    reasons.delete(reason);
    if (phase === 'invite') { showInvite(); return; }
    if (phase === 'unavailable') { showUnavailable(); return; }
    if (phase !== 'paused') return;
    if (!reasons.size && interrupted) {
      say('resume');
      interrupted = false;
    }
    showPause();
  }
  function showInvite() {
    view.show('invite', { action: t('开始切磋'), blocked: !!reasons.size });
  }
  function showPause() {
    view.show('paused', { heading: t('切磋暂停'), detail: pauseHint ? t(pauseHint) : (reasons.size ? t('进度已保留') : ''),
      action: t('继续切磋'), blocked: !!reasons.size });
  }
  function showUnavailable() {
    view.show('unavailable', { heading: t(failureMessages[sessionFailure] ?? '本局羁绊场次已失效'),
      action: t('重新开局'), blocked: !!reasons.size });
  }
  function practice() {
    if (phase !== 'unavailable' || reasons.size) return;
    session.cancel();
    session = undefined;
    scored = false;
    phase = 'paused';
    start();
  }
  function createCombat() {
    return createArenaCombat({ opponent: profile.type, spirited, motion: scope.motion, rng: params.rng,
      emit(event) {
        if (event.type === 'sound') audio.play(event.name);
        else if (event.type === 'line') say(event.category, event.action);
      },
    });
  }
  function setMode(next) {
    if (phase !== 'invite' || spirited === next) return;
    spirited = next;
    combat.reset();
    combat = createCombat();
    view.mode(spirited);
    view.hud(combat);
  }
  function start() {
    if (phase === 'unavailable') {
      if (!reasons.size) scope.restart({ spirited });
      return;
    }
    if (phase === 'result') {
      if (view.start.dataset.retry === 'true') void settle();
      else scope.restart({ spirited });
      return;
    }
    if (reasons.size || !['invite', 'paused'].includes(phase)) return;
    audio.unlock();
    if (!session) {
      session = createArenaSession({ api: scope.api, companion, official: scored,
        roomId: params.roomId, spirited, signal: scope.signal });
      session.open();
    }
    scope.focusViewport?.();
    phase = 'countdown';
    remaining = COUNTDOWN_STEPS;
    lastCount = 3;
    view.show('countdown', { heading: '3' });
  }
  async function beginPlay() {
    phase = 'starting';
    const token = ++runToken;
    if (scored) view.show('starting', { heading: t('确认场次') });
    let receipt;
    try {
      receipt = await session.edge(false);
    } catch {
      if (current(token)) {
        phase = 'paused';
        pauseHint = '连接待确认，继续可重试';
        showPause();
      }
      return;
    }
    if (!current(token)) return;
    if (scored && receipt?.eligible === false) {
      sessionFailure = receipt.reason;
      phase = 'unavailable';
      showUnavailable();
      return;
    }
    scope.resetInputEpoch?.();
    phase = 'playing';
    view.show('playing');
  }
  async function settle() {
    const token = runToken;
    view.start.dataset.retry = 'false';
    view.show('result', { heading: t(resultNames[result.outcome]) });
    view.receipt.textContent = t('正在记录羁绊…');
    try {
      const reply = await session.finish(result);
      if (!current(token)) return;
      view.show('result', { heading: t(resultNames[result.outcome]), action: t('再来一局') });
      view.receipt.textContent = reply?.eligible
        ? reply.appliedDelta > 0 ? t('羁绊 +{count}', { count: reply.appliedDelta }) : t('今日羁绊已达上限')
        : t(reply?.reason === 'session_in_progress' ? '另一窗口已有场次'
          : reply?.reason === 'duration_too_short' || reply?.reason === 'insufficient_participation' ? '本局未达羁绊条件'
            : '本局未计入羁绊');
    } catch {
      if (!current(token)) return;
      view.receipt.textContent = t('羁绊回执暂不可用');
      view.start.dataset.retry = 'true';
      view.show('result', { heading: t(resultNames[result.outcome]), action: t('重试领取羁绊') });
    }
  }
  function finish() {
    phase = 'result';
    result = Object.freeze({ activePlayMs: combat.activePlayMs, actionsHit: combat.actionsHit, outcome: combat.outcome });
    cancelInput();
    audio.finish(result.outcome);
    combat.reset();
    say(result.outcome);
    if (scored) {
      void session.edge(true)?.catch(() => {});
      void settle();
    } else {
      view.show('result', { heading: t(resultNames[result.outcome]), action: t('再来一局') });
      view.receipt.textContent = t('陪练已完成');
    }
  }
  function press(action, aim) {
    if (phase !== 'playing') return false;
    if (!directions.has(action)) {
      pointerAim = aim;
      combat.press(action);
    }
    return true;
  }
  return {
    id: 'arena',
    get phase() { return phase; },
    get combat() { return combat; },
    get arenaCamera() { return camera; },
    get audioNodes() { return audio?.active ?? 0; },
    get sceneResult() { return result; },
    prepare(nextScope, options) {
      scope = nextScope;
      params = options;
      spirited = params.spirited === true;
      companion = params.companion;
      scored = !!companion.official;
      profile = arenaRoster(companion);
      mapping = arenaControls(params.keybinds);
      touchQuery = globalThis.matchMedia?.('(pointer: coarse)');
      audio = createArenaAudio(scope);
      combat = createCombat();
      view = createArenaView(scope, companion, profile, mapping, { mode: setMode, start, press, practice, leave: () => scope.returnToHub() });
      art = [params.player, companion.art].map(item => loadArenaArt(item, scope.signal, () => {
        updatePortrait();
        scope.assetReady?.();
      }));
      view.mode(spirited);
      view.hud(combat);
      say('invite');
      showInvite();
      this.resize(scope.viewport);
    },
    resize({ width, height }) {
      camera = arenaCamera(width, height, width <= 640 || touchQuery?.matches);
    },
    pause, resume, cancelInput,
    handlePointerDown(point, event) {
      if (phase !== 'playing' || (event.button !== 0 && event.button !== 2)) return false;
      const target = camera.toWorld(point);
      return press(event.button === 2 ? 'dodge' : 'attack', target);
    },
    handlePointerCancel() { combat.clearInput(); pointerAim = null; },
    handleKeyDown(event) {
      if (event.altKey || event.metaKey || event.ctrlKey) return false;
      const action = mapping.map.get(event.code);
      if (!action || phase !== 'playing') return false;
      if (!event.repeat || action === 'attack') press(action);
      return true;
    },
    fixedUpdate() {
      if (phase === 'countdown') {
        remaining--;
        if (!remaining) { void beginPlay(); return; }
        const count = Math.ceil(remaining / (COUNTDOWN_STEPS / 3));
        if (lastCount !== count) {
          lastCount = count;
          view.show('countdown', { heading: String(count) });
        }
      } else if (phase === 'playing') {
        const held = view.touchMove();
        for (const code of scope.keys) held.add(mapping.map.get(code));
        const sign = (a, b) => Number(held.has(a)) - Number(held.has(b));
        combat.step({ x: sign('right', 'left'), y: sign('down', 'up'), aim: pointerAim });
        if (combat.ticks >= faceUntil) face = '';
        view.hud(combat);
        if (combat.outcome) finish();
      }
    },
    render(ctx) {
      if (!camera || !art) return;
      const style = getComputedStyle(scope.canvas);
      for (const key of Object.keys(defaultTheme)) theme[key] = style.getPropertyValue('--' + key).trim() || defaultTheme[key];
      evening = scope.canvas.closest('[data-scene-lighting]')?.dataset.sceneLighting === 'evening';
      renderArena(ctx, scope.viewport, camera, combat, art, theme, profile, scope.motion, evening, face);
    },
    exit() {
      phase = 'exited';
      runToken++;
      cancelInput();
      session?.cancel();
      combat?.reset();
      audio?.dispose();
      reasons.clear();
      art = null;
      params = null;
    },
  };
}
