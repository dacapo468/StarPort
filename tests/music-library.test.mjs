import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { BUILTIN_TRACKS, DEFAULT_PLAYLIST_ID, DEFAULT_PLAYLIST_NAME, DEFAULT_PLAYLIST_NAME_EN, MusicPlayerService } from '../src/plugins/music.mjs';

const AUDIO_BYTES = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2048, 7)]);

function makeStore(dataDir) {
  const settings = new Map();
  return {
    dataDir,
    setting: (key, fallback) => (settings.has(key) ? settings.get(key) : fallback),
    setSetting: (key, value) => settings.set(key, value),
    raw: settings,
  };
}

function makeLibrary() {
  const root = mkdtempSync(join(tmpdir(), 'sp-music-lib-'));
  writeFileSync(join(root, '001 周杰伦 - 晴天.mp3'), AUDIO_BYTES);
  writeFileSync(join(root, '002 陈奕迅 - 单车.flac'), AUDIO_BYTES);
  writeFileSync(join(root, '无歌手的一首.wav'), AUDIO_BYTES);
  writeFileSync(join(root, '.hidden.mp3'), AUDIO_BYTES);
  writeFileSync(join(root, 'notes.txt'), 'not audio');
  return root;
}

test('folder library scans audio, parses names, keeps playlists as m3u8', async t => {
  const work = mkdtempSync(join(tmpdir(), 'sp-music-test-'));
  const root = makeLibrary();
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  const store = makeStore(join(work, 'data'));
  const music = new MusicPlayerService(store, { rootDir: join(work, 'managed') });

  const bound = music.bindLibrary({ root });
  assert.equal(bound.library.mode, 'folder');
  assert.equal(bound.library.root, root);
  assert.equal(bound.library.allPlaylistId, '__all__');
  assert.equal(bound.library.allPlaylistName, '全部本地音乐');
  assert.equal(bound.library.trackCount, 3, '只收录音频文件，忽略隐藏文件与 txt');
  assert.deepEqual(bound.tracks.slice(3).map(track => track.id), BUILTIN_TRACKS.map(track => track.id));

  const sunny = bound.tracks.find(tr => tr.title === '晴天');
  assert.ok(sunny, '从「序号 歌手 - 歌名」里拆出标题');
  assert.equal(sunny.artist, '周杰伦');
  assert.equal(sunny.relPath, '001 周杰伦 - 晴天.mp3');
  assert.ok(sunny.url.startsWith('/api/music/stream?id='));

  const untitled = bound.tracks.find(tr => tr.title === '无歌手的一首');
  assert.ok(untitled, '没有分隔符时整段当标题');
  assert.equal(untitled.artist, '');

  const created = music.createPlaylist({ name: '通勤' });
  const playlistFile = join(root, '通勤.m3u8');
  assert.ok(existsSync(playlistFile), '歌单以 m3u8 落在音乐库文件夹里');
  const playlistId = created.createdPlaylist.id;

  music.updatePlaylist({ id: playlistId, addTrackId: sunny.id });
  let text = readFileSync(playlistFile, 'utf8');
  assert.match(text, /^#EXTM3U/);
  assert.ok(text.includes(`#STARPORT-ID:${playlistId}`), 'id 写进注释行，改文件名也不丢');
  assert.ok(text.includes('001 周杰伦 - 晴天.mp3'), 'm3u8 里是相对路径');

  music.updatePlaylist({ id: playlistId, removeTrackId: sunny.id });
  text = readFileSync(playlistFile, 'utf8');
  assert.ok(!text.includes('晴天'));

  const renamed = music.updatePlaylist({ id: playlistId, name: '上班路上' });
  assert.equal(renamed.updatedPlaylistId, playlistId, '改名保留歌单 id');
  assert.ok(existsSync(join(root, '上班路上.m3u8')));
  assert.ok(!existsSync(playlistFile));
});

test('deleting a track can remove the local file and cleans every playlist', async t => {
  const work = mkdtempSync(join(tmpdir(), 'sp-music-test-'));
  const root = makeLibrary();
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  const music = new MusicPlayerService(makeStore(join(work, 'data')), { rootDir: join(work, 'managed') });
  const state = music.bindLibrary({ root });
  const track = state.tracks.find(tr => tr.title === '晴天');
  const other = state.tracks.find(tr => tr.title === '单车');

  const created = music.createPlaylist({ name: '收藏', trackIds: [track.id] });
  assert.throws(() => music.deleteTrack({ id: track.id }), /移出歌单/, '不删文件时拒绝直接移除');

  const after = music.deleteTrack({ id: track.id, deleteFile: true });
  assert.ok(!existsSync(join(root, '001 周杰伦 - 晴天.mp3')), '文件已从磁盘删除');
  assert.equal(after.library.trackCount, 2);
  assert.equal(after.playlists.find(p => p.id === created.createdPlaylist.id).trackIds.includes(track.id), false, '歌单里同步移除');
  assert.equal(created.createdPlaylist.trackIds.includes(track.id), true, '创建时收录过');

  writeFileSync(join(root, 'later.mp3'), AUDIO_BYTES);
  const rescanned = music.rescanLibrary();
  assert.equal(rescanned.library.trackCount, 3, '重新扫描能看到外部新增的文件');
  assert.ok(!existsSync(join(root, '.hidden.mp3')) === false);
  assert.ok(rescanned.tracks.some(tr => tr.title === 'later'));
  assert.equal(other.artist, '陈奕迅');
});

test('imported uploads land inside the library folder, not the managed store', async t => {
  const work = mkdtempSync(join(tmpdir(), 'sp-music-test-'));
  const root = makeLibrary();
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  const music = new MusicPlayerService(makeStore(join(work, 'data')), { rootDir: join(work, 'managed') });
  music.bindLibrary({ root });

  const res = music.uploadSingle({ filename: '新歌 - 试听.mp3', dataBase64: AUDIO_BYTES.toString('base64') });
  assert.ok(existsSync(join(root, '新歌 - 试听.mp3')), '导入写进音乐库文件夹');
  assert.equal(res.uploadedTrack.title, '试听');
  assert.equal(res.uploadedTrack.artist, '新歌');
  assert.equal(res.library.trackCount, 4);

  const again = music.uploadSingle({ filename: '新歌 - 试听.mp3', dataBase64: AUDIO_BYTES.toString('base64') });
  assert.ok(existsSync(join(root, '新歌 - 试听 (2).mp3')), '同名文件自动加序号，不覆盖');
  assert.equal(again.library.trackCount, 5);
});

test('routes: bind, list state, stream the scanned file, refuse silent removal', async t => {
  const work = mkdtempSync(join(tmpdir(), 'sp-music-test-'));
  const root = makeLibrary();
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  const music = new MusicPlayerService(makeStore(join(work, 'data')), { rootDir: join(work, 'managed') });
  const bound = await music.handle('/api/music/library', 'POST', async () => ({ root }), {});
  assert.equal(bound.status, 200);
  assert.equal(bound.data.library.trackCount, 3);

  const state = await music.handle('/api/music/state', 'GET', async () => ({}), {});
  assert.equal(state.data.library.mode, 'folder');
  assert.equal(state.data.library.root, root);

  const track = state.data.tracks.find(tr => tr.title === '晴天');
  const streamed = await music.handle(
    '/api/music/stream',
    'GET',
    async () => ({}),
    { url: new URL(`http://127.0.0.1/api/music/stream?id=${encodeURIComponent(track.id)}`) }
  );
  assert.equal(streamed.status, 200);
  assert.equal(streamed.headers['Content-Type'], 'audio/mpeg');
  assert.equal(streamed.body.length, AUDIO_BYTES.length);

  await assert.rejects(
    () => music.handle('/api/music/tracks', 'DELETE', async () => ({ id: track.id }), {}),
    /移出歌单/
  );
});

test('editing a .m3u8 outside StarPort is picked up without a restart', async t => {
  const work = mkdtempSync(join(tmpdir(), 'sp-music-test-'));
  const root = makeLibrary();
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });

  const music = new MusicPlayerService(makeStore(join(work, 'data')), { rootDir: join(work, 'managed') });
  const state = music.bindLibrary({ root });
  const first = state.tracks.find(tr => tr.title === '晴天');
  const second = state.tracks.find(tr => tr.title === '单车');

  const created = music.createPlaylist({ name: '外部编辑', trackIds: [first.id] });
  const file = join(root, '外部编辑.m3u8');
  const body = readFileSync(file, 'utf8') + '002 陈奕迅 - 单车.flac\n';
  writeFileSync(file, body);

  const reloaded = music.publicPayload();
  const playlist = reloaded.playlists.find(p => p.id === created.createdPlaylist.id);
  assert.ok(playlist, '歌单 id 仍能对上');
  assert.deepEqual(playlist.trackIds, [first.id, second.id], '外部追加的行被读进来');
});

test('shuffle seed stays stable in shuffle and changes on mode reentry and cold start', t => {
  const root = makeLibrary();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = makeStore(root);
  const music = new MusicPlayerService(store, { rootDir: root });
  music.bindLibrary({ root });
  let seed = music.updatePlayerAndSpeaker({ playMode: 'shuffle' }).shuffleSeed;
  assert.ok(seed);
  assert.equal(music.updatePlayerAndSpeaker({ playMode: 'shuffle', playing: true }).shuffleSeed, seed);
  assert.equal(music.rescanLibrary().shuffleSeed, seed);

  for (const playMode of ['sequence', 'single']) {
    assert.equal(music.updatePlayerAndSpeaker({ playMode }).shuffleSeed, seed);
    assert.throws(() => music.updatePlayerAndSpeaker({ playMode: 'shuffle', currentTrackId: 'missing' }), /歌曲不存在/);
    assert.equal(music.publicPayload().shuffleSeed, seed);
    const shuffled = music.updatePlayerAndSpeaker({ playMode: 'shuffle' });
    assert.notEqual(shuffled.shuffleSeed, seed);
    assert.equal(music.publicPayload().shuffleSeed, shuffled.shuffleSeed);
    seed = shuffled.shuffleSeed;
  }

  const restarted = new MusicPlayerService(store, { rootDir: root }).publicPayload();
  assert.equal(restarted.playerState.playMode, 'shuffle');
  assert.notEqual(restarted.shuffleSeed, seed);
});

function makePlayerElement(focusState) {
  const byId = new Map();
  const events = new Map();
  const classes = new Set();
  return {
    children: [],
    attributes: {},
    dataset: {},
    scrollTop: 0,
    events,
    classes,
    classList: { toggle(name, on) { if (on) classes.add(name); else classes.delete(name); } },
    set innerHTML(html) {
      for (const selector of ['.sp-music-head', '.sp-music-body', '.sp-music-footer']) byId.set(selector, makePlayerElement(focusState));
      for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) byId.set(`#${id}`, makePlayerElement(focusState));
    },
    querySelector(selector) {
      return byId.get(selector) || this.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      if (selector === 'button') return this.children.flatMap(child =>
        child.type === 'button' ? [child] : child.querySelectorAll(selector));
      if (selector === '[aria-selected="true"]') {
        return this.children.filter(child => child.attributes['aria-selected'] === 'true');
      }
      return [];
    },
    addEventListener(event, listener) { events.set(event, listener); },
    setAttribute(name, value) { this.attributes[name] = value; },
    focus() { focusState.active = this; },
    contains(target) { return this === target || this.children.some(child => child.contains(target)); },
    append(...children) { this.children.push(...children); },
    appendChild(child) { this.append(child); },
    prepend(child) { this.children.unshift(child); },
    replaceChildren(...children) {
      if (this.children.some(child => child.contains(focusState.active))) focusState.active = null;
      this.children.splice(0, this.children.length, ...children);
      this.scrollTop = 0;
    },
    get childElementCount() { return this.children.length; },
  };
}

function makePlayerClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  return {
    performance: { now: () => now },
    setTimeout(callback, delay) {
      const id = ++nextId;
      timers.set(id, { callback, at: now + delay });
      return id;
    },
    clearTimeout: id => timers.delete(id),
    get pending() { return timers.size; },
    advance(ms) {
      const until = now + ms;
      while (timers.size) {
        const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (timer.at > until) break;
        now = timer.at;
        timers.delete(id);
        timer.callback();
      }
      now = until;
    },
  };
}

