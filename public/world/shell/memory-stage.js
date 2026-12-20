import { SEAT_PAT_DURATION, drawSeatPatRipple, seatedReachTransform } from '../engine/seated-reach.js';
import { drawTietie, tietieFrame, splitHugArm } from '../engine/tietie.js';
﻿import { resolvePlayerSkin, readPlayerSkinId, resolveCompanionSpriteSet, companionPortrait, companionRigBase, resolveCharacterRig, resolveTietiePair } from '../catalog.js';
import { loadAssetImage } from '../engine/asset-images.js';
import { drawRoomPlaceholder } from '../engine/room-placeholder.js';
import { worldAssetPack } from '../art-packages.js';
import { rigTransform, stepRig, gesturePose } from '../engine/rig.js';
import { companionInteractionPose, memoryInteractionPose } from '../engine/interaction-pose.js';
import { createEntity, drawSprite, drawRigLayers, spriteTransform, transformedSpriteBounds, sortByDepth } from '../engine/entities.js';
import { Effects, drawBondEffects, drawIntimacySticker, drawAfterimage } from '../engine/vfx.js';
import { lightFrame, drawWallLight, drawWindow, prepareLampLight, drawFloorLight, litFurniture, drawLampCore, drawAirLight } from '../engine/planet-lighting.js';
import { manualEnvironment, PHASES, WEATHERS } from '../engine/planet-environment.js';
import { ROOM_WIDTH, ROOM_HEIGHT, FURNITURE_2D, furnitureSlots, bondAssetUrl } from '../engine/room-geometry.js';

import {showForMemory, shows, playPose} from '../engine/play-shows.js';
import {drawPlayProps,happyTail} from '../engine/play-props.js';
import { pocketMemoryItems } from '../engine/pocket-items.js';
const floorId = 'living_room_floor_topdown';
const actorPlaceholder = { width: 90, height: 100, recommendedHeightPx: 100, anchorX: .5, anchorY: 1, standee: true };
const cycle = 4.2;
const clamp = x => Math.min(1, Math.max(0, x));
const smooth = x => clamp(x) ** 2 * (3 - 2 * clamp(x));
const rise = (t, from, to) => smooth((t - from) / (to - from));

// Times are in seconds. Offsets are ground coordinates in the room, measured from the window centre.
export const memoryScripts = {
  ...Object.fromEntries(Object.entries(pocketMemoryItems).map(([key, play]) =>
    [key, { peak: 2.78, gap: 62, play }])),
  patBack: { peak: 1.2, gap: 56, play: showForMemory.patBack },
  shareOnigiri: { peak: 2.1, gap: 62, play: showForMemory.shareOnigiri },
  whiteOnigiri: { peak: 2.22, gap: 64, play: showForMemory.whiteOnigiri },
  stepPractice: { peak: 2.4, gap: 82, play: showForMemory.stepPractice },
  pajamaDance: { peak: 3.2, gap: 76, play: showForMemory.pajamaDance },
  friendTrain: { peak: 2.18, gap: 70, play: showForMemory.friendTrain },

  pat: { peak: 1.72, gap: 63, player: [[1, 'reach']], partner: [[1.12, 'bow']], fx: 'warm' },
  greet: { peak: 1.6, gap: 93, player: [[1.06, 'wave']], partner: [[1.2, 'greet']], fx: 'heart' },
  highFive: { peak: 1.62, gap: 73, centerX: 486, player: [[1.02, 'high-five']], partner: [[1.02, 'high-five']], prop: 'desk-scholar', fx: 'impact' },
  syncMusic: { peak: 1.75, gap: 91, duet: true, prop: 'music-speaker', fx: 'inviteMusic' },
  tietie: { peak: 2.24, gap: 78, player: [[.38, 'reach'], [1.38, 'tietie_pair']], partner: [[.55, 'bow'], [1.38, 'tietie']], fx: 'warm' },
  reversePat: { peak: 1.66, gap: 63, player: [[1.05, 'bow']], partner: [[.98, 'reach']], fx: 'heart' },
  sofaInvite: { peak: 1.72, gap: 105, partner: [[1.28, 'seat-pat']], prop: 'lounge-sofa' },
  lateNightCare: { peak: 1.76, gap: 65, partner: [[1.12, 'wave']], phase: 'night', fx: 'warm' },
  inviteMusic: { peak: 1.76, gap: 76, partner: [[.18, 'invite_approach'], [1.23, 'invite_offer']], prop: 'music-speaker', fx: 'inviteMusic' },
  inviteGames: { peak: 1.82, gap: 74, partner: [[.18, 'invite_approach'], [1.22, 'invite_offer']], fx: 'inviteGames' },
  tailWag: { peak: 1.55, gap: 72, player: [[.65, 'reach']], partner: [[1.1, 'tailWag']], fx: 'heart' },
  rainyTide: { peak: 1.73, gap: 86, duet: true, prop: 'music-speaker', phase: 'night', weather: 'rain', fx: 'inviteMusic' },
};

