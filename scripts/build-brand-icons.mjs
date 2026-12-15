// Render the StarPort icon for Windows, the mobile PWA, Android, iOS, and Edge Bridge.
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
const launcherOnly=process.argv.includes('--mobile-launchers-only');
const require=createRequire(import.meta.url),sharp=require(process.argv.slice(2).find(arg=>arg!=='--mobile-launchers-only')||'sharp');
const root=resolve(import.meta.dirname,'..'),assets=join(root,'public/assets'),mobile=join(root,'public/mobile');
const iosIcon=join(root,'apps/mobile/ios/Starport/Assets.xcassets/AppIcon.appiconset/starport.png');
const edgeIcons=join(root,'extensions/edge/icons');
const brandBaseline=join(root,'docs/ui-baseline/brand');
const svg=await readFile(join(root,'public/icon.svg'));

async function renderMobileLaunchers(){
  const source=svg.toString('utf8');
  const [,defs,art]=source.match(/(<defs>[\s\S]*?<\/defs>)([\s\S]*?)<\/svg>/);
  const rectangles=/<rect\b[^>]*\/>/g;
  const backgroundFills=[...art.matchAll(rectangles)]
    .map(([rect])=>rect.match(/fill="(url\([^)]+\))"/)?.[1]).filter(Boolean);
  const foreground=art.replace(rectangles,'');
  const renderLayer=(size,viewSize,shapes)=>{
    const start=(64-viewSize)/2;
    const layer=`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${start} ${start} ${viewSize} ${viewSize}">${defs}${shapes}</svg>`;
    return sharp(Buffer.from(layer)).png();
  };
  const fullBleed=viewSize=>backgroundFills.map(fill=>{
    const start=(64-viewSize)/2;
    return `<rect x="${start}" y="${start}" width="${viewSize}" height="${viewSize}" fill="${fill}"/>`;
  }).join('');

  // 96 SVG units map to Android's 108 dp canvas, with the artwork inside its 66 dp safe circle.
  const android=join(root,'apps/mobile/android/app/src/main/res/drawable-xxxhdpi');
  await mkdir(android,{recursive:true});
  await renderLayer(432,96,fullBleed(96)).toFile(join(android,'starport_launcher_background.png'));
  await renderLayer(432,96,foreground).toFile(join(android,'starport_launcher_foreground.png'));

  // Give the PWA artwork breathing room inside the maskable icon's 80% safe circle.
  await renderLayer(512,72,fullBleed(72)+foreground).removeAlpha()
    .toFile(join(mobile,'icon-maskable-512.png'));
}

await renderMobileLaunchers();
if(launcherOnly)process.exit(0);

const smallSvg=await readFile(join(assets,'starport-icon-small.svg'));
const sizes=[16,20,24,32,40,48,64,96,128,256],frames=[];
async function render(size){
  const png=await sharp(size<=24?smallSvg:svg,{density:72*size/48}).resize(size,size).ensureAlpha().png().toBuffer();
  const meta=await sharp(png).metadata(),stats=await sharp(png).stats();
  if(meta.width!==size||meta.height!==size||!meta.hasAlpha||stats.channels.at(-1).min!==0)throw Error('Invalid brand icon frame');
  return png;
}
for(const size of sizes){const png=await render(size);frames.push(png);if(size===256)await writeFile(join(assets,'starport-desktop-azure-preview.png'),png);}
const header=Buffer.alloc(6);header.writeUInt16LE(1,2);header.writeUInt16LE(sizes.length,4);
let offset=6+16*sizes.length;const entries=[];
for(let i=0;i<sizes.length;i++){
  const entry=Buffer.alloc(16),size=sizes[i];entry[0]=entry[1]=size===256?0:size;
  entry.writeUInt16LE(1,4);entry.writeUInt16LE(32,6);entry.writeUInt32LE(frames[i].length,8);entry.writeUInt32LE(offset,12);
  offset+=frames[i].length;entries.push(entry);
}
await writeFile(join(assets,'starport-desktop-azure.ico'),Buffer.concat([header,...entries,...frames]));
await writeFile(join(mobile,'icon.svg'),svg);
for(const size of [180,192,512])await writeFile(join(mobile,`icon-${size}.png`),await render(size));
// Use the dark end of the obsidian gradient as the opaque iOS background.
const iosSize=1024;
await sharp(svg,{density:72*iosSize/48}).resize(iosSize,iosSize)
  .flatten({background:'#080f1c'}).png().toFile(iosIcon);

await mkdir(edgeIcons,{recursive:true});
for(const size of [16,20,24,32,48,128]){
  await writeFile(join(edgeIcons,`icon-${size}.png`),frames[sizes.indexOf(size)]);
}
await mkdir(brandBaseline,{recursive:true});
for(const size of [16,24,32,48,256]){
  await writeFile(join(brandBaseline,`icon-${size}.png`),frames[sizes.indexOf(size)]);
}

console.log(JSON.stringify({source:'public/icon.svg',desktop:'public/assets/starport-desktop-azure.ico',desktopSizes:sizes,mobileSizes:[180,192,512]}));
