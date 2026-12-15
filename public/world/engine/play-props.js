import { handPoint } from './rig.js';
import { clamp, fish, wave, playTime, eatingBeat } from './play-shows.js';

const ink='#826b70', cream='#fff6dc', mint='#91d7c3', gold='#ffd985';
function path(c,d,fill,stroke=ink,w=1.4){const p=new Path2D(d);if(fill){c.fillStyle=fill;c.fill(p);}if(stroke){c.strokeStyle=stroke;c.lineWidth=w;c.stroke(p);}}
function oval(c,x,y,rx,ry,fill,stroke=null,w=1.4){
  c.beginPath();c.ellipse(x,y,rx,ry,0,0,2*Math.PI);if(fill){c.fillStyle=fill;c.fill();}if(stroke){c.strokeStyle=stroke;c.lineWidth=w;c.stroke();}
}
function at(c,x,y,fn){c.save();c.translate(x,y);fn();c.restore();}
function star(c,x,y,r,fill=gold){at(c,x,y,()=>{c.scale(r,r);path(c,'M0 -1 L.32 -.32 L1 0 L.32 .32 L0 1 L-.32 .32 L-1 0 L-.32 -.32Z',fill,'#c99660',.09);});}
function steam(c,x,y,t){
  for(let j=0;j<3;j++){const p=(t*.85+j/3)%1;c.save();c.globalAlpha*=1-p;
    oval(c,x+Math.sin(6*p+j)*4,y-22*p,2+4*p,1.5+3*p,'#fffcf3','#8ea1ab',1);c.restore();}
}
// Redraw only the gripping fingers over the prop, in their original local coordinates.
function drawHoldingHands(c,row){
  for(const layer of row.transform?.layers??[]){
    if(layer.segment!=='fore')continue;
    const [x,y]=layer.palm;
    c.save();c.transform(...layer.matrix);
    const dx=x-layer.elbow[0],dy=y-layer.elbow[1],length=Math.hypot(dx,dy);
    const reach=Math.max(layer.asset.width,layer.asset.height)*2;
    c.save();c.translate(x,y);c.rotate(Math.atan2(dy,dx));
    c.beginPath();c.rect(-length*.17,-reach,reach,2*reach);c.restore();
    c.clip();c.drawImage(layer.asset.image,0,0,layer.asset.width,layer.asset.height);c.restore();
  }
}
const tailFrames=new WeakMap();
export function happyTail(asset,angle){
  if(!angle||asset.id!=='xiaofeiyu_happy'||typeof document==='undefined')return asset;
  let cache=tailFrames.get(asset.image);if(!cache)tailFrames.set(asset.image,cache=new Map());
  const k=Math.round(angle*24);if(cache.has(k))return cache.get(k);
  const image=document.createElement('canvas');
  image.height=480;image.width=Math.round(480*asset.width/asset.height);
  const c=image.getContext('2d'),w=image.width,h=image.height;
  const root=Math.round(w*.69);
  c.drawImage(asset.image,0,0,w,h);
  // Bend only the taper below the hair. Fade displacement to zero at
  // the cut so that the fin never detaches on its upper edge.
  const top=Math.round(h*.66);
  for(let y=top;y<h;y+=2){
    const height=Math.min(2,h-y);
    const fade=clamp((y-top)/(h*.09));
    c.clearRect(root,y,w-root,height);
    const shift=k*1.6*fade;
    c.drawImage(asset.image,root*asset.width/w,y*asset.height/h,(w-root)*asset.width/w,height*asset.height/h,
      root,y,Math.max(1,w-root+shift),height);
  }
  const frame={...asset,image};cache.set(k,frame);return frame;
}
function rice(c,white,t){
  c.scale(.66,.66);
  const {bites}=eatingBeat(t);
  const contour=bites===0?'Q0 -20 7 -11 L15 2':bites===1?'Q-2 -15 0 -14 Q0 -9 5 -10 Q5 -6 10 -6 L15 2':'Q-2 -14 0 -12 Q-1 -6 4 -7 Q4 -2 8 -3 Q9 2 14 1 L15 2';
  path(c,'M-15 6 Q-15 2 -6 -11 '+contour+' Q20 11 10 13 Q0 16 -11 12 Q-16 11 -15 6Z','#fffdf4');
  if(!white)path(c,'M-5 4 Q0 3 6 4 L7 13 Q1 15 -5 13Z','#495e57');
  for(const [x,y] of [[-7,0],[1,-9],[6,-3],[-10,5]])oval(c,x,y,1.3,.65,'#e9dbbb');
  if(white)star(c,-12,-6,2+wave(t,1.6,2.4));
  steam(c,0,-14,t);
}
// Normalized facial landmarks use the visible sprite bounds, including its animated lift.
export function playAnchors(row,direction){
  const b=row.bounds,h=b.height,x=b.x+b.width*.5;
  let hand={x:x+direction*b.width*.22,y:b.y+h*.59};
  const palms=['arm_l','arm_r'].map(side=>handPoint(row.transform?.layers,side)).filter(Boolean);
  if(palms.length)hand=palms.reduce((a,b)=>direction*(a.x-b.x)>0?a:b);
  const grip=palms.length===2?{x:(palms[0].x+palms[1].x)/2,y:(palms[0].y+palms[1].y)/2}:null;
  return {x,head:b.y+h*.04,mouth:b.y+h*.34,chest:b.y+h*.56,feet:b.y+h,hand,grip};
}

