// Each cue is [clip, seconds from trigger, gain, optional playback rate].
const one = (clip, gain = .86) => [[clip, 0, gain]];
const effects = {
  sit: one('a_sit0'), dash: one('a_dash0'), skid: one('a_skid0'),
  nudge: one('a_nudge0'), nudge_blocked: one('a_nudge_blocked0'), ui: one('a_ui0'),
  pocketOpen: one('a_pocket_open0'), pocketSelect: one('a_pocket_select0'),
  bubbleTap: one('a_bubble0', .63),
  tietie: [['a_sleeve0', 0, .80], ['a_embrace0', .73, .89], ['inst_duet', .73, .72]],
  patBack: [['a_pat0', 0, .84], ['a_pat1', .505, .84], ['a_pat2', 1.035, .84], ['inst_wood', 1.315, .72]],
  highFive: [['a_palm0', 0, .89], ['inst_spark', 0, .72]],
  sofaPat: [['a_sofapat0', 0, .84], ['a_sofapat1', .30, .84]],
  airPuff: [['a_wind0', 0, .89], ['a_bubble0', .19, .89], ['a_bubble1', .30, .89],
    ['a_bubble2', .41, .89], ['a_hair0', .82, .89]],
  trainWhistle: [['a_flute0', 0, .89], ['a_block0', .72, .89], ['a_block1', 1.07, .89],
    ['a_block2', 1.41, .89], ['a_block1', 1.76, .89], ['a_cushion0', 1.94, .89]],
  workDoneChime: one('inst_workdone', .78), levelUpChime: one('inst_levelup', .72),
  stepPractice: [['a_block0', 0, .66], ['a_block1', .56, .59], ['a_dance_step0', 1.55, .61],
    ['a_dance_step1', 2.13, .57], ['a_step_wood1', 2.78, .58]],
  pajamaDance: [['a_dance_step0', 0, .76], ['a_dance_step1', .56, .76], ['a_dance_step0', 1.55, .76],
    ['a_dance_step1', 2.13, .76], ['inst_pajama', 2.14, .75]],
  tailWag: [['a_tailfur0', 0, .86], ['a_tailfur0', .23, .73, 1.11], ['inst_tail', .34, .65]],
  trainJoin: [['a_dance_step0', 0, .67], ['a_train_hand0', .20, .86], ['inst_train_join', .28, .68]],
  trainRally: [['inst_train_rally', 0, .86], ['a_dance_step1', .33, .68], ['a_dance_step0', .62, .62]],
  greetWave: [['a_wavecloth0', 0, .86], ['inst_greet', .15, .73]],
  beckon: one('inst_beckon'), syncMusic: one('inst_sync', .75), lateNightChime: one('inst_night', .80),
  spin_celebrate: [['a_spincloth0', 0, .86], ['inst_spin', .06, .77]],
  go_to_sofa: [['a_dance_step0', 0, .57], ['inst_sofa_run', .01, .74], ['a_step_rug1', .45, .70]],
  sulking_turn: [['a_turncloth0', 0, .86], ['inst_sulk', .10, .82]], nod_react: one('a_nod0'),
  slap_launch: [['a_slap0', 0, 1.02], ['a_launch0', .05, .91], ['inst_spark', .95, .72]],
  bonk_flatten: one('a_bonk0'), tackle_pin: one('a_tackle0'), chase_bonk: one('a_chase_bonk0'),
  chase_miss: one('a_chase_miss0'), dizzy_stars: one('inst_dizzy'), drag_to_pc: one('a_drag0'),
  drag_to_pc_setdown: one('a_setdown0'),
  bull_charge_windup: one('a_bull_windup0', .88), bull_charge_rush: one('a_bull_rush0', .88),
  bull_charge_catch: one('a_bull_catch0', .88), bull_charge_loop: one('a_bull_loop0', .88),
  bull_charge_impact: one('a_bull_impact0', .88),
};

export function effectClips(name, { rug, foot, upset, shoulder, pitch, bite, action, key }, degree, random) {
  const floor = rug ? 'rug' : 'wood';
  switch (name) {
    case 'footstep': return [['a_step_' + floor + (foot % 2 ? 1 : 0), 0, .86, .985 + .030 * random()]];
    case 'land': return one('a_stepland_' + floor + '0');
    case 'pat': {
      const rate = 1 + .012 * degree;
      return [['a_touch0', 0, .84, rate], ['a_petbrush0', 0, .68, rate]];
    }
    case 'tease': {
      const kind = upset ? 'warning' : shoulder ? 'shoulder' : 'normal';
      const rate = 2 ** ((degree * .72 + Math.min(2, Math.max(-2, pitch)) * .25) / 12);
      return [['a_tease_' + kind, 0, degree ? .84 : .86, rate]];
    }
    case 'riceBite':
      if (bite === 3) return one('inst_harp', .72);
      return one(bite === 2 ? 'a_bite1' : 'a_bite0');
    case 'show_windup': return action === 'slap_launch' ? one('a_whip0', .85) : one('a_show_windup0');
    case 'comic_land': return key == null ? [['a_land0', 0, .90], ['a_land1', .31, .88]] : one('a_land0', .90);
    default: return effects[name];
  }
}

const voiceGain = {
  tietie: .47, highFive: .47, patBack: .47, shareOnigiri: .47, airBullet: .47, friendTrain: .47,
  stepPractice: .40, workDone: .34, greet: .34, pajamaDance: .34,
  tailWag: .31, trainJoin: .31, levelUp: .24,
  pat: .19, reversePat: .20, sofaInvite: .22, lateNightCare: .16, beckon: .18,
  tease_playful: .20, tease_warning: .20, retaliation: .24, sulking: .17, nudge: .18, nudge_blocked: .16,
};

export function voiceClips(action, signature, rate) {
  switch (action) {
    case 'contest': return one('a_contest0');
    case 'inviteMusic': return [['inst_invite_music', 0, .86], [signature, .24, .38, rate]];
    case 'inviteGames': return [['inst_invite_games', 0, .86], [signature, .19, .40, rate]];
    case 'social': return [['inst_social', 0, .68], [signature, .20, .18, rate]];
    case 'idle': return one('inst_idle', .71);
    case 'maxPat': return [['inst_spark', 0, .25], [signature, .10, .26, rate]];
    default: return [[signature, 0, voiceGain[action] ?? voiceGain.greet, rate]];
  }
}

export const previewClips = {
  master: one('inst_preview_master'),
  music: one('inst_preview_music'),
  sfx: [['a_touch0', 0, .84], ['a_petbrush0', .055, .68]],
  voice: [['sig_xiaofeiyu', .03, .86]],
};