function makePlayer(music, beforeSave = async () => {}, beforePlaylistUpdate = async () => {}, BroadcastChannel, pathname = '/') {
  const events = new Map();
  const windowEvents = new Map();
  const documentEvents = new Map();
  const alerts = [];
  const confirmations = [];
  const focusState = { active: null };
  const body = makePlayerElement(focusState);
  const clock = makePlayerClock();
  let source = '';
  const audio = {
    paused: true,
    playCalls: 0,
    pauseCalls: 0,
    playVolumes: [],
    get src() { return source; },
    set src(value) {
      if (source !== value) this.paused = true;
      source = value;
    },
    addEventListener: (event, listener) => events.set(event, listener),
    async play() {
      const call = ++this.playCalls;
      this.playVolumes.push(this.volume);
      const wasPaused = this.paused;
      this.paused = false;
      if (wasPaused) events.get('play')();
      try {
        await this.beforePlay?.();
      } catch (err) {
        if (this.playCalls === call) this.paused = true;
        throw err;
      }
    },
    pause() {
      this.pauseCalls++;
      if (this.paused) return;
      this.paused = true;
      events.get('pause')();
    },
    removeAttribute(key) { this[key] = ''; },
  };
  const sandbox = {
    window: {
      location: new URL(pathname, 'http://localhost/'), innerWidth: 1200, innerHeight: 800,
      addEventListener: (name, fn) => windowEvents.set(name, fn),
      dispatchEvent: event => windowEvents.get(event.type)?.(event),
      removeEventListener: name => windowEvents.delete(name),
    },
    document: {
      readyState: 'loading', hidden: false, body, createElement: () => makePlayerElement(focusState),
      get activeElement() { return focusState.active; },
      addEventListener: (name, fn) => documentEvents.set(name, fn),
      querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
    },
    Audio: function () { return audio; },
    alert: message => alerts.push(message),
    confirm: message => { confirmations.push(message); return sandbox.confirmDelete; },
    confirmDelete: true,
    performance: clock.performance,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    URL, Event,
    fetch: async (path, { method, body }) => {
      if (path === '/api/music/library/rescan' && method === 'POST') {
        return { ok: true, json: async () => music.rescanLibrary() };
      }
      const patch = body && JSON.parse(body);
      try {
        if (path === '/api/music/playlists') {
          if (method === 'PATCH') await beforePlaylistUpdate(patch);
          const data = method === 'POST' ? music.createPlaylist(patch) :
            method === 'DELETE' ? music.deletePlaylist(patch) : music.updatePlaylist(patch);
          return { ok: true, json: async () => data };
        }
        if (path === '/api/music/tracks' && method === 'DELETE') {
          return { ok: true, json: async () => music.deleteTrack(patch) };
        }
        if (path === '/api/music/tracks/restore-builtin' && method === 'POST') {
          return { ok: true, json: async () => music.restoreBuiltinTrack() };
        }
        assert.equal(path, '/api/music/state');
        if (method === 'PATCH') await beforeSave(patch);
        const data = method === 'PATCH' ? music.updatePlayerAndSpeaker(patch) : music.publicPayload();
        return { ok: true, json: async () => data };
      } catch (err) {
        if (!err.status) throw err;
        return { ok: false, status: err.status, json: async () => ({ error: err.message }) };
      }
    },
  };
  if (BroadcastChannel) sandbox.BroadcastChannel = BroadcastChannel;
  runInNewContext(readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8'), sandbox);
  const modal = runInNewContext(
    readFileSync(new URL('../public/music-player.js', import.meta.url), 'utf8') + '\nStarportMusic;',
    sandbox,
  );
  return {
    player: modal._core, audio, clock, open: modal.open, close: modal.close, isOpen: modal.isOpen, alerts, confirmations,
    acceptDelete: accept => { sandbox.confirmDelete = accept; },
    i18n: sandbox.StarportI18n,
    get focused() { return focusState.active; },
    backdropClick: () => {
      const target = body.children[0];
      target.events.get('mousedown')({ target });
      documentEvents.get('click')({ target });
    },
    documentClick: target => documentEvents.get('click')({ target }),
    escape: () => windowEvents.get('keydown')({
      key: 'Escape', preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {},
    }),
    control: selector => body.children[0].querySelector(selector),
    timeUpdate: () => events.get('timeupdate')(),
    pageHide: persisted => windowEvents.get('pagehide')?.({ persisted }),
    pageShow: persisted => windowEvents.get('pageshow')?.({ persisted }),
    setHidden: value => {
      sandbox.document.hidden = value;
      documentEvents.get('visibilitychange')?.();
    },
    useAnimationFrames() {
      sandbox.window.performance = clock.performance;
      sandbox.window.requestAnimationFrame = callback => clock.setTimeout(() => callback(clock.performance.now()), 16);
      sandbox.window.cancelAnimationFrame = clock.clearTimeout;
    },
    setWorldCoverage(visible) {
      sandbox.window.StarportWorldDock = { isEmbedVisible: () => visible };
      documentEvents.get('starport-world-coverage')?.();
    },
    setWorldAudio(key, value) {
      sandbox.window.localStorage ??= { data: new Map(), getItem(key) { return this.data.get(key) ?? null; } };
      sandbox.window.localStorage.data.set(key, value);
      windowEvents.get('storage')?.({ key });
    },
    unlock: (type = 'pointerdown', pointerType = 'mouse') => windowEvents.get(type)?.({ type, pointerType }),
    endTrack: () => {
      audio.paused = true;
      events.get('pause')();
      return events.get('ended')();
    },
  };
}

function makePlaylistSelection(t) {
  const root = makeLibrary();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { music } = makeManagedMusic(t);
  const { tracks } = music.bindLibrary({ root });
  const [first, next] = tracks;
  const { createdPlaylist: { id } } = music.createPlaylist({ name: 'since 20261202', trackIds: [first.id] });
  music.updatePlayerAndSpeaker({ playMode: 'sequence', activePlaylistId: id, currentTrackId: first.id });
  return { music, first, next, id };
}

test('clicking the selected song from All Local Music starts playback and uses the whole library for transport', async t => {
  const { music, first, next, id } = makePlaylistSelection(t);
  const { player, open, control } = makePlayer(music);
  await open();
  assert.equal(player.playerState.activePlaylistId, id);
  assert.equal(player.isPlaying(), false);

  control('#spm-playlist-list').children[0].onclick();
  await control('#spm-track-list').children[0].onclick();
  const saved = music.publicPayload().playerState;
  assert.equal(player.playerState.activePlaylistId, '__all__');
  assert.equal(player.isPlaying(), true);
  assert.equal(saved.activePlaylistId, '__all__');
  assert.equal(saved.currentTrackId, first.id);
  assert.equal(saved.playing, true);

  await control('#spm-next-btn').onclick();
  assert.equal(player.getCurrentTrack().id, next.id);
  await control('#spm-prev-btn').onclick();
  assert.equal(player.getCurrentTrack().id, first.id);
});

test('a playing song switches playlists without interruption and a second click pauses it', async t => {
  const { music, first, id } = makePlaylistSelection(t);
  const saving = Promise.withResolvers();
  const releaseSave = Promise.withResolvers();
  const speakerId = 'music_speaker';
  const { audio, player, open, control } = makePlayer(music, async patch => {
    if (patch.activePlaylistId === '__all__') {
      saving.resolve();
      await releaseSave.promise;
    }
  });
  await open({ speakerId });
  await player.playTrack(first.id, { playlistId: id, speakerId });
  audio.currentTime = 24;
  control('#spm-playlist-list').children[0].onclick();
  const row = control('#spm-track-list').children[0];
  assert.equal(row.className, 'sp-track-row');
  assert.equal(row.children[0].textContent, '1');

  const switched = row.onclick();
  let paused;
  try {
    assert.equal(player.playerState.activePlaylistId, '__all__');
    assert.equal(player.isPlaying(), true);
    assert.equal(audio.currentTime, 24);
    assert.equal(audio.playCalls, 1);
    const activeRow = control('#spm-track-list').children[0];
    assert.equal(activeRow.className, 'sp-track-row current');
    assert.equal(activeRow.children[0].textContent, '♪');
    await saving.promise;
    // The original handler must read the live playlist before the switch is saved.
    paused = row.onclick();
    assert.equal(player.isPlaying(), false);
  } finally {
    releaseSave.resolve();
  }
  await Promise.all([switched, paused]);
  const saved = music.publicPayload();
  assert.equal(saved.playerState.activePlaylistId, '__all__');
  assert.equal(saved.playerState.playing, false);
  assert.equal(saved.speakerBindings[speakerId].playlistId, '__all__');
  assert.equal(audio.currentTime, 24);

  await control('#spm-play-btn').onclick();
  assert.equal(player.isPlaying(), true);
  assert.equal(player.playerState.activePlaylistId, '__all__');
});

test('switching back to a custom playlist and selecting a filtered song both use the browsed playlist', async t => {
  const { music, first, id } = makePlaylistSelection(t);
  music.updatePlayerAndSpeaker({ activePlaylistId: '__all__' });
  const { player, open, control } = makePlayer(music);
  await open();
  await control('#spm-play-btn').onclick();
  control('#spm-playlist-list').children[2].onclick();
  await control('#spm-track-list').children[0].onclick();
  assert.equal(player.isPlaying(), true);
  assert.equal(music.publicPayload().playerState.activePlaylistId, id);

  control('#spm-playlist-list').children[0].onclick();
  const search = control('#spm-track-search');
  search.value = first.title;
  search.oninput();
  assert.equal(control('#spm-track-list').childElementCount, 1);
  await control('#spm-track-list').children[0].onclick();
  assert.equal(player.isPlaying(), true);
  const saved = music.publicPayload().playerState;
  assert.equal(saved.activePlaylistId, '__all__');
  assert.equal(saved.playing, true);

  control('#spm-playlist-list').children[2].onclick();
  assert.equal(search.value, '');
  await control('#spm-play-playlist').onclick();
  assert.equal(player.isPlaying(), true);
  assert.equal(music.publicPayload().playerState.activePlaylistId, id);
});

test('shuffle uses one playlist cycle for auto-advance, next and previous, including rapid reversal', async t => {
  const root = makeLibrary();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { music } = makeManagedMusic(t);
  const { tracks } = music.bindLibrary({ root });
  const ids = tracks.map(track => track.id);
  const { createdPlaylist: { id } } = music.createPlaylist({ name: '测试', trackIds: ids });
  music.updatePlayerAndSpeaker({ playMode: 'shuffle', activePlaylistId: id });

  let gate;
  let saveStarted;
  const { player, endTrack } = makePlayer(music, async () => {
    if (gate) {
      saveStarted();
      await gate;
    }
  });
  await player.init();
  const order = Array.from(player.playbackOrder(), track => track.id);
  assert.deepEqual([...order].sort(), [...ids].sort());

  await player.playTrack(order[0]);
  await endTrack();
  assert.equal(player.getCurrentTrack().id, order[1]);
  await player.stepTrack(-1);
  assert.equal(player.getCurrentTrack().id, order[0]);
  await player.stepTrack(-1);
  assert.equal(player.getCurrentTrack().id, order.at(-1));
  await player.stepTrack(1);
  assert.equal(player.getCurrentTrack().id, order[0]);

  let releaseSave;
  gate = new Promise(resolve => { releaseSave = resolve; });
  const saving = new Promise(resolve => { saveStarted = resolve; });
  const next = endTrack();
  await saving;
  const previous = player.stepTrack(-1);
  assert.equal(player.getCurrentTrack().id, order[0]);
  releaseSave();
  await Promise.all([next, previous]);
  assert.equal(music.publicPayload().playerState.currentTrackId, order[0]);
  gate = null;

  const reopened = makePlayer(music).player;
  await reopened.init();
  assert.deepEqual(Array.from(reopened.playbackOrder(), track => track.id), order);
  await reopened.updateSettings({ playMode: 'sequence' });
  assert.deepEqual(Array.from(reopened.playbackOrder(), track => track.id), ids);
  await reopened.updateSettings({ playMode: 'single' });
  await reopened.playTrack(ids[0]);
  await reopened.stepTrack(1, { autoEnded: true });
  assert.equal(reopened.getCurrentTrack().id, ids[0]);
  await reopened.stepTrack(1);
  assert.equal(reopened.getCurrentTrack().id, ids[1]);
});

test('world speaker starts at the head of the same shuffle order it continues in', async t => {
  const root = makeLibrary();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { music } = makeManagedMusic(t);
  const { tracks } = music.bindLibrary({ root });
  const { createdPlaylist: { id } } = music.createPlaylist({ name: '音响歌单', trackIds: tracks.map(track => track.id) });
  const { shuffleSeed } = music.updatePlayerAndSpeaker({
    playMode: 'sequence',
    autoPlayInWorld: true,
    autoPlayPlaylistId: id,
    speakerId: 'speaker',
    speakerPlaylistId: id,
    speakerPlayMode: 'shuffle',
  });
  const { player, endTrack } = makePlayer(music);
  player.startSoftFadeIn = () => {};
  await player.ensureWorldAutoPlay({ speakerId: 'speaker' });
  const order = player.playbackOrder();
  assert.equal(player.playerState.activePlaylistId, id);
  assert.equal(player.playerState.playMode, 'shuffle');
  assert.notEqual(player.shuffleSeed, shuffleSeed);
  assert.equal(player.getCurrentTrack().id, order[0].id);
  await endTrack();
  assert.equal(player.getCurrentTrack().id, order[1].id);
  await player.stepTrack(-1);
  assert.equal(player.getCurrentTrack().id, order[0].id);
});

function makeManagedMusic(t) {
  const rootDir = mkdtempSync(join(tmpdir(), 'sp-music-managed-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  const store = makeStore(rootDir);
  return { music: new MusicPlayerService(store, { rootDir }), restart: () => new MusicPlayerService(store, { rootDir }), store };
}

test('manual playback waits for media readiness before fading in and restores volume on rejection', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock } = makePlayer(music);
  await player.init();
  const ready = Promise.withResolvers();
  audio.beforePlay = () => ready.promise;
  const starting = player.togglePlay();
  assert.deepEqual(audio.playVolumes, [0]);
  clock.advance(900);
  assert.equal(clock.pending, 0);
  assert.equal(audio.volume, 0);
  ready.resolve();
  await starting;
  clock.advance(224);
  assert.equal(player.fadeFactor, (224 / 450) ** 2);
  clock.advance(226);
  assert.equal(audio.volume, player.playerState.volume * .7);
  assert.equal(clock.pending, 0);

  audio.pause();
  audio.beforePlay = () => { throw new Error('Playback denied'); };
  await player.togglePlay();
  assert.deepEqual(audio.playVolumes, [0, 0]);
  assert.equal(player.isPlaying(), false);
  assert.equal(player.fadeFactor, 1);
  assert.equal(audio.volume, player.playerState.volume * .7);
  assert.equal(clock.pending, 0);
});

test('pause saves immediately, fades to zero, then pauses without showing playing again', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock } = makePlayer(music);
  await player.init();
  await player.togglePlay();
  clock.advance(450);
  const statuses = [];
  player.subscribe(() => statuses.push(player.isPlaying()));
  const pausing = player.togglePlay();
  assert.equal(player.isPlaying(), false);
  assert.equal(audio.paused, false);
  await pausing;
  assert.equal(music.publicPayload().playerState.playing, false);
  assert.equal(audio.pauseCalls, 0);
  clock.advance(192);
  assert.equal(player.fadeFactor, (1 - 192 / 390) ** 2);
  clock.advance(198);
  assert.equal(audio.pauseCalls, 1);
  assert.equal(audio.paused, true);
  assert.equal(player.fadeFactor, 1);
  assert.equal(clock.pending, 0);
  assert.ok(statuses.length > 0 && statuses.every(playing => !playing));
});

test('resuming through native media controls after a faded pause restores auto-advance', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock, endTrack } = makePlayer(music);
  await player.init();
  const [first, second] = player.tracks;
  await player.playTrack(first.id);
  clock.advance(450);
  await player.togglePlay();
  clock.advance(390);
  assert.equal(audio.paused, true);
  await audio.play();
  assert.equal(player.isPlaying(), true);
  await endTrack();
  assert.equal(player.getCurrentTrack().id, second.id);
  assert.equal(audio.playVolumes.at(-1), player.playerState.volume * .7);
  assert.equal(clock.pending, 0);
});

test('switching tracks while a silent start buffers gives the new track a full fade-in', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock } = makePlayer(music);
  await player.init();
  const [first, second] = player.tracks;
  const oldMedia = Promise.withResolvers();
  const newMedia = Promise.withResolvers();
  audio.beforePlay = () => oldMedia.promise;
  const firstStart = player.playTrack(first.id);
  audio.beforePlay = () => newMedia.promise;
  const secondStart = player.playTrack(second.id);
  assert.deepEqual(audio.playVolumes, [0, 0]);
  oldMedia.reject(new Error('Source replaced'));
  await firstStart;
  clock.advance(600);
  assert.equal(audio.volume, 0);
  assert.equal(clock.pending, 0);
  newMedia.resolve();
  await secondStart;
  clock.advance(224);
  assert.equal(player.fadeFactor, (224 / 450) ** 2);
  clock.advance(226);
  assert.equal(music.publicPayload().playerState.currentTrackId, second.id);
  assert.equal(audio.volume, player.playerState.volume * .7);
  assert.equal(clock.pending, 0);
});