function bubble(c, x, y, r) {
  oval(c, x, y, r, r, 'rgba(170,227,242,.32)', '#72b4cf', 1.4);
  oval(c, x - r * .32, y - r * .34, r * .32, r * .19, '#fff');
}

function bubbles(c, show, p, b, bounds, t, side) {
  const exclusive = show.pocket.exclusive;
  const holder = t < 1.85 ? p : b;
  const direction = holder === p ? side : -side;
  if (t >= .3 && t < 3.2) at(c, holder.hand.x, holder.hand.y, () => {
    c.scale(direction, 1);
    path(c, 'M0 0l6-10', null, '#509a95', 2);
    oval(c, 7, -12, 3, 3, null, '#509a95');
  });
  for (const [i, start] of [.51, .72, .86].entries()) {
    const pop = i === 0 ? 1.15 : 1.61;
    const end = exclusive && i < 2 ? pop : 1.9 + i * .20;
    const u = clamp((t - start) / (end - start));
    const x = p.x + side * 11;
    const tailX = b.x + side * bounds.width * .33;
    const y = p.mouth - Math.sin(u * Math.PI) * 29;
    const tx = exclusive && i < 2 ? tailX : b.x + side * (15 + i * 6);
    const ty = exclusive && i < 2 ? b.feet - bounds.height * (.24 + .08 * i) : y - u * 32;
    const bx = x + (tx - x) * u, by = exclusive && i < 2 ? y + (ty - p.mouth) * u : ty;
    if (u > 0 && u < 1) bubble(c, bx, by, 4 + 5 * u);
    if (exclusive && i < 2 && t >= pop && t < pop + .21) {
      for (let j = 0; j < 5; j++) {
        const r = 7 + (t - pop) * 53;
        oval(c, tx + r * Math.cos(j * 1.26), ty + r * Math.sin(j * 1.26), 1.7, 1.7, '#9bd5e1');
      }
    }
  }
  const launch = show.pocket.variant === 'familiar' ? 2.12 : 2.36;
  if (exclusive && t >= launch && t < 3.38) {
    const u = clamp((t - launch) / (3.25 - launch));
    bubble(c, b.x + (p.x - b.x) * u - side * 11, b.mouth - 15 - 21 * Math.sin(u * Math.PI), 8 + 10 * u);
  }
}

const between = (a, b, u) => ({
  x: a.x + (b.x - a.x) * clamp(u),
  y: a.y + (b.y - a.y) * clamp(u),
});

function bookmark(c, show, p, b, t, side) {
  const exclusive = show.pocket.exclusive;
  const share = exclusive ? clamp((t - 2.48) / .37) : 0;
  const book = { x: b.x - side * (13 + share * 16), y: b.chest + 4 };
  if (exclusive && t >= 1.52 && t < 3.3) at(c, book.x, book.y, () => {
    c.scale(side, 1);
    path(c, 'M-19 -7Q-9 -10 0 -4Q9 -10 19 -7L16 8Q8 5 0 10Q-8 5-16 8Z', '#fff4d8');
    path(c, 'M0 -4v14 M-15 -3l9 1m-8 3 8 1m12-4 9-1m-9 5 8-1', null, '#b8a888', .8);
  });
  const insert = exclusive ? between(b.hand, { x: book.x + side * 6, y: book.y - 2 }, (t - 1.75) / .64) : b.hand;
  const strip = between(p.hand, insert, (t - .98) / .5);
  if (t > .32 && t < 3.3) at(c, strip.x, strip.y, () => {
    c.rotate(side * .26);
    path(c, 'M-3 -13H3V8L0 5-3 8Z', '#c98d65');
    path(c, 'M0 -10v3', null, '#fff5db', 1);
  });
}

