import { isOfficialRhythmChart, loadOfficialChart, MIN_BOND_PLAY_MS, MIN_BOND_NOTES, rhythmChartBondReason } from '../rhythm/chart.js';
import { rhythmCompanionLine } from '../rhythm/companion.js';
import { createRhythmClock } from '../rhythm/clock.js';
import { createRhythmJudge } from '../rhythm/judge.js';
import { createRhythmSession } from '../rhythm/session.js';
import { createRhythmView } from '../rhythm/view.js';
import { loadRhythmSettings, rhythmInputLanes } from '../rhythm/preferences.js';
import { createRhythmHitSound, MAX_MUSIC_WITH_HIT_SOUND } from '../rhythm/hit-sound.js';

import { modalText as t } from '../shell/world-modal.js';

const COUNTDOWN_MS = 1200;
const MILESTONES = new Set([10, 25, 50, 75, 100]);
const NO_BOND = {
  session_expired: '羁绊场次已过期',
  unknown_session: '羁绊场次已失效',
  session_in_progress: '另一窗口已有羁绊场次',
  session_capacity: '羁绊场次已满',
  companion_not_in_room: '伙伴当前无法计羁绊',
};
const ATTENTION_REASONS = new Set(['attention', 'approval', 'question', 'host-attention']);

export function createRhythmScene() {
  let scope, chart, companion, official, clock, judge, view, session, music;
  let settings, inputLanes, hitSound;
  let countdownAt = 0, count = 0, runToken = 0, section = 0;
  let pausedAtMs = 0, chartTimeMs = 0, cheerUntil = 0, gradeUntil = 0;
  let lastLineAt = -Infinity, lastStep = -1, lastMood = '', lastCheer = false;
  let phase = 'loading';
  let autoStart = true;
  let confirmationFailed = false;
  let attentionInterrupted = false;
  let resumeOnReturn = false;
  let noBondReason = '';
  let bondChecked = false;
  let exited = false;
  const reasons = new Set();
  const ownerId = 'rhythm-' + crypto.randomUUID();
  const current = token => !exited && !scope.signal.aborted && token === runToken;
  const say = (category) => { view.message.textContent = t(rhythmCompanionLine(companion, category)); };
  const getVolume = () => {
    const volume = scope.getActivityAudioPermission();
    return volume == null || !settings?.hitSound ? volume : Math.min(volume, MAX_MUSIC_WITH_HIT_SOUND);
  };
  function stopRun(releaseMusic = false) {
    runToken++;
    hitSound?.stop();
    if (clock) pausedAtMs = chartTimeMs = clock.stop();
    if (releaseMusic) {
      music?.release();
      music = null;
    }
  }
  function bondNotice() {
    return noBondReason ? t('{reason} · 本局不计羁绊', { reason: t(noBondReason) }) : bondChecked ? t('达到参与要求可计羁绊') : '';
  }
  function checkBondReceipt(receipt) {
    if (!receipt || exited || scope.signal.aborted) return;
    if (receipt.eligible === false) {
      noBondReason = NO_BOND[receipt.reason] || '羁绊场次不可用';
      session.cancel();
    } else if (!noBondReason) bondChecked = true;
    view.bondNotice.textContent = bondNotice();
    if (phase === 'paused') updatePause();
    else if (phase === 'countdown' && receipt.eligible === false) showCountdown();
  }
  function confirmationUnavailable(token) {
    if (!current(token)) return;
    stopRun(true);
    confirmationFailed = true;
    phase = 'paused';
    updatePause();
  }
  function pause(reason) {
    if (reasons.has(reason)) return;
    reasons.add(reason);
    if (reason !== 'audio-focus') autoStart = false;
    if (ATTENTION_REASONS.has(reason)) {
      attentionInterrupted = true;
      resumeOnReturn ||= ['checking', 'countdown', 'starting', 'playing'].includes(phase);
    }
    if (exited || phase === 'result' || !view) return;
    // An interrupted resume may already have reached the server. Serialize its
    // matching pause even when local audio has not started.
    if (!noBondReason) void session.edge(true)?.then(checkBondReceipt).catch(() => {});
    stopRun(ATTENTION_REASONS.has(reason) || ['host-coverage', 'music-preempt', 'playback-fault'].includes(reason));
    judge.pause(pausedAtMs);
    phase = 'paused';
    view.releasePointers();
    updatePause();
  }
  function resume(reason) {
    if (!reasons.delete(reason) || !view || phase !== 'paused') return;
    if (!reasons.size && attentionInterrupted) {
      say('resume');
      attentionInterrupted = false;
    }
    updatePause();
  }
  function updatePause() {
    const blocked = reasons.size > 0;
    const allow = !blocked && getVolume() != null;
    const title = t(blocked || confirmationFailed ? '本局已暂停' : '准备好了吗？');
    const detail = blocked ? t('进度已停在这一拍') :
      !allow ? t('切回星港并打开声音') : confirmationFailed ? t('连接暂未确认，继续本局可重试') : bondNotice();
    view.showStatus('paused', title, detail, allow);
    view.settle.hidden = !canSettleEarly();
  }
  async function startCountdown() {
    if (exited || reasons.size || !['ready', 'paused'].includes(phase)) return;
    const volume = getVolume();
    if (volume == null) { phase = 'paused'; updatePause(); return; }
    autoStart = false;
    confirmationFailed = false;
    if (!bondChecked && !noBondReason) {
      const token = ++runToken;
      phase = 'checking';
      view.showStatus('checking', t('确认羁绊场次'));
      try {
        const receipt = await session.open();
        if (!current(token)) return;
        checkBondReceipt(receipt);
      } catch {
        confirmationUnavailable(token);
        return;
      }
    }
    if (getVolume() == null) { phase = 'paused'; updatePause(); return; }
    music ??= scope.acquireExclusivePlayback({
      ownerId,
      onPreempt() {
        if (exited || phase === 'result') return;
        pause('music-preempt');
        resume('music-preempt');
      },
    });
    if (!music) { phase = 'paused'; updatePause(); return; }
    scope.focusViewport?.();
    showCountdown();
  }
  function showCountdown() {
    phase = 'countdown';
    countdownAt = performance.now();
    count = 3;
    view.showStatus('countdown', '3', bondNotice());
  }
  async function beginPlayback() {
    phase = 'starting';
    const token = ++runToken;
    view.showStatus('starting', t('对齐拍点'), bondNotice());
    if (!noBondReason) {
      try {
        const receipt = await session.edge(false);
        if (!current(token)) return;
        checkBondReceipt(receipt);
        if (noBondReason) {
          // Give the player time to read the updated eligibility before play.
          showCountdown();
          return;
        }
      } catch {
        confirmationUnavailable(token);
        return;
      }
    }
    if (!current(token)) return;
    const volume = getVolume();
    if (volume == null) {
      pause('audio-unavailable');
      return;
    }
    try {
      const started = await clock.start(pausedAtMs, volume, () => {
        if (current(token)) finish();
      }, error => {
        if (current(token)) playbackFault(error);
      });
      if (!started || !current(token)) return;
      if (getVolume() == null) {
        pause('audio-unavailable');
        return;
      }
      judge.resume(pausedAtMs);
      phase = 'playing';
      view.showStatus('playing');
    } catch (error) {
      if (current(token)) playbackFault(error);
    }
  }
  function playbackFault(error) {
    pause('playback-fault');
    resume('playback-fault');
    scope.reportError?.(new Error('音频暂不可用，继续本局可重试', { cause: error }));
  }
  function checkPermission() {
    if (getVolume() == null) {
      if (phase === 'checking' || phase === 'countdown' || phase === 'starting' || phase === 'playing' || confirmationFailed) pause('audio-unavailable');
    } else resume('audio-unavailable');
  }
  function press(lane, input) {
    if (phase === 'playing') {
      const grade = judge.press(lane, input, clock.now());
      if (grade) hitSound.play(grade);
    }
  }
  function release(input) {
    if (!exited && phase === 'playing') judge.release(input, clock.now());
  }
  function canSettleEarly() {
    return phase === 'paused' && bondChecked && !noBondReason &&
      chartTimeMs >= MIN_BOND_PLAY_MS && judge.stats.notesHit >= MIN_BOND_NOTES;
  }
  function finish(completed = true) {
    if (completed ? phase !== 'playing' : !canSettleEarly()) return;
    if (completed) judge.advance(chart.durationMs);
    const activePlayMs = completed ? chart.durationMs : chartTimeMs;
    stopRun(true);
    phase = 'result';
    view.releasePointers();
    chartTimeMs = activePlayMs;
    view.stage.dataset.cheer = 'true';
    say('end');
    view.showResults(judge.stats, completed);
    if (noBondReason) {
      view.receipt.textContent = bondNotice();
      return;
    }
    view.receipt.textContent = t('正在记录羁绊…');
    const token = runToken;
    void session.finish(chartTimeMs, judge.stats.notesHit, completed).then(receipt => {
      if (!current(token)) return;
      if (receipt?.eligible) {
        view.receipt.textContent = receipt.appliedDelta > 0
          ? t('羁绊 +{count}', { count: receipt.appliedDelta })
          : t('本局已记录 · 今日羁绊已达上限');
      } else {
        view.receipt.textContent = t(receipt?.reason === 'session_in_progress' ? '另一窗口的本局正在记录' :
          '本局未计入羁绊');
      }
    }).catch(() => {
      if (current(token)) view.receipt.textContent = t('羁绊回执暂不可用');
    });
  }
  function onJudge(grade, lane, time, stats) {
    view.showGrade(grade);
    gradeUntil = time + 620;
    if (grade === 'miss' && time - lastLineAt >= 6400) {
      lastLineAt = time;
      say('miss');
    } else if (MILESTONES.has(stats.combo) && grade !== 'miss') {
      cheerUntil = time + 1750;
      if (time - lastLineAt >= 2800) {
        lastLineAt = time;
        say('cheer');
      }
    }
  }
  function updateStage() {
    if (gradeUntil && chartTimeMs >= gradeUntil) {
      gradeUntil = 0;
      view.clearGrade();
    }
    const { sections } = chart;
    while (section + 1 < sections.length && chartTimeMs >= sections[section + 1].timeMs) section++;
    const mood = sections[section].mood;
    if (mood !== lastMood) {
      view.stage.dataset.mood = lastMood = mood;
      if (mood === 'climax' && chartTimeMs - lastLineAt >= 2800) {
        lastLineAt = chartTimeMs;
        say('cheer');
      }
    }
    const cheer = mood === 'climax' || chartTimeMs < cheerUntil;
    if (cheer !== lastCheer) view.stage.dataset.cheer = String(lastCheer = cheer);
    if (scope.motion) {
      const cycle = Math.max(0, (chartTimeMs - chart.beatOffsetMs) * chart.bpm / 60_000);
      const step = Math.floor(cycle * 24);
      if (lastStep !== step) {
        lastStep = step;
        view.stage.style.setProperty('--rhythm-beat', (Math.cos(cycle * Math.PI * 2) * .5 + .5).toFixed(3));
        view.stage.style.setProperty('--rhythm-sway', Math.sin(cycle * Math.PI).toFixed(3));
      }
    }
  }
  function fixedUpdate() {
    checkPermission();
    if (autoStart && (phase === 'ready' || phase === 'paused') && !reasons.size && getVolume() != null) {
      startCountdown();
    } else if (phase === 'countdown') {
      const progress = (performance.now() - countdownAt) / COUNTDOWN_MS;
      if (progress >= 1) void beginPlayback();
      else {
        const step = 3 - Math.floor(progress * 3);
        if (step !== count) view.statusTitle.textContent = String(count = step);
      }
    } else if (phase === 'playing') {
      clock.tick(getVolume());
      chartTimeMs = clock.now();
      judge.advance(chartTimeMs);
      updateStage();
      if (chartTimeMs >= chart.durationMs) finish();
    } else if (phase === 'paused' && !reasons.size && view.start.hidden && getVolume() != null) {
      updatePause();
    }
  }
  return {
    id: 'minigame',
    capabilities: { kind: 'activity', interruptPolicy: 'pause', exclusiveMusic: true, activitySfx: true, supportsMultiTouch: true },
    get chart() { return chart; },
    get judge() { return judge; },
    get phase() { return phase; },
    get chartTimeMs() { return phase === 'playing' ? clock.now() : chartTimeMs; },
    get pausedAtMs() { return pausedAtMs; },
    get audioNodes() { return clock?.nodes ?? 0; },
    async prepare(nextScope, params, signal = nextScope.signal) {
      scope = nextScope;
      companion = params.companion;
      chart = params.chart ?? await loadOfficialChart(signal);
      signal.throwIfAborted();
      // The host also supplies a chart for official 6K. Only loader provenance
      // can distinguish it from a user-imported copy of the same JSON.
      official = isOfficialRhythmChart(chart);
      noBondReason = (!official && rhythmChartBondReason(chart)) || (!companion.id ? '迎宾体验' : '');
      clock = createRhythmClock({ chart, signal });
      scope.onDispose(() => clock.dispose());
      settings = loadRhythmSettings(chart.laneCount);
      inputLanes = rhythmInputLanes(settings.keys);
      hitSound = createRhythmHitSound(scope, settings.hitSound);
      hitSound.preload();
      session = createRhythmSession({ api: scope.api, official: !noBondReason, chartId: chart.id, localChart: official ? undefined : chart,
        companionId: companion.id, roomId: params.roomId, signal });
      await clock.prepare();
    },
    enter() {
      view = createRhythmView({ mount: scope.mount, signal: scope.signal, chart, companion, official, settings,
        press, release, onContinue: startCountdown, onSettle: () => finish(false), onReturn: () => scope.returnToHub(), onRestart: () => scope.restart() });
      judge = createRhythmJudge(chart, onJudge);
      if (noBondReason) view.bondNotice.textContent = bondNotice();
      say('invite');
      if (reasons.size) {
        phase = 'paused';
        updatePause();
      } else {
        phase = 'ready';
        view.showStatus('ready', t('准备音频'));
      }
    },
    pause, resume, fixedUpdate,
    resumeAfterWorkbench() {
      if (resumeOnReturn && phase === 'paused') autoStart = true;
      resumeOnReturn = false;
    },
    exit() {
      exited = true;
      stopRun(true);
      view?.releasePointers();
      session?.cancel();
      hitSound?.dispose();
    },
    cancelInput() {
      if (phase !== 'playing') return;
      const time = clock.now();
      judge.pause(time);
      judge.resume(time);
    },
    resize() { view?.resize(); },
    render() { if (view) view.draw(chartTimeMs, judge); },
    syncShellState(state) { if (view) view.root.dataset.rhythmLight = state.lighting; },
    handleKeyDown(event) {
      const lane = inputLanes?.get(event.code);
      if (lane === undefined || event.ctrlKey || event.metaKey || event.altKey) return false;
      if (!event.repeat) press(lane, event.code);
      return true;
    },
    handleKeyUp(event) { release(event.code); },
  };
}