test('standalone soft fades start at zero and pauses normalize invalid gains', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock } = makePlayer(music);
  await player.init();
  await player.togglePlay();
  clock.advance(450);
  player.startSoftFadeIn(160);
  assert.equal(audio.volume, 0);
  clock.advance(80);
  assert.equal(player.fadeFactor, 0.25);
  clock.advance(80);
  assert.equal(player.fadeFactor, 1);
  assert.equal(clock.pending, 0);

  player.fadeFactor = NaN;
  await player.togglePlay();
  assert.equal(audio.paused, false);
  clock.advance(390);
  assert.equal(audio.paused, true);
  assert.equal(clock.pending, 0);

  await player.togglePlay();
  clock.advance(450);
  player.playerState.volume = Infinity;
  await player.togglePlay();
  assert.equal(audio.paused, true);
  assert.equal(audio.volume, 0);
  assert.equal(player.fadeFactor, 1);
  assert.equal(clock.pending, 0);
});

test('pausing a buffered start saves the current song without waiting for play to settle', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock } = makePlayer(music);
  await player.init();
  const second = player.tracks[1];
  const ready = Promise.withResolvers();
  audio.beforePlay = () => ready.promise;
  const starting = player.playTrack(second.id, { playlistId: '__all__' });
  const source = audio.src;
  await player.updateSettings({ volume: 0.4 });
  assert.equal(audio.src, source);
  assert.equal(audio.volume, 0);
  await player.togglePlay();
  assert.equal(audio.paused, true);
  assert.equal(player.fadeFactor, 1);
  const saved = () => music.publicPayload().playerState;
  assert.equal(saved().currentTrackId, second.id);
  assert.equal(saved().activePlaylistId, '__all__');
  assert.equal(saved().playing, false);
  assert.equal(audio.volume, 0.4 * .7);
  ready.resolve();
  await starting;
  assert.equal(saved().playing, false);
  assert.equal(clock.pending, 0);
});

test('reversing either fade keeps its current gain and resumes the same media in place', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock } = makePlayer(music);
  await player.init();
  await player.togglePlay();
  clock.advance(320);
  audio.currentTime = 24;
  const beforePause = player.fadeFactor;
  await player.togglePlay();
  assert.equal(player.fadeFactor, beforePause);
  clock.advance(64);
  const beforeResume = player.fadeFactor;
  assert.ok(beforeResume > 0 && beforeResume < beforePause);
  await player.togglePlay();
  assert.equal(player.fadeFactor, beforeResume);
  assert.equal(player.isPlaying(), true);
  assert.equal(audio.currentTime, 24);
  assert.equal(audio.playCalls, 1);
  assert.equal(audio.pauseCalls, 0);
  clock.advance(64);
  assert.ok(player.fadeFactor > beforeResume && player.fadeFactor < 1);
  clock.advance(450);
  assert.equal(player.fadeFactor, 1);
  assert.equal(clock.pending, 0);

  await player.togglePlay();
  clock.advance(96);
  await player.playTrack(player.getCurrentTrack().id, { restart: true });
  assert.equal(audio.currentTime, 0);
  assert.equal(player.fadeFactor, 0);
  assert.equal(audio.pauseCalls, 0);
  clock.advance(450);
  assert.equal(clock.pending, 0);
});

test('the music mixer uses the same level and mute state before, during and after world coverage', async t => {
  const { music } = makeManagedMusic(t);
  const f = makePlayer(music);
  await f.open();
  f.player.setMusicVolume(.5);
  assert.equal(f.audio.volume, .5 * .7);
  f.setWorldCoverage(true);
  assert.equal(f.audio.volume, .5 * .7);
  f.setWorldAudio('starport-world-audio-volume', '.5');
  f.setWorldAudio('starport-world-audio-music', '.25');
  assert.equal(f.audio.volume, .5 * .25);
  assert.equal(f.player.musicVolume(), .25);
  f.setWorldAudio('starport-world-audio-music', '0');
  assert.equal(f.audio.volume, 0);
  f.setWorldAudio('starport-world-audio-music', '.25');
  f.setWorldAudio('starport-world-audio-muted', '1');
  assert.equal(f.audio.volume, 0);
  f.setWorldCoverage(false);
  assert.equal(f.audio.volume, 0);
  f.setWorldAudio('starport-world-audio-muted', '0');
  assert.equal(f.audio.volume, .5 * .25);
});

test('room ducking is owner-scoped and independent of spatial gain, fade and mixer volume', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, open } = makePlayer(music);
  await open();
  player.setMusicVolume(.5);
  player.fadeFactor = .8;
  player.playerState.spatialAudio = true;
  player.setSpatialGain(.4);
  assert.equal(player.setDucking(.6, 'room-a'), true);
  assert.equal(audio.volume, .5 * .4 * .8 * .6 * .7);
  assert.equal(player.setDucking(1, 'room-b'), false);
  player.setSpatialGain(.3);
  assert.equal(audio.volume, .5 * .3 * .8 * .6 * .7);
  player.playerState.spatialAudio = false;
  player.syncAudioVolume();
  assert.equal(audio.volume, .5 * .8 * .6 * .7);
  assert.equal(player.setDucking(1, 'room-a'), true);
  assert.equal(audio.volume, .5 * .8 * .7);
});

test('a BGM ducking release settles immediately when its tab becomes hidden', async t => {
  const { music } = makeManagedMusic(t);
  const f = makePlayer(music);
  const { audio, player, clock } = f;
  await f.open();
  await player.togglePlay();
  clock.advance(450);
  f.useAnimationFrames();

  player.setDucking(.6, 'world');
  clock.advance(80);
  assert.equal(player.duckGain, .6);
  const loweredVolume = audio.volume;
  player.setDucking(1, 'world');
  clock.advance(64);
  assert.ok(player.duckGain > .6 && player.duckGain < 1);
  assert.equal(clock.pending, 1);

  f.setHidden(true);
  assert.equal(clock.pending, 0);
  assert.equal(player.duckGain, 1);
  assert.equal(audio.volume, player.musicVolume() * .7);
  assert.ok(audio.volume > loweredVolume && !audio.paused);
});

test('slider and spatial gain compose with an active fade and non-finite values stay safe', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock, open, control, timeUpdate } = makePlayer(music);
  await open();
  await player.togglePlay();
  clock.advance(320);
  const pausing = player.togglePlay();
  const slider = control('#spm-vol');
  slider.value = '40';
  slider.events.get('input')();
  player.setSpatialGain(0.5);
  await pausing;
  timeUpdate();
  assert.equal(slider.value, '40');
  assert.equal(player.playerState.volume, 0.4);
  assert.equal(audio.volume, 0.2 * player.fadeFactor * .7);
  clock.advance(64);
  assert.equal(audio.volume, 0.2 * player.fadeFactor * .7);
  player.spatialGain = Infinity;
  player.fadeFactor = NaN;
  player.syncAudioVolume();
  assert.equal(audio.volume, 0.4 * .7);
  player.playerState.volume = Infinity;
  player.syncAudioVolume();
  assert.equal(audio.volume, 0);
  audio.paused = true;
  clock.advance(16);
  assert.equal(player.fadeFactor, 1);
  assert.equal(clock.pending, 0);
});

test('ended during fade-out preserves the current track and queued next song', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock, endTrack } = makePlayer(music);
  await player.init();
  const [first, second] = player.tracks;
  await player.playTrack(first.id);
  clock.advance(450);
  player.playNext(second.id);
  await player.togglePlay();
  clock.advance(96);
  await endTrack();
  assert.equal(player.getCurrentTrack().id, first.id);
  assert.equal(player.getQueue().length, 1);
  assert.equal(player.isPlaying(), false);
  assert.equal(audio.playCalls, 1);
  assert.equal(player.fadeFactor, 1);
  assert.equal(clock.pending, 0);
});

test('playlist-only switches keep the fade while playing and switching tracks at full gain', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock, endTrack } = makePlayer(music);
  await player.init();
  const [first, second, third] = player.tracks;
  await player.playTrack(first.id);
  clock.advance(160);
  const before = player.fadeFactor;
  audio.currentTime = 24;
  await player.playTrack(first.id, { playlistId: '__all__' });
  assert.equal(player.fadeFactor, before);
  assert.equal(audio.currentTime, 24);
  assert.equal(audio.playCalls, 1);
  clock.advance(16);
  assert.ok(player.fadeFactor > before);

  player.addToQueue(second.id);
  await endTrack();
  assert.equal(player.getCurrentTrack().id, second.id);
  assert.equal(audio.playVolumes.at(-1), player.playerState.volume * .7);
  assert.equal(clock.pending, 0);
  await player.playTrack(third.id);
  assert.equal(audio.playVolumes.at(-1), player.playerState.volume * .7);

  await player.togglePlay();
  clock.advance(96);
  await player.playTrack(first.id);
  assert.equal(audio.playVolumes.at(-1), 0);
  assert.equal(player.fadeFactor, 0);
  assert.equal(audio.currentTime, 0);
  await player.updateSettings({ playMode: 'single' });
  await endTrack();
  assert.equal(player.getCurrentTrack().id, first.id);
  assert.equal(audio.playVolumes.at(-1), player.playerState.volume * .7);
  assert.equal(clock.pending, 0);
});

test('world autoplay clears its fade on claim conflict and on initial or gesture play rejection', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock, unlock } = makePlayer(music, async patch => {
    if (patch.claimBootAutoPlay) throw Object.assign(new Error('Claim already used'), { status: 409 });
  });
  audio.beforePlay = () => { throw new Error('Playback denied'); };
  const checkClean = () => {
    assert.equal(player.fadeFactor, 1);
    assert.equal(audio.volume, player.playerState.volume * .7);
    assert.equal(player.isPlaying(), false);
    assert.equal(clock.pending, 0);
  };
  await player.ensureWorldAutoPlay();
  checkClean();
  await unlock();
  checkClean();
  audio.beforePlay = undefined;
  await player.ensureWorldAutoPlay();
  checkClean();
  assert.deepEqual(audio.playVolumes, [0, 0, 0]);
});

test('world autoplay waits for playback and uses the shared 1400 ms fade', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock } = makePlayer(music);
  await player.ensureWorldAutoPlay();
  assert.deepEqual(audio.playVolumes, [0]);
  clock.advance(704);
  assert.equal(player.fadeFactor, (704 / 1400) ** 2);
  clock.advance(696);
  assert.equal(player.fadeFactor, 1);
  assert.equal(clock.pending, 0);
});

test('world autoplay remains locked after a denied touch and retries on a later WebKit activation', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, unlock } = makePlayer(music);
  audio.beforePlay = () => { throw new Error('Playback denied'); };
  await player.ensureWorldAutoPlay();
  await unlock('pointerdown', 'touch');
  assert.equal(audio.playVolumes.length, 1);
  await unlock('pointerup', 'touch');
  assert.equal(audio.playVolumes.length, 2);
  assert.equal(player.isPlaying(), false);
  audio.beforePlay = undefined;
  await unlock('touchend', 'touch');
  assert.equal(audio.playVolumes.length, 3);
  assert.equal(player.isPlaying(), true);
  await unlock('click');
  assert.equal(audio.playVolumes.length, 3);
});

test('external pause, external source changes, and deleting the current track clear fades', async t => {
  const { music } = makeManagedMusic(t);
  const { audio, player, clock } = makePlayer(music);
  await player.init();
  const [first, second] = player.tracks;
  await player.playTrack(first.id);
  clock.advance(192);
  audio.pause();
  assert.equal(player.fadeFactor, 1);
  assert.equal(clock.pending, 0);

  await player.togglePlay();
  clock.advance(450);
  await player.togglePlay();
  const unchanged = music.publicPayload();
  const from = player.fadeFactor;
  player.applyServerPayload(unchanged);
  assert.equal(player.fadeFactor, from);
  assert.equal(clock.pending, 1);
  player.applyServerPayload({ playerState: { currentTrackId: second.id } });
  assert.equal(player.fadeFactor, 1);
  assert.equal(clock.pending, 0);
  assert.equal(player.isPlaying(), false);
  assert.equal(audio.paused, true);

  await player.playTrack(first.id);
  clock.advance(450);
  await player.togglePlay();
  await player.deleteTrack(first.id);
  assert.equal(player.fadeFactor, 1);
  assert.equal(clock.pending, 0);
  assert.equal(player.isPlaying(), false);
  assert.equal(audio.paused, true);
  assert.notEqual(player.getCurrentTrack().id, first.id);

  await player.togglePlay();
  clock.advance(450);
  await player.togglePlay();
  player.applyServerPayload({ tracks: [], playerState: { currentTrackId: null } });
  assert.equal(audio.src, '');
  assert.equal(player.fadeFactor, 1);
  assert.equal(clock.pending, 0);
});

test('fresh managed music has two playlists and starts the built-in playlist in order', async t => {
  const { music } = makeManagedMusic(t);
  const modal = makePlayer(music);
  await modal.open();
  const labels = () => modal.control('#spm-playlist-list').children.map(button => button.children[0].textContent);
  assert.deepEqual(labels(), ['All local music', DEFAULT_PLAYLIST_NAME_EN]);
  modal.i18n.setLanguage('zh');
  modal.player.emit();
  assert.deepEqual(labels(), ['全部本地音乐', DEFAULT_PLAYLIST_NAME]);
  const { playlists: [defaults], playerState } = music.publicPayload();
  assert.equal(defaults.id, DEFAULT_PLAYLIST_ID);
  assert.equal(defaults.customName, false);
  assert.deepEqual(defaults.trackIds, BUILTIN_TRACKS.map(track => track.id));
  assert.equal(playerState.autoPlayInWorld, true);
  assert.equal(playerState.autoPlayPlaylistId, DEFAULT_PLAYLIST_ID);
  assert.equal(playerState.activePlaylistId, DEFAULT_PLAYLIST_ID);
  assert.equal(playerState.playMode, 'sequence');

  modal.player.startSoftFadeIn = () => {};
  await modal.player.ensureWorldAutoPlay();
  assert.equal(modal.player.getCurrentTrack().id, defaults.trackIds[0]);
  await modal.endTrack();
  assert.equal(modal.player.getCurrentTrack().id, defaults.trackIds[1]);
  assert.equal(music.publicPayload().bootWorldAutoPlayed, true);
});