function note(c, show, p, b, t, side) {
  if (t < .31 || t >= 3.28) return;
  const exclusive = show.pocket.exclusive;
  const tucked = exclusive ? clamp((t - 2.7) / .45) : 0;
  const open = clamp((t - 1.26) / .26);
  const crease = exclusive ? 7 * (1 - clamp((t - 2.19) / .39)) : 7;
  const read = between(b.hand, { x: b.x + side * (exclusive && t > 1.73 ? 14 : -14), y: b.chest }, open);
  const sheet = between(p.hand, read, (t - .91) / .55);
  at(c, sheet.x + side * 12 * tucked, sheet.y + 15 * tucked, () => {
    c.globalAlpha *= 1 - tucked;
    c.scale(1, .6 + open * .4);
    path(c, `M-10 -11H11V${10 - crease}L${11 - crease} 10H-10Z`, '#ffe797');
    path(c, 'M-6 -5H6 M-6 -1H3 M-6 3H1', null, '#b98d69', .9);
    if (crease > 1) path(c, `M${11 - crease} 10v${-crease}H11`, null, '#b98d69', .9);
    if (exclusive && t >= 2.08 && t < 2.65) {
      oval(c, -8 + 22 * clamp((t - 2.08) / .57), 6, 4, 2.5, '#fff3ca', '#b98d69', .7);
    }
  });
}

function paperPlane(c, show, p, b, t, side) {
  if (t < .31 || t >= 3.42) return;
  const exclusive = show.pocket.exclusive;
  const pass = between(p.hand, b.hand, (t - .9) / .48);
  const u = clamp((t - 1.58) / .79);
  const returnFlight = clamp((t - 2.54) / .76);
  let point = pass, angle = -.30, direction = side;
  if (u > 0) {
    point = { x: b.hand.x + side * 50 * Math.sin(2 * Math.PI * u), y: b.hand.y - 58 * Math.sin(Math.PI * u) };
    direction = Math.cos(u * 2 * Math.PI) < 0 ? -side : side;
    angle = -.38 * Math.cos(Math.PI * u);
  }
  if (exclusive && returnFlight > 0) {
    point = between(b.hand, p.hand, returnFlight);
    point.y -= 40 * Math.sin(Math.PI * returnFlight);
    direction = -side;
    angle = -.4 * Math.cos(Math.PI * returnFlight);
  }
  at(c, point.x, point.y, () => {
    c.scale(direction, 1); c.rotate(angle);
    path(c, 'M-12 -5 14 -1 -8 9 -5 1Z', '#d5efff');
    path(c, 'M-5 1 14-1', null, '#6faac0', .9);
    if (exclusive && t >= 2.37) oval(c, -1, -1, 2.8, 1.9, null, '#cf7976', .9);
  });
}