export function memoryFrame(key, seconds, options = {}) {
  const spec = memoryScripts[key];
  const t = seconds % cycle;
  const personality = options.saved?.split(':')[1] || options.personality || 'gentle';
  const approach = rise(t, .12, 1.23) * (1 - rise(t, 3, cycle));
  const gap = 107 + (spec.gap - 107) * approach;
  function role(track, partner) {
    const beat = track?.findLast(([start]) => start <= t);
    const name = beat?.[1];
    const x = (spec.centerX ?? 688) + (partner ? gap / 2 : -gap / 2);
    let facing = partner ? -1 : 1;
    if (name === 'tailWag' && t < 3.35) facing = 1;
    return { name, age: t - (beat?.[0] || 0), x, facing };
  }
  return { t, personality, player: role(spec.player, false), partner: role(spec.partner, true) };
}

const decoded = new Map();
const mask = Uint8Array.of(255);
async function shared(key, signal, load) {
  // The final subscriber releases unfinished work. Reopening can immediately start a fresh request.
  let entry = decoded.get(key);
  if (!entry) {
    const controller = new AbortController();
    entry = { controller, users: 0 };
    decoded.set(key, entry);
    entry.promise = load(controller.signal).then(value => { entry.done = true; return value; })
      .catch(error => { if (decoded.get(key) === entry) decoded.delete(key); throw error; });
  }
  entry.users++;
  const release = () => {
    if (!--entry.users && !entry.done) {
      if (decoded.get(key) === entry) decoded.delete(key);
      entry.controller.abort();
    }
  };
  signal.addEventListener('abort', release, { once: true });
  try { return await entry.promise; }
  finally { signal.removeEventListener('abort', release); if (!signal.aborted) release(); }
}