test('managed default playlist can be edited and renamed while anchored, and stays deleted after switching', t => {
  const { music, restart, store } = makeManagedMusic(t);
  const key = 'music.library.v1';
  const id = DEFAULT_PLAYLIST_ID;
  const [first, second, third] = BUILTIN_TRACKS;
  store.setSetting(key, {
    builtinSuiteVersion: 2,
    playlists: [{ id, name: '尘歌暖居 · 默认歌单', trackIds: [first.id, second.id, third.id] }],
    playerState: { playMode: 'single', autoPlayPlaylistId: 'missing' },
  });
  assert.equal(music.publicPayload().playerState.autoPlayPlaylistId, id);
  assert.equal(store.raw.get(key).playlists[0].name, DEFAULT_PLAYLIST_NAME);
  const edited = music.updatePlaylist({ id, name: '晚间原声', trackIds: [third.id, first.id] });
  assert.equal(edited.playlists[0].customName, true);
  assert.deepEqual(edited.playlists[0].trackIds, [third.id, first.id]);
  assert.equal(edited.playerState.autoPlayPlaylistId, id);
  assert.equal(restart().publicPayload().playlists[0].name, '晚间原声');
  assert.equal(restart().publicPayload().playerState.playMode, 'single');
  assert.throws(() => music.deletePlaylist({ id }), { status: 400, message: /先切换自动播放/ });
  assert.throws(() => music.updatePlayerAndSpeaker({ autoPlayPlaylistId: 'missing' }), { status: 400 });
  music.updatePlayerAndSpeaker({ autoPlayPlaylistId: '__all__' });
  music.deletePlaylist({ id });
  const state = restart().publicPayload();
  assert.deepEqual(state.playlists, []);
  assert.equal(state.playerState.autoPlayPlaylistId, '__all__');
  assert.equal(state.tracks.length, 3);
});

test('cold boot starts the anchored playlist at its first song, independently of active and speaker playlists', async t => {
  const { music, restart } = makeManagedMusic(t);
  const [first, second, third] = BUILTIN_TRACKS;
  const { createdPlaylist: { id } } = music.createPlaylist({ name: '早上', trackIds: [third.id, second.id] });
  music.updatePlayerAndSpeaker({
    autoPlayPlaylistId: id, activePlaylistId: '__all__', currentTrackId: second.id,
    speakerId: 'speaker', speakerPlaylistId: DEFAULT_PLAYLIST_ID,
  });
  const cold = restart();
  const { player, audio, endTrack } = makePlayer(cold);
  player.startSoftFadeIn = () => {};
  await player.ensureWorldAutoPlay({ speakerId: 'speaker' });
  const state = cold.publicPayload();
  assert.equal(state.playerState.activePlaylistId, id);
  assert.equal(state.playerState.currentTrackId, third.id);
  assert.equal(state.speakerBindings.speaker.playlistId, id);
  assert.equal(state.playerState.playing, true);
  assert.equal(state.bootWorldAutoPlayed, true);
  await endTrack();
  assert.equal(player.getCurrentTrack().id, second.id);
  assert.notEqual(player.getCurrentTrack().id, first.id);
  audio.pause();
  await player.ensureWorldAutoPlay({ speakerId: 'speaker' });
  assert.equal(audio.playCalls, 2);
});

test('an empty anchored playlist never falls back to the active playlist', async t => {
  const { music } = makeManagedMusic(t);
  const { createdPlaylist: { id } } = music.createPlaylist({ name: '空歌单' });
  music.updatePlayerAndSpeaker({ autoPlayPlaylistId: id });
  const { player, audio } = makePlayer(music);
  await player.ensureWorldAutoPlay({ speakerId: 'speaker' });
  assert.equal(audio.playCalls, 0);
  assert.equal(music.publicPayload().playerState.activePlaylistId, DEFAULT_PLAYLIST_ID);
  assert.equal(music.publicPayload().bootWorldAutoPlayed, false);
});

test('only one world keeps playing when two windows enter on the same cold boot', async t => {
  const { music } = makeManagedMusic(t);
  const worlds = [makePlayer(music), makePlayer(music)];
  for (const { player } of worlds) player.startSoftFadeIn = () => {};
  await Promise.all(worlds.map(({ player }, i) => player.ensureWorldAutoPlay({ speakerId: `speaker_${i}` })));
  assert.equal(worlds.filter(({ player }) => player.isPlaying()).length, 1);
  const state = music.publicPayload();
  assert.equal(state.bootWorldAutoPlayed, true);
  assert.equal(Object.keys(state.speakerBindings).length, 1);
});

test('managed and folder autoplay states migrate legacy values and persist all modes', t => {
  const root = makeLibrary();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of [false, true]) {
    const { music, restart, store } = makeManagedMusic(t);
    if (folder) assert.equal(music.bindLibrary({ root }).playerState.autoPlayMode, 'never');
    const setLegacy = value => {
      const state = folder ? store.raw.get('music.library.v2') : music.loadState();
      delete state.playerState.autoPlayMode;
      delete state.playerState.autoPlayTrackId;
      state.playerState.autoPlayInWorld = value;
      if (folder) store.setSetting('music.library.v2', state);
      else music.writeRawData(state);
    };
    for (const [legacy, mode] of [[false, 'never'], [true, 'boot-first'], [undefined, 'boot-first']]) {
      setLegacy(legacy);
      const { playerState } = restart().publicPayload();
      assert.equal(playerState.autoPlayMode, mode);
      assert.equal(playerState.autoPlayTrackId, null);
    }
    for (const autoPlayMode of ['boot-first', 'every-entry', 'never']) {
      music.updatePlayerAndSpeaker({ autoPlayMode, autoPlayInWorld: autoPlayMode === 'never' });
      const { playerState } = restart().publicPayload();
      assert.equal(playerState.autoPlayMode, autoPlayMode);
      assert.equal(playerState.autoPlayInWorld, autoPlayMode !== 'never');
    }
    assert.throws(() => music.updatePlayerAndSpeaker({ autoPlayMode: null }), { status: 400 });
    music.updatePlayerAndSpeaker({ autoPlayMode: 'every-entry' });
    assert.equal(music.updatePlayerAndSpeaker({ autoPlayInWorld: true }).playerState.autoPlayMode, 'every-entry');
    assert.equal(music.updatePlayerAndSpeaker({ autoPlayInWorld: false }).playerState.autoPlayMode, 'never');
    assert.equal(music.updatePlayerAndSpeaker({ autoPlayInWorld: true }).playerState.autoPlayMode, 'boot-first');
  }
});

test('autoplay track validates membership and clears on explicit playlist edits and track deletion', t => {
  const root = makeLibrary();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of [false, true]) {
    const { music, restart } = makeManagedMusic(t);
    if (folder) music.bindLibrary({ root });
    const initial = music.publicPayload();
    const [selected, outside] = initial.tracks;
    const { createdPlaylist: playlist } = music.createPlaylist({ name: 'Start here', trackIds: [selected.id] });
    const choose = () => music.updatePlayerAndSpeaker({ autoPlayPlaylistId: playlist.id, autoPlayTrackId: selected.id });
    choose();
    const read = () => restart().publicPayload().playerState;
    for (const id of [outside.id, 'missing', 123]) {
      assert.throws(() => music.updatePlayerAndSpeaker({ autoPlayTrackId: id }), { status: 400 });
      assert.equal(read().autoPlayTrackId, selected.id);
    }
    if (folder) {
      const builtin = initial.tracks.find(track => track.builtin);
      assert.throws(() => music.updatePlayerAndSpeaker({ autoPlayPlaylistId: '__all__', autoPlayTrackId: builtin.id }), { status: 400 });
      assert.equal(read().autoPlayPlaylistId, playlist.id);
    }
    music.updatePlaylist({ id: playlist.id, name: 'Renamed' });
    assert.equal(read().autoPlayTrackId, selected.id);
    music.updatePlayerAndSpeaker({ autoPlayPlaylistId: '__all__' });
    assert.equal(read().autoPlayTrackId, selected.id);
    music.updatePlayerAndSpeaker({ autoPlayPlaylistId: music.createPlaylist({ name: 'Empty' }).createdPlaylist.id });
    assert.equal(read().autoPlayTrackId, null);
    choose();
    music.updatePlaylist({ id: playlist.id, trackIds: [] });
    assert.equal(read().autoPlayTrackId, null);
    music.updatePlaylist({ id: playlist.id, addTrackId: selected.id });
    assert.equal(read().autoPlayTrackId, null);
    choose();
    music.updatePlayerAndSpeaker({ autoPlayTrackId: '' });
    assert.equal(read().autoPlayTrackId, null);
    choose();
    music.deleteTrack({ id: selected.id, deleteFile: folder });
    assert.equal(read().autoPlayTrackId, null);
  }
});

test('disconnected folder hides the unavailable autoplay track and recovers the saved selection', t => {
  const root = makeLibrary();
  const moved = root + '-moved';
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(moved, { recursive: true, force: true });
  });
  const { music, restart, store } = makeManagedMusic(t);
  const { tracks: [track] } = music.bindLibrary({ root });
  const { createdPlaylist: playlist } = music.createPlaylist({ name: 'Offline', trackIds: [track.id] });
  music.updatePlayerAndSpeaker({ autoPlayPlaylistId: playlist.id, autoPlayTrackId: track.id });
  renameSync(root, moved);
  assert.ok(music.rescanLibrary().library.error);
  assert.equal(music.updatePlayerAndSpeaker({ volume: 0.5 }).playerState.autoPlayTrackId, null);
  assert.equal(store.raw.get('music.library.v2').playerState.autoPlayTrackId, track.id);
  assert.equal(store.raw.get('music.library.v2').playerState.autoPlayPlaylistId, playlist.id);
  renameSync(moved, root);
  assert.equal(restart().publicPayload().playerState.autoPlayTrackId, track.id);
  assert.equal(restart().publicPayload().playerState.autoPlayPlaylistId, playlist.id);
});

test('every-entry starts at the selected song again after pause without claiming boot autoplay', async t => {
  const { music } = makeManagedMusic(t);
  const [first, second, third] = music.publicPayload().tracks;
  const { createdPlaylist: playlist } = music.createPlaylist({ name: 'Arrival', trackIds: [first.id, second.id, third.id] });
  music.updatePlayerAndSpeaker({ claimBootAutoPlay: true });
  music.updatePlayerAndSpeaker({ autoPlayMode: 'every-entry', autoPlayPlaylistId: playlist.id,
    autoPlayTrackId: second.id, playMode: 'shuffle' });
  const claims = [];
  const { player, audio, clock } = makePlayer(music, patch => claims.push(patch));
  await player.ensureWorldAutoPlay();
  assert.equal(player.getCurrentTrack().id, second.id);
  const order = Array.from(player.playbackOrder(playlist.id), track => track.id);
  const nextId = order[(order.indexOf(second.id) + 1) % order.length];
  await player.stepTrack(1);
  assert.equal(player.getCurrentTrack().id, nextId);
  await player.ensureWorldAutoPlay();
  assert.equal(player.getCurrentTrack().id, nextId);
  assert.equal(audio.playCalls, 2);
  await player.togglePlay();
  assert.equal(player.isPlaying(), false);
  assert.equal(audio.paused, false, 'return while the pause fade is still running');
  await player.ensureWorldAutoPlay();
  assert.equal(player.getCurrentTrack().id, second.id);
  assert.equal(audio.playCalls, 3);
  clock.advance(400);
  assert.equal(player.isPlaying(), true, 'the old fade cannot pause the new playback');
  assert.ok(claims.every(patch => !patch.claimBootAutoPlay));
  await player.togglePlay();
  clock.advance(400);
  await player.updateSettings({ autoPlayMode: 'never' });
  await player.ensureWorldAutoPlay();
  assert.equal(audio.playCalls, 3);
});

test('autoplay gesture unlock reads the current mode, playlist and song', async t => {
  const { music } = makeManagedMusic(t);
  const [first, second] = music.publicPayload().tracks;
  const { createdPlaylist: playlist } = music.createPlaylist({ name: 'Late choice', trackIds: [first.id, second.id] });
  const { player, audio, unlock } = makePlayer(music);
  audio.beforePlay = () => { throw new Error('Activation required'); };
  await player.ensureWorldAutoPlay();
  await player.updateSettings({ autoPlayMode: 'every-entry', autoPlayPlaylistId: playlist.id, autoPlayTrackId: second.id });
  audio.beforePlay = null;
  await unlock();
  const state = music.publicPayload();
  assert.equal(state.playerState.currentTrackId, second.id);
  assert.equal(state.playerState.activePlaylistId, playlist.id);
  assert.equal(state.bootWorldAutoPlayed, false);
});