export function drawPlayProps(c,h,rows){
  if(!h || typeof Path2D==='undefined')return;
  const byActor=new Map(rows.map(row=>[row.entity.original??row.entity,row]));
  const cast=h.id==='kirby_friend_train'?[byActor.get(h.cast[0])]:h.cast.map(a=>byActor.get(a));
  if(cast.some(r=>!r))return;
  const pts=cast.map((r,i)=>playAnchors(r,i?-h.side:h.side));
  const [p,b]=pts,t=playTime(h),s=h.side;
  c.save();c.lineCap='round';c.lineJoin='round';
  switch(h.id){
    case 'bubbles': bubbles(c, h, p, b, cast[1].bounds, t, s); break;
    case 'bookmark': bookmark(c, h, p, b, t, s); break;
    case 'note': note(c, h, p, b, t, s); break;
    case 'paperPlane': paperPlane(c, h, p, b, t, s); break;
    case 'chiikawa_pat_back':{const pulse=wave(t,.64,1)+wave(t,1.15,1.51)+wave(t,1.68,2.04);
      at(c,b.x-s*cast[1].bounds.width*.40,b.mouth+(b.chest-b.mouth)*.85,()=>{c.scale(s,1);c.globalAlpha*=.18+.42*pulse;oval(c,0,0,3+4*pulse,2+3*pulse,null,gold);path(c,'M-9 -9 Q-13 -6 -13 -2 M-13 -12 Q-19 -8 -18 -3',null,'#dc9e96');});break;}
    case 'share_onigiri':pts.forEach((a,i)=>{const white=fish(h.cast[i]);const grip=a.grip??{x:a.x,y:a.chest};
      if(!white||t<=2.72)at(c,grip.x,grip.y-2,()=>rice(c,white,t));
      for(const bite of [.92,2.20]){
        const age=t-bite;
        if(age>=0&&age<.27)for(const k of [-1,1])oval(c,grip.x+k*(2+age*27),grip.y-(bite===.92?8:6)+age*age*110,1.1,.85,cream,ink,.4);
      }drawHoldingHands(c,cast[i]);
      if(white&&t>1.45){oval(c,a.x,a.feet,26,5,null,'#efc367');for(let k=0;k<4;k++)at(c,a.x+Math.cos(k*1.65+t)*38,a.head-3+Math.sin(k*1.65+t)*12,()=>{for(let n=0;n<5;n++)oval(c,2.7*Math.cos(n*1.26),2.7*Math.sin(n*1.26),2,2,'#ffbbbe');oval(c,0,0,1.6,1.6,gold);});}});break;
    case 'chiikawa_step_practice':case 'chiikawa_pajama_dance':pts.forEach((a,i)=>{
      oval(c,a.x+14*Math.sin(t*6),a.feet+2,10,2.7,i%2?'#b4d5e8':'#edbdc8');
      at(c,a.x+20,a.mouth-13-4*Math.sin(t*4+i),()=>path(c,'M0 0 V-9 L6 -11 V-7 L1 -5 M0 0 Q-7 -1 -4 3 Q0 5 0 0Z',mint));
      if(h.id==='chiikawa_pajama_dance')at(c,a.x,a.head+6,()=>{path(c,'M-15 4 Q-7 -20 11 -11 Q21 -9 22 1 Q12 -6 9 -2 L11 4Z',['#9ecde3','#efbac8','#c7bbdf',mint][i]);oval(c,22,2+2*Math.sin(t*7-i*.35),4,4,cream,ink);});});break;
    case 'kirby_air_bullet':if(t>1.14&&t<1.48)star(c,b.x-s*15,b.mouth-6,4*wave(t,1.14,1.48));for(let j=0;j<3;j++){const u=clamp((t-.55-j*.11)/.83);if(u>0&&u<1){const x=p.x+s*9+(b.x-s*12-p.x-s*9)*u,y=p.mouth+(b.mouth-p.mouth)*u-9*Math.sin(Math.PI*u);
      oval(c,x,y,3+4*u,4+9*u,null,'#80bfd1',3);oval(c,x+1,y,2+4*u,3+9*u,null,'#f1ffff');}}if(t<.56)oval(c,p.x+s*6,p.mouth,3+wave(t,.43,.55)*2,2,'#f1b7b7');break;
    case 'kirby_friend_train':{const end=h.track?.cushion??{x:h.goals[0].x+s*76,y:h.goals[0].y};
      at(c,end.x,end.y,()=>{if(h.track){
        const hit=wave(t,2.05,2.27)-.35*wave(t,2.27,2.48);
        const dirX=Math.cos(h.track.cushionFacing)<0?-1:1;
        c.scale(dirX*(1-.25*hit),1+.17*hit);
      }else c.scale(s,1);oval(c,0,2,19,5,'rgba(123,119,127,.18)');
      path(c,'M-15 -6 Q-19 -18 -11 -16 Q0 -13 13 -17 Q20 -18 16 -9 Q14 -3 17 1 Q18 5 10 4 Q0 1 -12 4 Q-18 6 -15 -6Z','#bad9ec');
      path(c,'M-12 -10 Q-1 -6 12 -11 M-12 0 Q0 -3 11 0',null,'#e9f5f9',1.2);
      star(c,0,-6,5,cream);});at(c,p.x,p.head,()=>{path(c,'M-12 2 L-6 -2 L-7 -13 H-10 V-17 H9 V-13 H6 L5 -2 L12 2Z','#a5d3e9');star(c,0,-7,3);steam(c,0,-16,t);});break;}
  }
  c.restore();
}