async function resources(key, options, items, signal) {
  const { resident = { companionId: options.identity }, playerSkin = resolvePlayerSkin(readPlayerSkinId()), assets = new Map() } = options;
  const sprites = resolveCompanionSpriteSet(resident);
  let { entries, rigs } = options;
  if (!entries) {
    const version = globalThis.document?.querySelector?.('meta[name="world-assets-version"]')?.content?.trim();
    const query = version && version !== '__WORLD_MANIFEST_VERSION__' ? '?' + new URLSearchParams({ v: version }) : '';
    const manifestUrl = '/world/assets/manifest.json' + query;
    ({ entries, rigs } = await shared(manifestUrl, signal, async abort => {
      const response = await fetch(manifestUrl, { signal: abort });
      if (!response.ok) throw Error('manifest');
      const manifest = await response.json();
      return { entries: new Map(manifest.assets.map(a => [a.id, a])), rigs: new Map(Object.entries(manifest.rigs)) };
    }));
  }
  signal.throwIfAborted();
  const playerRig = resolveCharacterRig(playerSkin, rigs);
  const partnerRig = resolveCharacterRig(sprites, rigs, companionRigBase(resident) ?? null);
  const pairArt = key === 'tietie' ? resolveTietiePair(playerSkin, sprites ?? resident) : null;
  const ids = new Set([pairArt?.c1, pairArt?.c2, floorId, playerSkin.idle, playerRig?.happyHead, partnerRig?.happyHead, sprites?.idle, key === 'sofaInvite' && sprites?.sit,
    (key === 'pat' || memoryScripts[key]?.play) && sprites?.happy, ...items.map(i => FURNITURE_2D[i.kind].assetId),
    ...[playerRig, partnerRig].flatMap(r => r?.parts.flatMap(p => [p.assetId,p.bentAssetId]) || [])].filter(id => entries.has(id)));
  const available = id => entries.get(id)?.url || !Array.isArray(options.catalog?.worldArt) ||
    options.catalog.worldArt.includes(worldAssetPack(id));
  const missing = [...ids].filter(id => !assets.has(id) && available(id));
  if (options.load && missing.length) await options.load(missing.map(id => entries.get(id)));
  signal.throwIfAborted();
  const local = new Map((await Promise.all([...ids].map(async id => {
    const entry = entries.get(id);
    if (!available(id)) return null;
    try {
      return [id, assets.get(id) || await shared(id, signal, async abort =>
        ({ ...entry, image: await loadAssetImage(entry, abort), mask, maskWidth: 1, maskHeight: 1 }))];
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      return null;
    }
  }))).filter(Boolean));
  signal.throwIfAborted();
  async function portraitAsset(url, standee) {
    if (!url) return;
    const cached = (standee ? options.portraits : options.expressions)?.get(url);
    if (cached?.image) return cached;
    const image = await shared(url, signal, async abort => {
      const res = await fetch(url, { signal: abort });
      if (!res.ok) throw Error('portrait');
      const blob = await res.blob();
      const src = URL.createObjectURL(blob);
      try { const img = new Image(); img.src = src; await img.decode(); return img; }
      finally { URL.revokeObjectURL(src); }
    });
    return { image, width: standee ? 90 : image.naturalWidth, height: standee ? 100 : image.naturalHeight,
      recommendedHeightPx: standee ? 100 : 132, anchorX: .5, anchorY: 1, standee };
  }
  const standee = !sprites && (await portraitAsset(options.portrait || companionPortrait(resident, options.catalog?.portraitBindings, options.catalog), true).catch(() => null) ||
    actorPlaceholder);
  const happyPath = resident.bondPack?.expressions?.happy;
  const happy = key === 'pat' && happyPath && await portraitAsset(bondAssetUrl(happyPath), false).catch(() => null);
  signal.throwIfAborted();
  return { assets: local, playerRig, partnerRig, playerSkin, sprites, standee, happy };
}

function props(spec, phase, feet) {
  const item = (kind, x, y) => ({ kind, x, y, facing:1 });
  const items = [];
  if (phase === 'night' || phase === 'evening') {
    items.push(item('floor-lamp', spec.prop === 'desk-scholar' ? 577 : 538, feet - 26));
  }
  if (spec.prop) {
    const x = { 'desk-scholar':344, 'music-speaker':811, 'coffee-table':688, 'lounge-sofa':700 }[spec.prop];
    items.push(item(spec.prop, x, feet + (spec.prop === 'lounge-sofa' ? 20 : -27)));
  }
  return items;
}