test('autoplay mode menu supports keyboard and outside click, and the draft commits only on confirmation', async t => {
  const { music } = makeManagedMusic(t);
  const [first, second] = music.publicPayload().tracks;
  const { createdPlaylist: playlist } = music.createPlaylist({ name: 'Commute', trackIds: [second.id] });
  const modal = makePlayer(music);
  await modal.open();
  const control = modal.control;
  const trigger = control('#spm-autoplay-mode-trigger');
  const menu = control('#spm-autoplay-mode-menu');
  const picker = control('#spm-autoplay-picker-trigger');
  const backdrop = control('#spm-autoplay-backdrop');
  const saved = () => music.publicPayload().playerState;
  const key = name => menu.events.get('keydown')({ key: name, preventDefault() {}, stopPropagation() {} });

  trigger.onclick();
  assert.equal(menu.children.length, 3);
  assert.equal(menu.children[0].attributes['aria-selected'], 'true');
  key('End');
  assert.equal(modal.focused, menu.children[2]);
  key('Home');
  key('ArrowDown');
  assert.equal(modal.focused, menu.children[1]);
  key('ArrowUp');
  assert.equal(modal.focused, menu.children[0]);
  modal.documentClick({});
  assert.equal(menu.hidden, true);
  trigger.onclick();
  await menu.children[1].onclick();
  assert.equal(saved().autoPlayMode, 'every-entry');
  assert.equal(picker.hidden, false);

  for (const dismiss of [
    () => modal.escape(),
    () => backdrop.events.get('click')({ target: backdrop }),
    () => modal.backdropClick(),
    () => control('#spm-autoplay-cancel').onclick(),
    () => control('#spm-autoplay-close').onclick(),
  ]) {
    picker.onclick();
    assert.equal(backdrop.hidden, false);
    const choices = control('#spm-autoplay-playlists').children;
    assert.deepEqual(choices.map(option => option.children[0].textContent), ['All local music', 'Starport BGM', 'Commute']);
    choices[2].onclick();
    control('#spm-autoplay-tracks').children[0].onclick();
    assert.match(control('#spm-autoplay-preview').textContent, /Selection: Commute/);
    dismiss();
    assert.equal(backdrop.hidden, true);
    assert.equal(modal.isOpen(), true);
    assert.equal(modal.focused, picker);
    assert.equal(saved().autoPlayPlaylistId, DEFAULT_PLAYLIST_ID);
  }

  picker.onclick();
  const search = control('#spm-autoplay-search');
  search.value = 'no match';
  search.oninput();
  assert.equal(control('#spm-autoplay-tracks').children[0].textContent, 'No matching tracks in this playlist');
  control('#spm-autoplay-playlists').children[2].onclick();
  await control('#spm-autoplay-tracks').children[0].ondblclick();
  assert.equal(saved().autoPlayTrackId, second.id);
  assert.equal(saved().autoPlayPlaylistId, playlist.id);
  assert.equal(saved().currentTrackId, first.id);
  assert.equal(backdrop.hidden, true);
  assert.equal(modal.focused, picker);

  picker.onclick();
  modal.i18n.setLanguage('zh');
  modal.player.emit();
  assert.equal(control('#spm-autoplay-title').textContent, '选择自动播放歌单和歌曲');
  assert.equal(menu.children[1].textContent, '每次进入小星球时自动开始播放音乐');
  control('#spm-autoplay-default').onclick();
  await control('#spm-autoplay-save').onclick();
  assert.equal(saved().autoPlayTrackId, null);

  picker.onclick();
  await modal.player.updateSettings({ autoPlayMode: 'never' });
  assert.equal(picker.hidden, true);
  assert.equal(backdrop.hidden, true);
  assert.equal(modal.focused, trigger);
});

test('autoplay distinguishes an empty playlist from a search miss and saves the empty playlist', async t => {
  const { music } = makeManagedMusic(t);
  const { createdPlaylist: empty } = music.createPlaylist({ name: 'Empty autoplay' });
  const modal = makePlayer(music);
  await modal.open();
  const control = modal.control;
  control('#spm-autoplay-picker-trigger').onclick();

  const search = control('#spm-autoplay-search');
  const tracks = control('#spm-autoplay-tracks');
  const status = () => {
    assert.equal(tracks.childElementCount, 1);
    const [message] = tracks.children;
    assert.equal(message.attributes.role, 'status');
    assert.equal(message.attributes['aria-pressed'], undefined);
    return message.textContent;
  };

  search.value = 'no matching title';
  search.oninput();
  assert.equal(status(), 'No matching tracks in this playlist');
  control('#spm-autoplay-playlists').children.at(-1).onclick();
  assert.equal(search.value, '');
  assert.equal(status(), 'This playlist has no tracks yet');
  search.value = 'no matching title';
  search.oninput();
  assert.equal(status(), 'This playlist has no tracks yet');

  modal.i18n.setLanguage('zh');
  modal.player.emit();
  assert.equal(status(), '该歌单还没有歌曲');
  control('#spm-autoplay-playlists').children[1].onclick();
  search.value = 'no matching title';
  search.oninput();
  assert.equal(status(), '当前歌单没有匹配的歌曲');
  control('#spm-autoplay-playlists').children.at(-1).onclick();
  await control('#spm-autoplay-save').onclick();
  const { playerState } = music.publicPayload();
  assert.equal(playerState.autoPlayPlaylistId, empty.id);
  assert.equal(playerState.autoPlayTrackId, null);
});

test('autoplay anchor protects the default playlist and can move to another playlist', async t => {
  const { music } = makeManagedMusic(t);
  const modal = makePlayer(music);
  await modal.open();
  const actions = modal.control('#spm-pl-actions');
  const del = () => actions.children.find(button => button.textContent === 'Delete playlist');
  assert.equal(del().disabled, true);
  assert.match(del().title, /Choose a different autoplay playlist/);

  await actions.children.find(button => button.textContent === 'Rename').onclick();
  const [name, save] = modal.control('#spm-pl-title-area').children;
  assert.equal(name.value, 'Starport BGM');
  await save.onclick();
  assert.equal(music.publicPayload().playlists[0].customName, false);

  modal.control('#spm-autoplay-picker-trigger').onclick();
  modal.control('#spm-autoplay-playlists').children[0].onclick();
  await modal.control('#spm-autoplay-save').onclick();
  assert.equal(del().disabled, false);
  music.updatePlayerAndSpeaker({ autoPlayPlaylistId: DEFAULT_PLAYLIST_ID });
  await del().onclick();
  assert.match(modal.alerts[0], /Choose a different autoplay playlist/);
});


test('now-playing picker lists only real playlists, translates the default, and preserves focus during playback', async t => {
  const { music } = makeManagedMusic(t);
  const [first, next] = music.publicPayload().tracks;
  music.createPlaylist({ name: 'Commute', trackIds: [next.id] });
  const modal = makePlayer(music);
  await modal.open();
  const trigger = modal.control('#spm-track-pl-trigger');
  const menu = modal.control('#spm-track-pl-menu');
  const options = () => menu.querySelectorAll('button');
  const rows = () => options().map(row => [
    ...row.children.map(child => child.textContent), row.attributes['aria-checked'],
  ]);
  assert.equal(trigger.disabled, false); // Also available before playback starts.
  assert.equal(menu.hidden, true);
  trigger.onclick();
  modal.documentClick(trigger);
  assert.deepEqual(rows(), [['✓', 'Starport BGM', '3', 'true'], ['', 'Commute', '1', 'false']]);
  assert.equal(trigger.attributes['aria-expanded'], 'true');
  assert.equal(trigger.classes.has('in-playlist'), true);
  assert.equal(modal.focused, options()[0]);
  const navigate = key => menu.events.get('keydown')({ key, preventDefault() {}, stopPropagation() {} });
  for (const [key, index] of [['End', 1], ['Home', 0], ['ArrowDown', 1], ['ArrowUp', 0], ['ArrowDown', 1]]) {
    navigate(key);
    assert.equal(modal.focused, options()[index]);
  }

  await modal.player.playTrack(first.id);
  const focusedRow = modal.focused;
  menu.scrollTop = 38;
  modal.audio.currentTime = 44;
  modal.timeUpdate();
  assert.equal(options()[1], focusedRow);
  assert.equal(modal.focused, focusedRow);
  assert.equal(menu.scrollTop, 38);
  assert.equal(modal.control('#spm-time-cur').textContent, '0:44');

  await modal.player.playTrack(next.id);
  assert.equal(options()[1].attributes['aria-checked'], 'true');
  assert.equal(modal.focused, options()[1]);
  assert.equal(menu.scrollTop, 38);
  modal.i18n.setLanguage('zh');
  modal.player.emit();
  assert.deepEqual(rows(), [['✓', '星港默认歌单', '3', 'true'], ['✓', 'Commute', '1', 'true']]);

  const autoplayTrigger = modal.control('#spm-autoplay-mode-trigger');
  const autoplayMenu = modal.control('#spm-autoplay-mode-menu');
  autoplayTrigger.onclick();
  assert.equal(menu.hidden, true);
  assert.equal(autoplayMenu.hidden, false);
  trigger.onclick();
  assert.equal(menu.hidden, false);
  assert.equal(autoplayMenu.hidden, true);
  modal.backdropClick();
  assert.equal(menu.hidden, true);
  assert.equal(modal.isOpen(), true);
  trigger.onclick();
  modal.documentClick(modal.control('#spm-now-title'));
  assert.equal(menu.hidden, true);
  assert.equal(modal.isOpen(), true);
  trigger.onclick();
  modal.escape();
  assert.equal(menu.hidden, true);
  assert.equal(modal.focused, trigger);
  assert.equal(modal.isOpen(), true);
  trigger.onclick();
  modal.close();
  await modal.open();
  assert.equal(menu.hidden, true);
});

test('now-playing picker offers playlist creation and closes when the current track disappears', async t => {
  const { music } = makeManagedMusic(t);
  music.updatePlayerAndSpeaker({ autoPlayPlaylistId: '__all__' });
  music.deletePlaylist({ id: DEFAULT_PLAYLIST_ID });
  const modal = makePlayer(music);
  await modal.open();
  const trigger = modal.control('#spm-track-pl-trigger');
  const menu = modal.control('#spm-track-pl-menu');
  trigger.onclick();
  assert.equal(menu.children[1].textContent, 'No playlists yet');
  assert.equal(trigger.classes.has('in-playlist'), false);
  const create = menu.querySelector('button');
  assert.equal(create.textContent, '＋ New playlist');
  create.onclick();
  assert.equal(menu.hidden, true);
  assert.equal(modal.control('#spm-new-pl-box').hidden, false);
  assert.equal(modal.focused, modal.control('#spm-new-pl-input'));

  trigger.onclick();
  for (const track of music.publicPayload().tracks) music.deleteTrack({ id: track.id });
  modal.player.applyServerPayload(music.publicPayload());
  assert.equal(trigger.disabled, true);
  assert.equal(trigger.attributes['aria-expanded'], 'false');
  assert.equal(menu.hidden, true);
  trigger.onclick();
  assert.equal(menu.hidden, true);
});

for (const mode of ['managed', 'folder']) {
  test(`now-playing picker edits ${mode} membership without interrupting playback`, async t => {
    const fixture = mode === 'folder' ? makePlaylistSelection(t) : makeManagedMusic(t);
    const { music } = fixture;
    const initial = music.publicPayload();
    const [track, next] = initial.tracks;
    const { createdPlaylist: { id } } = music.createPlaylist({ name: 'Commute' });
    const activePlaylistId = fixture.id || DEFAULT_PLAYLIST_ID;
    const writes = [];
    const modal = makePlayer(music, undefined, async patch => { writes.push(patch); });
    await modal.open();
    await modal.player.playTrack(track.id, { playlistId: activePlaylistId });
    modal.audio.currentTime = 44;
    const sidebar = modal.control('#spm-playlist-list');
    const sidebarEntry = () => sidebar.children.find(row => row.children[0].textContent === 'Commute');
    sidebarEntry().onclick();
    modal.control('#spm-track-pl-trigger').onclick();
    const menu = modal.control('#spm-track-pl-menu');
    const row = () => menu.querySelectorAll('button').find(option => option.dataset.playlistId === id);
    const trackList = modal.control('#spm-track-list');
    const playlistTracks = () => music.publicPayload().playlists.find(pl => pl.id === id).trackIds;
    const savedFile = () => readFileSync(join(initial.library.root, 'Commute.m3u8'), 'utf8');

    row().focus();
    const add = row().onclick();
    assert.equal(row().attributes['aria-disabled'], 'true');
    await row().onclick();
    await add;
    assert.deepEqual(writes, [{ id, addTrackId: track.id }]);
    assert.deepEqual(playlistTracks(), [track.id]);
    if (mode === 'folder') assert.ok(savedFile().split(/\r?\n/).includes(track.relPath));
    assert.equal(row().attributes['aria-checked'], 'true');
    assert.equal(row().attributes['aria-disabled'], 'false');
    assert.equal(row().children[2].textContent, '1');
    assert.equal(sidebarEntry().children[1].textContent, '1');
    assert.ok(trackList.children.some(child => child.className?.includes('sp-track-row')));
    assert.equal(modal.focused, row());

    await row().onclick();
    assert.deepEqual(writes[1], { id, removeTrackId: track.id });
    assert.deepEqual(playlistTracks(), []);
    if (mode === 'folder') assert.ok(!savedFile().includes(track.relPath));
    assert.equal(row().attributes['aria-checked'], 'false');
    assert.equal(row().children[2].textContent, '0');
    assert.equal(sidebarEntry().children[1].textContent, '0');
    assert.ok(!trackList.children.some(child => child.className?.includes('sp-track-row')));
    assert.equal(menu.hidden, false);
    assert.equal(modal.player.isPlaying(), true);
    assert.equal(modal.audio.playCalls, 1);
    assert.equal(modal.audio.currentTime, 44);
    assert.equal(modal.player.playerState.activePlaylistId, activePlaylistId);
    assert.equal(music.publicPayload().playerState.activePlaylistId, activePlaylistId);

    music.deletePlaylist({ id });
    await row().onclick();
    assert.deepEqual(modal.alerts, ['Playlist not found']);
    assert.equal(row().attributes['aria-disabled'], 'false');
    await modal.player.playTrack(next.id);
    assert.equal(modal.player.getCurrentTrack().id, next.id);
  });
}

test('a playlist edit in flight keeps the newer playback selection and its progress', async t => {
  const { music } = makeManagedMusic(t);
  const [first, next] = music.publicPayload().tracks;
  const { createdPlaylist: { id } } = music.createPlaylist({ name: 'Commute' });
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const modal = makePlayer(music, undefined, async () => {
    started.resolve();
    await release.promise;
  });
  await modal.open();
  await modal.player.playTrack(first.id, { playlistId: DEFAULT_PLAYLIST_ID });
  modal.control('#spm-track-pl-trigger').onclick();
  const menu = modal.control('#spm-track-pl-menu');
  const saving = menu.querySelectorAll('button').find(row => row.dataset.playlistId === id).onclick();
  await started.promise;
  const playing = modal.player.playTrack(next.id, { playlistId: '__all__' });
  modal.audio.currentTime = 12;
  const nextSource = modal.audio.src;
  release.resolve();
  await Promise.all([saving, playing]);
  assert.equal(modal.player.getCurrentTrack().id, next.id);
  assert.equal(modal.player.playerState.activePlaylistId, '__all__');
  assert.equal(modal.audio.src, nextSource);
  assert.equal(modal.audio.currentTime, 12);
  assert.deepEqual(music.publicPayload().playlists.find(pl => pl.id === id).trackIds, [first.id]);
});

function trackRowMenu(modal, index = 0) {
  const row = modal.control('#spm-track-list').children[index];
  const trigger = row.children[2].children.at(-1);
  let stopped = false;
  trigger.onclick({ stopPropagation() { stopped = true; } });
  assert.equal(stopped, true);
  return { trigger, menu: modal.control('#spm-row-menu'), ops: row.children[2] };
}

function menuKey(menu, key) {
  menu.events.get('keydown')({ key, preventDefault() {}, stopPropagation() {} });
}

test('a long track playlist menu keeps its CSS height cap and flips above the bottom row', async t => {
  const { music } = makeManagedMusic(t);
  for (let index = 0; index < 15; index++) music.createPlaylist({ name: `Playlist ${index}` });
  const modal = makePlayer(music);
  await modal.open();

  const card = modal.control('#spm-card');
  Object.assign(card, {
    clientLeft: 1, clientTop: 1,
    getBoundingClientRect: () => ({ left: 170, right: 1030, top: 60, bottom: 740 }),
  });
  modal.control('#spm-footer').getBoundingClientRect = () => ({ top: 626 });
  const trackRows = modal.control('#spm-track-list').children;
  const bottomRowIndex = trackRows.length - 1;
  const trigger = trackRows[bottomRowIndex].children[2].children.at(-1);
  const triggerBox = { right: 1005, top: 550, bottom: 575 };
  trigger.getBoundingClientRect = () => triggerBox;
  const menu = modal.control('#spm-row-menu');
  menu.style = {};
  // Like CSS, an inline height limit overrides the stylesheet limit.
  menu.getBoundingClientRect = () => {
    const contentHeight = menu.children.length * 32;
    const height = Math.min(contentHeight, parseFloat(menu.style.maxHeight || '260'));
    const top = card.getBoundingClientRect().top + card.clientTop + parseFloat(menu.style.top || '0');
    return { width: 236, height, bottom: top + height };
  };

  trackRowMenu(modal, bottomRowIndex);
  menu.querySelectorAll('button')[2].onclick();
  assert.equal(menu.querySelectorAll('button').filter(button => button.dataset.playlistId).length, 16);
  assert.equal(menu.style.maxHeight, '');
  assert.equal(menu.getBoundingClientRect().height, 260);
  assert.equal(menu.getBoundingClientRect().bottom, triggerBox.top - 5);
});

for (const mode of ['folder', 'managed']) {
  test(`track actions and playlist membership work in ${mode} without changing current playback`, async t => {
    const { music, id = DEFAULT_PLAYLIST_ID } = mode === 'folder' ? makePlaylistSelection(t) : makeManagedMusic(t);
    const { createdPlaylist: target } = music.createPlaylist({ name: 'Commute' });
    const [first, second] = music.publicPayload().tracks;
    const modal = makePlayer(music);
    await modal.open();
    await modal.player.playTrack(first.id, { playlistId: id });
    modal.audio.currentTime = 42;
    const sidebar = modal.control('#spm-playlist-list');
    sidebar.children[0].onclick();
    const { menu, trigger, ops } = trackRowMenu(modal, 1);
    const buttons = () => menu.querySelectorAll('button');
    assert.deepEqual(ops.children.map(button => button.textContent), ['…']);
    assert.equal(trigger.attributes['aria-label'], 'More actions');
    assert.equal(trigger.attributes['aria-haspopup'], 'menu');
    assert.equal(trigger.attributes['aria-controls'], 'spm-row-menu');
    assert.equal(trigger.attributes['aria-expanded'], 'true');
    assert.deepEqual(buttons().map(button => button.textContent), [
      'Play next', 'Add to queue', 'Add to playlist', ...(mode === 'folder' ? ['Delete file'] : ['Rename', 'Delete']),
    ]);
    assert.match(buttons().at(-1).className, /danger/);
    assert.equal(modal.focused, buttons()[0]);
    for (const [key, position] of [['End', -1], ['Home', 0], ['ArrowDown', 1], ['ArrowUp', 0]]) {
      menuKey(menu, key);
      assert.equal(modal.focused, buttons().at(position));
    }
    buttons()[2].onclick();
    assert.equal(buttons()[0].textContent, '‹ Back');
    const option = () => buttons().find(button => button.dataset.playlistId === target.id);
    assert.equal(buttons().some(button => button.dataset.playlistId === '__all__'), false);
    assert.equal(buttons()[1].children[1].textContent, 'Starport BGM');
    option().focus();
    menu.scrollTop = 23;
    const sameOption = option();
    modal.timeUpdate();
    assert.equal(option(), sameOption);
    assert.equal(modal.focused, sameOption);
    await option().onclick();
    assert.equal(menu.scrollTop, 23);
    assert.equal(modal.focused, option());
    assert.deepEqual(music.publicPayload().playlists.find(pl => pl.id === target.id).trackIds, [second.id]);
    assert.equal(option().attributes['aria-checked'], 'true');
    await option().onclick();
    assert.equal(option().attributes['aria-checked'], 'false');
    assert.deepEqual(music.publicPayload().playlists.find(pl => pl.id === target.id).trackIds, []);
    assert.equal(modal.player.isPlaying(), true);
    assert.equal(modal.audio.playCalls, 1);
    assert.equal(modal.audio.currentTime, 42);
    assert.equal(modal.player.getCurrentTrack().id, first.id);
    assert.equal(modal.player.playerState.activePlaylistId, id);

    modal.i18n.setLanguage('zh');
    modal.player.emit();
    assert.equal(buttons()[0].textContent, '‹ 返回');
    assert.equal(buttons()[1].children[1].textContent, '星港默认歌单');
    menuKey(menu, 'ArrowLeft');
    assert.equal(modal.focused.textContent, '添加到歌单');
    const activeTrigger = modal.control('#spm-track-list').children[1].children[2].children.at(-1);
    modal.escape();
    assert.equal(menu.hidden, true);
    assert.equal(modal.focused, activeTrigger);
    assert.equal(modal.isOpen(), true);

    const sourceName = mode === 'folder' ? 'since 20261202' : '星港默认歌单';
    sidebar.children.find(row => row.children[0].textContent.endsWith(sourceName)).onclick();
    const custom = trackRowMenu(modal);
    assert.deepEqual(custom.ops.children.map(button => button.textContent), ['↑', '↓', '移出歌单', '…']);
    assert.deepEqual(buttons().map(button => button.textContent), [
      '下一首播放', '加入播放队列', '添加到歌单', ...(mode === 'folder' ? ['删除文件'] : []),
    ]);
    trackRowMenu(modal);
    assert.equal(menu.hidden, true);
  });
}

test('track menu switches rows, dismisses independently, and offers playlist creation', async t => {
  const { music } = makeManagedMusic(t);
  music.updatePlayerAndSpeaker({ autoPlayPlaylistId: '__all__' });
  music.deletePlaylist({ id: DEFAULT_PLAYLIST_ID });
  const modal = makePlayer(music);
  await modal.open();
  const { menu, trigger } = trackRowMenu(modal);
  const buttons = () => menu.querySelectorAll('button');
  const list = modal.control('#spm-track-list');
  buttons()[2].onclick();
  const second = trackRowMenu(modal, 1);
  assert.equal(trigger.attributes['aria-expanded'], 'false');
  assert.equal(second.trigger.attributes['aria-expanded'], 'true');
  assert.equal(buttons()[0].textContent, 'Play next');
  assert.equal(modal.audio.playCalls, 0);
  buttons()[2].onclick();
  assert.equal(menu.children[1].textContent, 'No playlists yet');
  buttons()[1].onclick();
  assert.equal(menu.hidden, true);
  const input = modal.control('#spm-new-pl-input');
  assert.equal(modal.focused, input);
  input.value = 'Commute';
  await modal.control('#spm-new-pl-save').onclick();
  assert.equal(music.publicPayload().playlists[0].name, 'Commute');

  const browseAll = () => modal.control('#spm-playlist-list').children[0].onclick();
  browseAll();
  for (const target of ['#spm-autoplay-mode-menu', '#spm-track-pl-menu', '#spm-queue-menu']) {
    trackRowMenu(modal);
    modal.control(target.replace(/-menu$/, '-trigger')).onclick();
    assert.equal(menu.hidden, true);
    assert.equal(modal.control(target).hidden, false);
    trackRowMenu(modal);
    assert.equal(modal.control(target).hidden, true);
    assert.equal(menu.hidden, false);
    modal.backdropClick();
    assert.equal(menu.hidden, true);
    assert.equal(modal.isOpen(), true);
  }
  for (const dismiss of [
    () => modal.documentClick(modal.control('#spm-now-title')),
    () => { list.scrollTop = 10; list.events.get('scroll')(); },
    () => modal.control('#spm-track-search').oninput(),
    browseAll,
    () => modal.close(),
  ]) {
    trackRowMenu(modal);
    dismiss();
    assert.equal(menu.hidden, true);
  }
});

test('playlist edits in flight are locked per track and playlist', async t => {
  const { music } = makeManagedMusic(t);
  const { createdPlaylist: target } = music.createPlaylist({ name: 'Commute' });
  const [first, second] = music.publicPayload().tracks;
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const modal = makePlayer(music, undefined, async patch => {
    if (patch.addTrackId !== first.id) return;
    entered.resolve();
    await release.promise;
  });
  await modal.open();
  const edit = index => {
    const { menu } = trackRowMenu(modal, index);
    menu.querySelectorAll('button')[2].onclick();
    return menu.querySelectorAll('button').find(button => button.dataset.playlistId === target.id);
  };
  const firstEdit = edit(0).onclick();
  await entered.promise;
  const secondOption = edit(1);
  assert.equal(secondOption.attributes['aria-disabled'], 'false');
  const secondEdit = secondOption.onclick();
  assert.equal(secondOption.attributes['aria-disabled'], 'true');
  release.resolve();
  await Promise.all([firstEdit, secondEdit]);
  assert.deepEqual(music.publicPayload().playlists.find(pl => pl.id === target.id).trackIds, [first.id, second.id]);
});

test('track menu confirms disk deletion and prunes the queue when a track disappears', async t => {
  const { music, next } = makePlaylistSelection(t);
  const path = join(music.publicPayload().library.root, next.relPath);
  const modal = makePlayer(music);
  await modal.open();
  modal.control('#spm-playlist-list').children[0].onclick();
  const { menu } = trackRowMenu(modal, 1);
  modal.acceptDelete(false);
  await menu.querySelectorAll('button').at(-1).onclick();
  assert.equal(menu.hidden, true);
  assert.equal(existsSync(path), true);
  assert.match(modal.confirmations[0], /permanently deleted from disk/);
  modal.player.addToQueue(next.id);
  modal.player.playNext(next.id);
  modal.acceptDelete(true);
  trackRowMenu(modal, 1);
  await menu.querySelectorAll('button').at(-1).onclick();
  assert.equal(existsSync(path), false);
  assert.equal(modal.player.getQueue().length, 0);

  trackRowMenu(modal);
  const trackId = music.publicPayload().tracks[0].id;
  await modal.player.deleteTrack(trackId, { deleteFile: true });
  assert.equal(menu.hidden, true);
});

test('queue actions keep the playlist, consume duplicates in order, and resume after the anchor', async t => {
  const { music } = makeManagedMusic(t);
  const [first, second, outside] = music.publicPayload().tracks;
  const { createdPlaylist: anchor } = music.createPlaylist({ name: 'Commute', trackIds: [first.id, second.id] });
  const modal = makePlayer(music);
  const { player, audio } = modal;
  await modal.open();
  await player.playTrack(first.id, { playlistId: anchor.id });
  audio.currentTime = 42;
  assert.equal(player.addToQueue('missing'), false);
  player.playNext(outside.id);
  player.playNext(first.id);
  player.addToQueue(outside.id);
  const queue = player.getQueue();
  assert.deepEqual(Array.from(queue, item => item.trackId), [first.id, outside.id, outside.id]);
  assert.equal(new Set(queue.map(item => item.uid)).size, 3);
  assert.equal(audio.currentTime, 42);
  assert.equal(player.playerState.activePlaylistId, anchor.id);

  for (const expected of [first, outside, outside, second]) {
    await player.stepTrack(1);
    assert.equal(player.getCurrentTrack().id, expected.id);
    assert.equal(audio.currentTime, 0);
    assert.equal(player.playerState.activePlaylistId, anchor.id);
    assert.equal(music.publicPayload().playerState.activePlaylistId, anchor.id);
    audio.currentTime = 42;
  }
  assert.equal(player.getQueue().length, 0);
});

test('queue history returns to the anchor, while single loop consumes only manual next', async t => {
  const { music } = makeManagedMusic(t);
  const [first, second, third] = music.publicPayload().tracks;
  const { createdPlaylist: anchor } = music.createPlaylist({ name: 'Commute', trackIds: [second.id, third.id] });
  const { player, audio, open, endTrack, control } = makePlayer(music);
  await open();
  await player.playTrack(second.id, { playlistId: anchor.id });
  await player.updateSettings({ playMode: 'single' });
  player.addToQueue(first.id);
  player.addToQueue(first.id);
  player.addToQueue(third.id);
  audio.currentTime = 32;
  await endTrack();
  assert.equal(audio.loop, true);
  assert.equal(audio.currentTime, 0);
  assert.equal(player.getQueue().length, 3);
  await control('#spm-next-btn').onclick();
  await control('#spm-next-btn').onclick();
  for (const [index, expected] of [first, second, third].entries()) {
    await control('#spm-prev-btn').onclick();
    assert.equal(player.getCurrentTrack().id, expected.id, `Previous step ${index}`);
    assert.equal(player.playerState.activePlaylistId, anchor.id);
  }
  await player.updateSettings({ playMode: 'sequence' });
  await endTrack();
  assert.equal(player.getQueue().length, 0);
  player.addToQueue(first.id);
  control('#spm-playlist-list').children[0].onclick();
  await control('#spm-track-list').children[1].onclick();
  assert.equal(player.playerState.activePlaylistId, '__all__');
  assert.equal(player.getQueue().length, 1);
  await control('#spm-play-playlist').onclick();
  await player.stepTrack(1);
  await player.stepTrack(1);
  assert.equal(player.getCurrentTrack().id, second.id);
});

test('rescan discards a deleted queue entry and skips a deleted resume track', async t => {
  const { music } = makePlaylistSelection(t);
  const { tracks: [first, second, third], library } = music.publicPayload();
  const { createdPlaylist: anchor } = music.createPlaylist({ name: 'Commute', trackIds: [first.id, second.id] });
  const { player, open } = makePlayer(music);
  await open();
  await player.playTrack(first.id, { playlistId: anchor.id });
  player.addToQueue(third.id);
  player.addToQueue(first.id);
  await player.stepTrack(1);
  rmSync(join(library.root, first.relPath));
  await player.rescanLibrary();
  assert.equal(player.getQueue().length, 0);
  await player.stepTrack(1);
  assert.equal(player.getCurrentTrack().id, second.id);
  assert.equal(player.playerState.activePlaylistId, anchor.id);
});