function act(actor, cue, rig, key, frame, partner) {
  const { name, age, facing } = cue;
  Object.assign(actor, { facing, visualFacing:facing, x:cue.x, breathPhase:frame.t * Math.PI*2/cycle,
    walkPhase:frame.t*12, gesture:null, intimacy:null, memoryBeat:null, dash:null, state:'idle' });
  let pose;
  if (name === 'seat-pat') {
    const gesture = { name, age, direction:{ x:facing, y:0 } };
    pose = gesturePose(gesture, actor);
    if (pose) actor.gesture = { ...gesture, amount:pose.amount };
  } else if (['reach', 'wave', 'high-five'].includes(name)) {
    const gesture = { name:name === 'wave' ? 'reach' : name, variant:name === 'wave' ? 'wave' : null, age:age*.4, contact:key==='highFive'?{x:(frame.player.x+frame.partner.x)/2,y:actor.y-79}:null };
    pose = gesturePose(gesture, actor);
    if (pose) actor.gesture = { ...gesture, amount:pose.amount };
  } else if (name === 'tailWag') {
    actor.state = 'happy';
    actor.memoryBeat = { key:name, facing, since:frame.t-age, until:frame.t+1 };
    pose = memoryInteractionPose(actor, frame.t);
  } else if (name === 'bow' || name === 'look') {
    const weight = rise(age, 0, .45)*(1-rise(age, 1.2, 2));
    pose = { squash:(name === 'bow' ? .14 : .055)*weight, lean:facing*.07*weight, joints:{head:{angle:(rig?.nativeFacing || 1)*.14*weight, dy:6*weight}} };
  } else if (name === 'dash') {
    actor.dash = age < .48;
  } else if (name) {
    actor.intimacy = { name, since:frame.t-age, personality:frame.personality, direction:facing, hintFacing:1 };
    pose = companionInteractionPose(actor, frame.t, rig?.nativeFacing);
  }
  // Lift the palm towards the crown as the receiving actor ducks.
  if (pose && rig && name === 'reach' && ['pat', 'reversePat', 'tietie'].includes(key)) {
    const native = rig.nativeFacing;
    const hand = native < 0 ? 'arm_l' : 'arm_r';
    const weight = pose.amount;
    pose.joints = { [hand]: { angle: -native * 1.18 * weight, bend:-native*.83*weight, forearmFront:true } };
    actor.gesture = null;
  }
  const rhythm = memoryScripts[key].duet ? Math.sin(frame.t*Math.PI*4/cycle) : 0;
  const settle = 1-rise(frame.t, 3.12, cycle);
  if (pose?.joints && settle < 1) {
    for (const joint of Object.values(pose.joints)) {
      for (const axis of ['angle','dx','dy','bend']) if (axis in joint) joint[axis] *= settle;
    }
  }
  if (pose && !partner && name === 'high-five' && actor.gesture?.age >= .16) pose.happy = true;
  actor.bonePose = pose;
  actor.lean = actor.intimacyLean = ((pose?.lean || 0) + rhythm*.07)*settle;
  actor.intimacySquash = (pose?.squash || 0)*settle;
  actor.z = (pose?.z || 0)*settle;
  if (key === 'inviteGames' && partner) actor.z += Math.max(0, Math.sin(Math.PI*(frame.t-1.41)/.55)) * (frame.t>1.41 && frame.t<1.96 ? 14 : 0);
  actor.x += (pose?.x || 0)*settle;
  actor.visualFacing = actor.facing = settle > .5 ? pose?.facing ?? facing : facing;
}