test('queue popup lists, plays, removes and clears pending tracks with feedback', async t => {
  const { music } = makeManagedMusic(t);
  const modal = makePlayer(music);
  await modal.open();
  const [first, second, third] = music.publicPayload().tracks;
  const menu = modal.control('#spm-queue-menu');
  const trigger = modal.control('#spm-queue-trigger');
  const count = modal.control('#spm-queue-count');
  const status = modal.control('#spm-feedback');
  trackRowMenu(modal, 1).menu.querySelectorAll('button')[1].onclick();
  assert.match(status.textContent, /Added to queue/);
  trackRowMenu(modal, 2).menu.querySelectorAll('button')[0].onclick();
  assert.match(status.textContent, /Playing next/);
  assert.equal(count.textContent, '2');
  assert.equal(modal.audio.playCalls, 0);
  trigger.onclick();
  const songs = () => menu.children.slice(1).map(row => row.children[0].textContent);
  assert.deepEqual(songs(), [third.title, second.title]);
  menu.children[1].children[1].onclick();
  assert.deepEqual(songs(), [second.title]);
  await menu.children[1].children[0].onclick();
  assert.equal(menu.hidden, true);
  assert.equal(modal.player.getCurrentTrack().id, second.id);
  assert.equal(count.hidden, true);

  modal.player.addToQueue(first.id);
  trigger.onclick();
  menu.children[0].onclick();
  assert.equal(count.hidden, true);
  assert.equal(menu.children[0].textContent, 'The play queue is empty');
  modal.escape();
  assert.equal(menu.hidden, true);
  assert.equal(modal.focused, trigger);
  modal.close();
});

test('binding a folder makes Starport BGM immediately visible and playable alongside local files', async t => {
  const { music } = makeManagedMusic(t);
  const root = makeLibrary();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = readdirSync(root);
  const bound = music.bindLibrary({ root });
  const [playlist] = bound.playlists;
  const builtinIds = BUILTIN_TRACKS.map(track => track.id);
  assert.equal(bound.playerState.autoPlayPlaylistId, DEFAULT_PLAYLIST_ID);
  assert.equal(bound.playerState.playMode, 'sequence');
  assert.equal(bound.playerState.autoPlayInWorld, false);
  assert.equal(bound.library.trackCount, 3);
  assert.equal(playlist.id, DEFAULT_PLAYLIST_ID);
  assert.equal(playlist.builtin, true);
  assert.equal(playlist.customName, false);
  assert.equal(playlist.file, undefined);
  assert.deepEqual(playlist.trackIds, builtinIds);
  assert.deepEqual(bound.tracks.filter(track => track.builtin).map(track => track.relPath), [undefined, undefined, undefined]);

  for (const id of builtinIds) {
    const request = { url: new URL('http://localhost/api/music/stream?id=' + id) };
    const get = () => music.handle('/api/music/stream', 'GET', async () => ({}), request);
    const full = await get();
    assert.equal(full.status, 200);
    assert.equal(full.headers['Content-Type'], 'audio/mp4');
    assert.equal(full.body.toString('ascii', 4, 8), 'ftyp');
    request.headers = { range: 'bytes=4-11' };
    const range = await get();
    assert.equal(range.status, 206);
    assert.equal(range.headers['Content-Range'], 'bytes 4-11/' + full.body.length);
    assert.deepEqual(range.body, full.body.subarray(4, 12));
  }

  const modal = makePlayer(music);
  await modal.open();
  const sidebar = modal.control('#spm-playlist-list');
  const actions = modal.control('#spm-pl-actions');
  const labels = () => sidebar.children.map(button => button.children.map(child => child.textContent));
  assert.deepEqual(labels(), [['All local music', '3'], [DEFAULT_PLAYLIST_NAME_EN, '3']]);
  assert.match(modal.control('#spm-speaker-badge').textContent, /\(3 tracks\)/);
  assert.equal(modal.control('#spm-track-list').childElementCount, bound.library.trackCount);
  assert.equal(actions.childElementCount, 0);
  assert.deepEqual(Array.from(modal.player.getPlaylistTracks('missing'), track => track.id), bound.tracks.slice(0, 3).map(track => track.id));
  assert.equal(modal.control('#spm-autoplay-picker-trigger').hidden, true);
  await modal.player.updateSettings({ autoPlayMode: 'boot-first' });
  modal.control('#spm-autoplay-picker-trigger').onclick();
  assert.deepEqual(modal.control('#spm-autoplay-playlists').children.map(option => option.children[1].textContent), ['3', '3']);
  modal.escape();
  modal.i18n.setLanguage('zh');
  modal.player.emit();
  assert.deepEqual(labels(), [['全部本地音乐', '3'], [DEFAULT_PLAYLIST_NAME, '3']]);
  sidebar.children[1].onclick();
  await modal.control('#spm-play-playlist').onclick();
  assert.equal(modal.player.getCurrentTrack().id, builtinIds[0]);
  assert.equal(modal.player.playerState.activePlaylistId, DEFAULT_PLAYLIST_ID);
  assert.equal(modal.player.isPlaying(), true);
  await modal.endTrack();
  assert.equal(modal.player.getCurrentTrack().id, builtinIds[1]);
  assert.deepEqual(readdirSync(root), before);
});

for (const disconnected of [false, true]) {
  test('default folder autoplay works with ' + (disconnected ? 'a disconnected folder' : 'an empty folder'), async t => {
    const { music, restart } = makeManagedMusic(t);
    const root = mkdtempSync(join(tmpdir(), 'sp-music-empty-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    music.bindLibrary({ root });
    music.updatePlayerAndSpeaker({ autoPlayInWorld: true });
    if (disconnected) rmSync(root, { recursive: true });
    const cold = restart();
    const state = cold.rescanLibrary();
    assert.equal(!!state.library.error, disconnected);
    assert.equal(state.library.trackCount, 0);
    assert.equal(state.playlists[0].id, DEFAULT_PLAYLIST_ID);
    const { player, audio, endTrack } = makePlayer(cold);
    await player.ensureWorldAutoPlay({ speakerId: 'speaker' });
    assert.equal(audio.playCalls, 1);
    assert.equal(player.getCurrentTrack().id, BUILTIN_TRACKS[0].id);
    assert.equal(cold.streamTrack(BUILTIN_TRACKS[0].id).status, 200);
    assert.equal(cold.streamTrack(BUILTIN_TRACKS[0].id, { headers: { range: 'bytes=0-15' } }).status, 206);
    assert.equal(cold.publicPayload().speakerBindings.speaker.playlistId, DEFAULT_PLAYLIST_ID);
    await endTrack();
    assert.equal(player.getCurrentTrack().id, BUILTIN_TRACKS[1].id);

    cold.updatePlayerAndSpeaker({ autoPlayPlaylistId: '__all__' });
    const next = restart();
    const empty = makePlayer(next);
    await empty.player.ensureWorldAutoPlay();
    assert.equal(empty.audio.playCalls, 0);
    assert.equal(next.publicPayload().bootWorldAutoPlayed, false);
    assert.equal(empty.player.playbackOrder('__all__').length, 0);
  });
}

test('folder playlist edits, uploads and track deletions persist in settings', t => {
  const { music, restart, store } = makeManagedMusic(t);
  const root = makeLibrary();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = readdirSync(root);
  const { tracks: [external] } = music.bindLibrary({ root });
  const id = DEFAULT_PLAYLIST_ID;
  const [first, second, third] = BUILTIN_TRACKS.map(track => track.id);
  const renamed = music.updatePlaylist({ id, name: '晚间原声' });
  assert.equal(renamed.updatedPlaylistId, id);
  assert.equal(renamed.playerState.autoPlayPlaylistId, id);
  assert.equal(renamed.playlists[0].name, '晚间原声');
  assert.equal(renamed.playlists[0].customName, true);
  music.updatePlaylist({ id, addTrackId: external.id });
  music.updatePlaylist({ id, trackIds: [third, first, external.id, second] });
  music.updatePlaylist({ id, removeTrackId: first });
  const { uploadedTrack } = music.uploadSingle({
    filename: 'new.mp3', durationSec: 21.5, playlistId: id, dataBase64: AUDIO_BYTES.toString('base64'),
  });
  assert.equal(uploadedTrack.durationSec, 21.5);
  const cold = restart();
  assert.deepEqual(cold.publicPayload().playlists[0].trackIds, [third, external.id, second, uploadedTrack.id]);
  assert.throws(() => cold.deleteTrack({ id: second, deleteFile: true }), { status: 400, message: /内置原声.*不能删除文件/ });
  cold.updatePlayerAndSpeaker({ currentTrackId: uploadedTrack.id });
  cold.deleteTrack({ id: uploadedTrack.id, deleteFile: true });
  assert.deepEqual(restart().publicPayload().playlists[0].trackIds, [third, external.id, second]);
  const config = store.raw.get('music.library.v2');
  assert.equal(config.playerState.currentTrackId, null);
  assert.equal(config.durations[uploadedTrack.id], undefined);
  assert.deepEqual(readdirSync(root), before);
});

test('deleting and restoring the folder default playlist preserves the autoplay choice and writes no external files', async t => {
  const { music, restart } = makeManagedMusic(t);
  const root = makeLibrary();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = readdirSync(root);
  music.bindLibrary({ root });
  const id = DEFAULT_PLAYLIST_ID;
  const [first, second, third] = BUILTIN_TRACKS.map(track => track.id);
  music.updatePlayerAndSpeaker({ autoPlayPlaylistId: id, activePlaylistId: id, speakerId: 'speaker' });
  music.updatePlaylist({ id, name: '夜间音乐', trackIds: [third, first] });
  const restored = music.restoreBuiltinTrack().playlists[0];
  assert.equal(restored.name, '夜间音乐');
  assert.equal(restored.customName, true);
  assert.deepEqual(restored.trackIds, [third, first, second]);
  assert.throws(() => music.deletePlaylist({ id }), { status: 400, message: /先切换自动播放/ });
  music.updatePlayerAndSpeaker({ autoPlayPlaylistId: '__all__' });
  const deleted = music.deletePlaylist({ id });
  assert.equal(deleted.playerState.activePlaylistId, '__all__');
  assert.equal(deleted.speakerBindings.speaker.playlistId, '__all__');
  const cold = restart();
  assert.deepEqual(cold.rescanLibrary().playlists, []);
  const modal = makePlayer(cold);
  await modal.open();
  const actions = modal.control('#spm-pl-actions');
  const [restore] = actions.children;
  assert.equal(restore.textContent, 'Restore Starport BGM');
  assert.match(restore.title, /separate from your external music folder/);
  await restore.onclick();
  assert.equal(actions.childElementCount, 0);
  const state = restart().publicPayload();
  assert.equal(state.playerState.autoPlayPlaylistId, '__all__');
  assert.equal(state.playlists[0].name, DEFAULT_PLAYLIST_NAME);
  assert.equal(state.playlists[0].customName, false);
  assert.deepEqual(state.playlists[0].trackIds, [first, second, third]);
  assert.deepEqual(readdirSync(root), before);
});

test('changing or disconnecting the folder keeps the saved built-in playlist', t => {
  const { music, restart, store } = makeManagedMusic(t);
  const root = makeLibrary();
  const disconnectedPath = root + '-disconnected';
  const other = mkdtempSync(join(tmpdir(), 'sp-music-other-'));
  t.after(() => {
    for (const path of [root, disconnectedPath, other]) rmSync(path, { recursive: true, force: true });
  });
  const key = 'music.library.v2';
  store.setSetting(key, { version: 2, root });
  const old = music.publicPayload();
  assert.equal(old.playerState.autoPlayPlaylistId, DEFAULT_PLAYLIST_ID);
  const [external] = old.tracks;
  const [first, second] = BUILTIN_TRACKS;
  const trackIds = [second.id, external.id, first.id];
  const id = DEFAULT_PLAYLIST_ID;
  store.setSetting(key, {
    ...store.raw.get(key),
    builtinPlaylist: { ...old.playlists[0], name: '尘歌暖居 · 默认歌单', trackIds },
  });
  assert.equal(music.publicPayload().playlists[0].name, DEFAULT_PLAYLIST_NAME);
  renameSync(root, disconnectedPath);
  const unavailable = music.updatePlaylist({ id, name: '移动中' });
  assert.ok(unavailable.library.error);
  assert.deepEqual(unavailable.playlists[0].trackIds, [second.id, first.id]);
  assert.deepEqual(store.raw.get(key).builtinPlaylist.trackIds, trackIds);
  const switched = music.bindLibrary({ root: other });
  assert.equal(switched.playlists[0].name, '移动中');
  assert.deepEqual(switched.playlists[0].trackIds, [second.id, first.id]);
  renameSync(disconnectedPath, root);
  const rebound = music.bindLibrary({ root });
  assert.deepEqual(rebound.playlists[0].trackIds, trackIds);
  music.updatePlayerAndSpeaker({ autoPlayPlaylistId: '__all__' });
  music.deletePlaylist({ id });
  assert.deepEqual(music.bindLibrary({ root: other }).playlists, []);
  assert.deepEqual(restart().publicPayload().playlists, []);
  assert.deepEqual(readdirSync(other), []);
});

test('legacy external default IDs stay separate and external playlists can reference built-ins in order', t => {
  const { music, restart } = makeManagedMusic(t);
  const root = makeLibrary();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, '旧歌单.m3u8');
  const path = '001 周杰伦 - 晴天.mp3';
  const oldContents = '#EXTM3U\n#STARPORT-ID:pl_cozy_default\n' + path + '\n';
  writeFileSync(file, oldContents);
  const before = readdirSync(root);
  const bound = music.bindLibrary({ root });
  const [defaults, legacy] = bound.playlists;
  assert.equal(defaults.id, DEFAULT_PLAYLIST_ID);
  assert.notEqual(legacy.id, DEFAULT_PLAYLIST_ID);
  assert.equal(readFileSync(file, 'utf8'), oldContents);
  const [external] = legacy.trackIds;
  const [first, second] = BUILTIN_TRACKS.map(track => track.id);
  music.updatePlaylist({ id: legacy.id, addTrackId: first });
  music.updatePlaylist({ id: legacy.id, trackIds: [second, external, first] });
  const expected = ['#EXTM3U', '#STARPORT-ID:' + legacy.id, '#STARPORT-BUILTIN:' + second, path, '#STARPORT-BUILTIN:' + first, ''].join('\n');
  assert.equal(readFileSync(file, 'utf8'), expected);
  writeFileSync(file, expected + '#STARPORT-BUILTIN:invalid\n');
  assert.deepEqual(music.rescanLibrary().playlists[1].trackIds, [second, external, first]);
  const cold = restart();
  assert.deepEqual(cold.publicPayload().playlists[1].trackIds, [second, external, first]);
  cold.updatePlaylist({ id: legacy.id, removeTrackId: second });
  assert.deepEqual(restart().publicPayload().playlists[1].trackIds, [external, first]);
  assert.deepEqual(readdirSync(root), before);
  cold.deleteTrack({ id: external, deleteFile: true });
  assert.deepEqual(restart().publicPayload().playlists[1].trackIds, [first]);
  assert.ok(!readFileSync(file, 'utf8').includes(path));
});

test('folder playlist controls move both kinds of tracks between playlists and hide built-in file deletion', async t => {
  const { music } = makeManagedMusic(t);
  const root = makeLibrary();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { tracks: [external] } = music.bindLibrary({ root });
  const { createdPlaylist: custom } = music.createPlaylist({ name: 'Commute' });
  const modal = makePlayer(music);
  await modal.open();
  const sidebar = modal.control('#spm-playlist-list');
  const builtin = BUILTIN_TRACKS[0];
  const tracksIn = id => music.publicPayload().playlists.find(p => p.id === id).trackIds;
  const choose = (menu, id) => menu.querySelectorAll('button').find(option => option.dataset.playlistId === id).onclick();

  let { menu } = trackRowMenu(modal);
  menu.children[2].onclick();
  await choose(menu, DEFAULT_PLAYLIST_ID);
  assert.equal(tracksIn(DEFAULT_PLAYLIST_ID).at(-1), external.id);

  sidebar.children[1].onclick();
  ({ menu } = trackRowMenu(modal, 3));
  assert.equal(menu.children.at(-1).textContent, 'Delete file');
  ({ menu } = trackRowMenu(modal));
  assert.deepEqual(menu.children.map(child => child.textContent), ['Play next', 'Add to queue', 'Add to playlist']);
  menu.children[2].onclick();
  await choose(menu, custom.id);
  assert.deepEqual(tracksIn(custom.id), [builtin.id]);
  await choose(menu, custom.id);
  assert.deepEqual(tracksIn(custom.id), []);
  modal.escape();

  await modal.control('#spm-play-playlist').onclick();
  modal.control('#spm-track-pl-trigger').onclick();
  await choose(modal.control('#spm-track-pl-menu'), custom.id);
  assert.deepEqual(tracksIn(custom.id), [builtin.id]);
  modal.escape();
  modal.control('#spm-pl-actions').children[0].onclick();
  const picker = modal.control('#spm-add-picker');
  const chip = () => picker.querySelectorAll('button').find(button => button.textContent.endsWith(external.title));
  await chip().onclick();
  assert.equal(tracksIn(DEFAULT_PLAYLIST_ID).includes(external.id), false);
  await chip().onclick();
  assert.equal(tracksIn(DEFAULT_PLAYLIST_ID).at(-1), external.id);
});

test('explicitly anchoring a headerless external playlist pins its ID through renames and restart', t => {
  const { music, restart } = makeManagedMusic(t);
  const root = makeLibrary();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const contents = '\uFEFF#EXTM3U\r\n#EXTINF:10,Original title\r\n001 周杰伦 - 晴天.mp3\r\n';
  const path = join(root, 'Commute.m3u8');
  writeFileSync(path, contents);
  const { playlists: [, { id }] } = music.bindLibrary({ root });
  assert.equal(readFileSync(path, 'utf8'), contents);
  music.updatePlayerAndSpeaker({ autoPlayPlaylistId: id });
  assert.equal(readFileSync(path, 'utf8'), contents.replace('#EXTM3U\r\n', `#EXTM3U\r\n#STARPORT-ID:${id}\r\n`));
  for (const name of ['COMMUTE', 'Morning']) {
    const renamed = music.updatePlaylist({ id, name });
    assert.equal(renamed.playlists[1].name, name);
    assert.equal(renamed.playlists[1].id, id);
    assert.ok(readdirSync(root).includes(name + '.m3u8'));
    assert.match(readFileSync(join(root, name + '.m3u8'), 'utf8'), /#EXTINF:10,Original title\r\n/);
    assert.equal(renamed.playerState.autoPlayPlaylistId, id);
  }
  const cold = restart();
  assert.equal(cold.publicPayload().playerState.autoPlayPlaylistId, id);
  assert.throws(() => cold.deletePlaylist({ id }), { status: 400, message: /先切换自动播放/ });
  cold.updatePlayerAndSpeaker({ autoPlayPlaylistId: '__all__' });
  assert.deepEqual(cold.deletePlaylist({ id }).playlists.map(p => p.id), [DEFAULT_PLAYLIST_ID]);
});

test('Stage 3a builtin streaming bypasses deleted tracks and disconnected folder state', async t => {
  const { music } = makeManagedMusic(t);
  const track = BUILTIN_TRACKS[0];
  const url = new URL(`http://localhost/api/music/stream?id=${track.id}&builtin=1`);
  const original = readFileSync(new URL(`../public/world/music/${track.filename}`, import.meta.url));
  const stream = headers => music.handle('/api/music/stream', 'GET', undefined, { url, headers });

  music.deleteTrack({ id: track.id });
  const managed = music.publicPayload();
  assert.ok(!managed.tracks.some(item => item.id === track.id));
  const full = await stream();
  assert.equal(full.status, 200);
  assert.deepEqual(full.body, original);
  assert.deepEqual(music.publicPayload(), managed);

  const folder = makeLibrary();
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  music.bindLibrary({ root: folder });
  rmSync(folder, { recursive: true });
  const disconnected = music.publicPayload();
  assert.ok(disconnected.library.error);
  const loadState = music.loadState.bind(music);
  music.loadState = () => assert.fail('builtin stream loaded the user library');
  const partial = await stream({ range: 'bytes=8-31' });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers['Content-Range'], `bytes 8-31/${original.length}`);
  assert.deepEqual(partial.body, original.subarray(8, 32));
  assert.throws(() => music.streamTrack('not-builtin', { url }), { status: 404 });
  music.loadState = loadState;
  assert.deepEqual(music.publicPayload(), disconnected);
});

test('Stage 3a exclusive playback pauses in place, preserves queue history, and restores only once', async t => {
  const { music } = makeManagedMusic(t);
  const saves = [];
  const { player, audio, clock, endTrack } = makePlayer(music, patch => saves.push(patch));
  await player.init();
  const [first, second, third] = player.tracks;
  await player.playTrack(first.id);
  player.addToQueue(third.id);
  player.addToQueue(second.id);
  await player.stepTrack();
  player.seekTo(14);
  const before = { src: audio.src, track: player.getCurrentTrack().id, time: audio.currentTime,
    playlist: player.playerState.activePlaylistId, queue: JSON.stringify(player.getQueue()), saves: saves.length };
  const lease = player.acquireExclusivePlayback({ ownerId: 'minigame' });
  assert.equal(audio.paused, true);
  assert.equal(clock.pending, 0);
  await endTrack();
  await player.ensureWorldAutoPlay();
  assert.equal(saves.length, before.saves);
  assert.equal(player.getCurrentTrack().id, before.track);
  assert.equal(player.playerState.activePlaylistId, before.playlist);
  assert.equal(audio.src, before.src);
  assert.equal(audio.currentTime, before.time);
  assert.equal(JSON.stringify(player.getQueue()), before.queue);
  const calls = audio.playCalls;
  lease.release();
  lease.release();
  assert.equal(lease.active, false);
  assert.equal(audio.playCalls, calls + 1);
  assert.equal(saves.length, before.saves);
  await player.stepTrack(-1);
  assert.equal(player.getCurrentTrack().id, first.id, 'previous follows the preserved queue anchor');
});

test('Stage 3a exclusive playback handles a buffered start, user fade-out, and denied restore', async t => {
  const { music } = makeManagedMusic(t);
  const saves = [];
  const { player, audio, clock } = makePlayer(music, patch => saves.push(patch));
  await player.init();
  const id = player.getCurrentTrack().id;
  let unbuffer;
  audio.beforePlay = () => new Promise(resolve => { unbuffer = resolve; });
  const buffering = player.playTrack(id);
  const hold = player.acquireExclusivePlayback({ ownerId: 'buffered' });
  assert.equal(audio.paused, true);
  unbuffer();
  await buffering;
  assert.equal(saves.length, 0);
  delete audio.beforePlay;
  hold.release();
  assert.equal(audio.playCalls, 2);
  assert.equal(audio.paused, false);
  assert.equal(clock.pending, 0);
  const pausing = player.togglePlay();
  const fade = player.acquireExclusivePlayback({ ownerId: 'fading' });
  await pausing;
  assert.equal(audio.paused, true);
  assert.equal(saves.at(-1).playing, false);
  fade.release();
  assert.equal(audio.playCalls, 2);
  assert.equal(clock.pending, 0);
  const parked = player.acquireExclusivePlayback({ ownerId: 'already-paused' });
  parked.release();
  assert.equal(audio.playCalls, 2);
  await player.playTrack(id);
  const blocked = player.acquireExclusivePlayback({ ownerId: 'blocked', canResume: () => false });
  blocked.release();
  assert.equal(audio.playCalls, 3);
  assert.equal(audio.paused, true);
});

test('Stage 3a exclusive playback removes autoplay unlock handlers and drops late initialization', async t => {
  const { music } = makeManagedMusic(t);
  const { player, audio, unlock } = makePlayer(music);
  const cold = player.ensureWorldAutoPlay();
  const duringInit = player.acquireExclusivePlayback({ ownerId: 'cold-init' });
  await cold;
  assert.equal(audio.playCalls, 0);
  duringInit.release();

  audio.beforePlay = async () => { throw new Error('gesture required'); };
  await player.ensureWorldAutoPlay();
  assert.equal(audio.playCalls, 1);
  const waitingForGesture = player.acquireExclusivePlayback({ ownerId: 'gesture' });
  delete audio.beforePlay;
  await unlock('keydown');
  await player.ensureWorldAutoPlay();
  assert.equal(audio.playCalls, 1);
  waitingForGesture.release();
  await unlock('pointerup');
  assert.equal(audio.playCalls, 1);
});

function makePeerPlayer(music) {
  const channels = new Set();
  class Channel extends EventTarget {
    constructor() { super(); channels.add(this); }
    postMessage(data) {
      for (const peer of channels) {
        if (peer !== this) queueMicrotask(() => peer.dispatchEvent(new MessageEvent('message', { data })));
      }
    }
  }
  return () => makePlayer(music, undefined, undefined, Channel);
}

test('Stage 3a standalone activity suspends another core and yields before it plays a new track', async t => {
  const { music } = makeManagedMusic(t);
  const makeWindow = makePeerPlayer(music);
  const parent = makeWindow();
  const world = makeWindow();
  await Promise.all([parent.player.init(), world.player.init()]);
  const [first, second] = parent.player.tracks;
  await parent.player.playTrack(first.id);
  let preempts = 0;
  const acquire = id => world.player.acquireExclusivePlayback({ ownerId: id, onPreempt: () => preempts++ });
  const firstLease = acquire('world-1');
  await Promise.resolve();
  assert.equal(parent.audio.paused, true);
  firstLease.release();
  await Promise.resolve();
  assert.equal(parent.audio.paused, false);
  assert.equal(parent.audio.playCalls, 2);

  const secondLease = acquire('world-2');
  await Promise.resolve();
  assert.equal(parent.audio.paused, true);
  parent.audio.beforePlay = async () => assert.equal(preempts, 1, 'game stops before the new media starts');
  await parent.player.playTrack(second.id);
  assert.equal(secondLease.active, false);
  secondLease.release();
  assert.equal(parent.player.getCurrentTrack().id, second.id);
  assert.equal(parent.audio.playCalls, 3);
  assert.equal(preempts, 1);
});

test('Stage 3a pagehide restores only the other document, including when the owner enters BFCache', async t => {
  const { music } = makeManagedMusic(t);
  const makeWindow = makePeerPlayer(music);
  const parent = makeWindow();
  const owner = makeWindow();
  await Promise.all([parent.player.init(), owner.player.init()]);

  for (const persisted of [true, false]) {
    await parent.player.playTrack(parent.player.getCurrentTrack().id);
    await owner.player.playTrack(owner.player.getCurrentTrack().id);
    const localPlays = owner.audio.playCalls;
    const remotePlays = parent.audio.playCalls;
    const handle = owner.player.acquireExclusivePlayback({ ownerId: 'owner-' + persisted });
    await Promise.resolve();
    assert.equal(owner.audio.paused, true);
    assert.equal(parent.audio.paused, true);
    owner.pageHide(persisted);
    handle.release();
    await Promise.resolve();
    assert.equal(handle.active, false);
    assert.equal(owner.audio.paused, true);
    assert.equal(owner.audio.playCalls, localPlays);
    assert.equal(parent.audio.paused, false);
    assert.equal(parent.audio.playCalls, remotePlays + 1);
    await owner.player.playTrack(owner.player.getCurrentTrack().id);
    assert.equal(owner.audio.playCalls, localPlays);
    if (persisted) {
      owner.pageShow(true);
      await Promise.resolve();
      assert.equal(owner.audio.paused, true);
      assert.equal(owner.audio.playCalls, localPlays);
    }
  }
});

test('Stage 3a pagehide leaves the hidden peer paused while a normal release restores it', async t => {
  const { music } = makeManagedMusic(t);
  const makeWindow = makePeerPlayer(music);
  const parent = makeWindow();
  const owner = makeWindow();
  await Promise.all([parent.player.init(), owner.player.init()]);
  await parent.player.playTrack(parent.player.getCurrentTrack().id);
  parent.setHidden(true);
  for (const pagehide of [false, true]) {
    const lease = owner.player.acquireExclusivePlayback({ ownerId: 'hidden-peer-' + pagehide });
    await Promise.resolve();
    assert.equal(parent.audio.paused, true);
    const before = parent.audio.playCalls;
    if (pagehide) owner.pageHide(true);
    else lease.release();
    await Promise.resolve();
    assert.equal(parent.audio.paused, pagehide);
    assert.equal(parent.audio.playCalls, before + Number(!pagehide));
  }
  parent.setHidden(false);
  await Promise.resolve();
  assert.equal(parent.audio.paused, true);
});

test('a standalone planet and the text player use the same music settings', async t => {
  const { music } = makeManagedMusic(t);
  const workbench = makePlayer(music);
  const planet = makePlayer(music, undefined, undefined, undefined, '/world/');
  for (const f of [workbench, planet]) {
    f.setWorldAudio('starport-world-audio-volume', '.6');
    f.setWorldAudio('starport-world-audio-music', '.35');
    await f.player.init();
    assert.equal(f.audio.volume, .35 * .6);
  }
  await planet.player.quickWorldPlayback({ speakerId: 'speaker' });
  assert.equal(planet.player.isPlaying(), true);
  await planet.player.quickWorldPlayback({ speakerId: 'speaker' });
  assert.equal(planet.player.isPlaying(), false);
});