export async function prepareMemoryScene(key, options, signal) {
  const spec = memoryScripts[key];
  const phase = PHASES.includes(options.detail?.timePhase) ? options.detail.timePhase : spec.phase || 'day';
  const weather = WEATHERS.includes(options.detail?.weather) ? options.detail.weather : spec.weather || 'clear';
  const light = lightFrame(manualEnvironment(phase, weather));
  const byWindow = ['rainyTide', 'lateNightCare'].includes(key);
  const byDesk = spec.prop === 'desk-scholar';
  const feet = byDesk ? 481 : byWindow ? 338 : 386;
  const cameraTop = feet - (byWindow ? 256 : byDesk ? 268 : 234);
  const cameraLeft = byDesk ? 223 : 488;
  const items = props(spec, phase, feet), lamps = prepareLampLight(items, light);
  const { assets, playerRig, partnerRig, playerSkin, sprites, standee, happy } = await resources(key, options, items, signal);
  const player = createEntity({x:0, y:feet+2}), partner = createEntity({x:0, y:feet, label:options.resident?.name || options.identity || '✦'});
  const replayCast = [player,partner], replayArt = [{assets,playerRig,playerSkin},{assets,partnerRig,sprites,standee}];
  if (spec.play) {
    partner.resident = options.resident ?? {companionId:options.identity};
    if (key==='whiteOnigiri') partner.resident={companionId:'default_deepseek'};
    for (const identity of ['claude','gemini','gpt'].filter(k=>k!==sprites?.idle?.split('_')[0]).slice(0,shows[spec.play][2]-2)){
      const resident={appearance2d:identity};
      replayCast.push(Object.assign(createEntity({x:0,y:feet}),{resident}));
      replayArt.push(await resources(key,{...options,resident,portrait:null},[],signal));
    }
  }
  const sofa = items.find(item => item.kind === 'lounge-sofa');
  const slots = sofa && furnitureSlots(sofa);
  return function draw(ctx, seconds, dt = 0) {
    const frame = memoryFrame(key, seconds, options), { t } = frame;
    const previousFrame = memoryFrame(key, Math.max(0, t - 1 / 60), options);
    ctx.setTransform(ctx.canvas.width/400, 0, 0, ctx.canvas.height/300, 0, 0);
    ctx.translate(-cameraLeft, -cameraTop);
    if (assets.has(floorId)) {
      ctx.drawImage(assets.get(floorId).image, 0, 0, ROOM_WIDTH, ROOM_HEIGHT);
      drawWallLight(ctx, light);
      drawWindow(ctx, light, seconds, true);
      drawFloorLight(ctx, items, light, lamps);
    } else {
      drawRoomPlaceholder(ctx, options.colors);
    }
    const furniture = item => {
      const image = assets.get(FURNITURE_2D[item.kind].assetId);
      if (!image) return;
      const asset = litFurniture(image, item, light, lamps);
      drawSprite(ctx, asset, item, t, {motion:false});
      drawLampCore(ctx, item, light);
    };
    items.forEach(furniture);
    if(spec.play){
      const n=replayCast.length, side=1;
      const goals=replayCast.map((a,i)=>({x:688+(i-(n-1)/2)*(key==='patBack'?56:spec.gap)*(key==='friendTrain'?-1:1),y:feet+(key==='patBack'?(i?4:-4):0)}));
      const h={id:spec.play,age:t,side,goals,cast:replayCast,castIndex:new Map(replayCast.map((a,i)=>[a,i]))};
      if (Object.hasOwn(pocketMemoryItems, key)) h.pocket = {
        exclusive: true, personality: options.detail?.personality ?? frame.personality, variant: options.detail?.variant,
      };
      const rows=replayCast.map((a,i)=>{
        Object.assign(a,goals[i],{z:0,facing:i?-1:1,visualFacing:i?-1:1});
        const art=replayArt[i], rig=i?art.partnerRig:playerRig;
        const pose=playPose(h,a,rig?.nativeFacing??-1);Object.assign(a,{x:a.x+pose.x,y:a.y+pose.y,z:pose.z,
          facing:pose.facing??a.facing,visualFacing:pose.facing??a.visualFacing,bonePose:pose,intimacyLean:pose.lean,intimacySquash:pose.squash});
        const base=(i?art.standee||art.assets.get(art.sprites?.idle):assets.get(playerSkin.idle)) || actorPlaceholder;
        const smile=i&&!pose.holding&&pose.happy&&art.assets.get(art.sprites?.happy);
        const alt=smile && happyTail(smile,pose.tail);
        const transform=(!alt&&rigTransform(rig,art.assets,a))||spriteTransform(alt||base,a,t);
        drawSprite(ctx,alt||base,a,t,{transform});
        return {entity:a,transform,bounds:transformedSpriteBounds(transform)};
      });
      drawPlayProps(ctx,h,rows);
      return;
    }
    function row(actor, cue, rig, base, alt, isPartner) {
      const prior = isPartner ? previousFrame.partner : previousFrame.player;
      const velocity = (cue.x - prior.x) * 60;
      actor.moveBlend = clamp(Math.abs(velocity) / 100);
      if (slots && isPartner) {
        cue = { ...cue, facing:Math.sign(slots[0].seat.x - slots[1].seat.x) || -1 };
        actor.seat = { item:sofa, slot:slots[1] };
        actor.moveBlend = 0;
      }
      act(actor, cue, rig, key, frame, isPartner);
      if (slots && isPartner) {
        Object.assign(actor, slots[1].seat);
        if (actor.gesture?.name === 'seat-pat') actor.gesture.target = slots[0].seat;
      }
      if (slots && !isPartner) {
        actor.x -= 26 + 38 * (1 - rise(t, .7, 2.6) * (1 - rise(t, 3, cycle)));
        actor.y = feet + 37;
      }
      if (rig && dt) stepRig(actor, dt, rig, Math.max(-300, Math.min(300, velocity)));
      else actor.rigMotion = undefined;
      const asset = alt || base || actorPlaceholder;
      const transform = slots && isPartner
        ? seatedReachTransform(asset, spriteTransform(asset, actor, t), actor.gesture)
        : (!alt && rigTransform(rig, assets, actor)) || spriteTransform(asset, actor, t);
      return { entity:actor, rig, asset, transform, bounds:transformedSpriteBounds(transform) };
    }
    const response = key === 'pat' && t>1.83 && t<2.94 && (happy || assets.get(sprites?.happy));
    const rows = [row(player, frame.player, playerRig, assets.get(playerSkin.idle)),
      row(partner, frame.partner, partnerRig, standee || assets.get(sprites?.idle), response || (slots && assets.get(sprites?.sit)), true)];
    const embrace = key === 'tietie' && tietieFrame(assets, player, { ...partner, spriteSet: sprites, resident: options.resident, intimacy: { since: 1.38 } }, t, true, playerSkin);
    const arms = [];
    for (const actor of sortByDepth([player, partner])) {
      const r = rows.find(row => row.entity === actor);
      let transform = r.transform;
      if (!embrace && frame.partner.name === 'tietie' && t < 3.48) {
        const { body, arm } = splitHugArm(transform, r.rig);
        transform = body;
        arms.push(...arm);
      }
      if (actor.dash && transform.layers) {
        ctx.save(); ctx.translate(19, 0); drawAfterimage(ctx, { layers:transform.layers, life:.15 }); ctx.restore();
      }
      ctx.save();
      if (embrace) ctx.globalAlpha *= 1 - embrace.opacity;
      drawSprite(ctx, r.asset, actor, t, {transform});
      ctx.restore();
    }
    if (embrace) drawTietie(ctx, embrace);
    else drawRigLayers(ctx, arms);
    const beat = { since:spec.peak-.23, until:spec.peak+.48 };
    const pair = rows.map(r => ({...r, entity:{...r.entity, original:r.entity}}));
    drawBondEffects(ctx, { scene:{player}, highFive:key==='highFive' && {...beat, actor:partner},
      musicFlash:spec.duet && t >= beat.since && {...beat, pairs:[[player, partner]]}, sofa:slots && frame.partner.name === 'seat-pat' && frame.partner.age > SEAT_PAT_DURATION && {since:t-frame.partner.age, until:cycle, slot:slots[0]} }, pair, t, true);
    if (slots && partner.gesture?.name === 'seat-pat') drawSeatPatRipple(ctx, slots[0].seat, partner.gesture.age, rows[1].transform);
    if (partner.intimacy && t<3.35) drawIntimacySticker(ctx, partner.x+28, rows[1].bounds.y-8, partner.intimacy, null, t, true);
    if (key === 'tietie') {
      for (const since of [2.43, 2.92]) {
        if (t < since || t - since >= .85) continue;
        const fx = new Effects();
        fx.spawnInteraction('heart', (player.x + partner.x) / 2, Math.min(...rows.map(row => row.bounds.y)) - 2);
        fx.update(t - since);
        fx.render(ctx);
      }
    }
    const age = t - spec.peak + .16;
    if (spec.fx && age>=0 && age<1) {
      const fx = new Effects();
      if (spec.fx === 'steam') fx.spawnTeaSteam(partner, player);
      else fx.spawnInteraction(spec.fx==='wind' ? (frame.personality==='clingy' ? 'tear' : 'spark') : spec.fx, partner.x+18, rows[1].bounds.y-5);
      fx.update(age); fx.render(ctx);
    }
    if (player.dash) {
      const fx = new Effects(); fx.spawnInteraction('wind', player.x+32, feet-57, {direction:-1}); fx.update(frame.player.age%.22); fx.render(ctx);
    }
    drawAirLight(ctx, light);
  };
}

export function memoryStage(key, options, t) {
  const figure = document.createElement('figure'), stage = document.createElement('div');
  const canvas = document.createElement('canvas'), caption = document.createElement('figcaption');
  figure.className = 'bond-memory-motion';
  stage.className = 'bond-memory-stage';
  Object.assign(stage.dataset, { action:key, stageMode:'live', motion:'active', stageState:'loading' });
  stage.setAttribute('style', 'position:relative;display:block;aspect-ratio:4/3;background:#dfc4a1');
  canvas.setAttribute('style', 'position:absolute;inset:0;width:100%;height:100%;display:block');
  canvas.width = 480; canvas.height = 360;
  canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', t('回忆重演'));
  caption.textContent = t('回忆重演');
  stage.append(canvas); figure.append(stage, caption);
  let ctx;
  try { ctx = canvas.getContext?.('2d'); } catch { /* A host can disable Canvas. */ }
  if (!ctx) { stage.dataset.stageState='fallback'; return figure; }
  const abort = new AbortController(), { signal } = abort;
  const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  let reduced = Boolean(motion?.matches);
  let draw, raf=0, elapsed=0, previous, visible=true, resize, intersection, removal;
  function stop() {
    cancelAnimationFrame(raf);
    raf = 0;
    previous = undefined;
  }
  function dispose() {
    if (signal.aborted) return;
    stop();
    abort.abort();
    resize?.disconnect();
    intersection?.disconnect();
    removal?.disconnect();
    draw=undefined; stage.dataset.stageState='paused';
  }
  figure.dispose = dispose;
  function paint(dt=0) {
    draw(ctx, reduced ? memoryScripts[key].peak : elapsed, dt);
  }
  function tick(now) {
    raf=0;
    if (!canvas.isConnected) return dispose();
    if (motion?.matches) { reduced = true; sync(); return; }
    const dt = Math.min(.04, (now-(previous ?? now))/1000);
    previous = now;
    elapsed += dt;
    paint(dt);
    raf = requestAnimationFrame(tick);
  }
  function sync() {
    stop();
    stage.dataset.motion=reduced ? 'reduced' : 'active';
    if (!draw || signal.aborted) return;
    if (!canvas.isConnected) return dispose();
    if (document.hidden || !visible || canvas.closest('dialog:not([open]),details:not([open]),[hidden]')) {
      stage.dataset.stageState='paused'; return;
    }
    stage.dataset.stageState=reduced ? 'reduced' : 'playing';
    paint();
    if (!reduced) raf=requestAnimationFrame(tick);
  }
  function size() {
    const width=Math.max(480, Math.round(stage.getBoundingClientRect().width*Math.min(devicePixelRatio || 1, 2)));
    if (canvas.width!==width) { canvas.width=width; canvas.height=Math.round(width*.75); }
    sync();
  }
  queueMicrotask(async () => {
    if (signal.aborted || !canvas.isConnected) return dispose();
    if (globalThis.ResizeObserver) { resize=new ResizeObserver(size); resize.observe(stage); }
    if (globalThis.IntersectionObserver) {
      intersection=new IntersectionObserver(([entry]) => {visible=entry.isIntersecting; sync();});
      intersection.observe(canvas);
    }
    if (globalThis.MutationObserver) {
      removal = new MutationObserver(() => canvas.isConnected ? sync() : dispose());
      for (let el = canvas; el; el = el.parentElement) {
        removal.observe(el, { childList: true, attributes: true, attributeFilter: ['hidden', 'open'] });
      }
    }
    motion?.addEventListener('change', event => { reduced = event.matches; sync(); }, {signal});
    document.addEventListener('visibilitychange', sync, {signal});
    size();
    try {
      const scene=await prepareMemoryScene(key, options, signal);
      if (!signal.aborted) {draw=scene; sync();}
    } catch { if (!signal.aborted) {dispose(); stage.dataset.stageState='fallback';} }
  });
  return figure;
}
