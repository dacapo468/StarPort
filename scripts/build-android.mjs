import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const tools=resolve(root,'..','tools');
const android=join(root,'apps','mobile','android');
const windows=process.platform==='win32';
const args=process.argv.slice(2);
const mode=args.find(arg=>!arg.startsWith('--')) || 'both';
if (!['debug','release','both','test'].includes(mode) ||
    args.filter(arg=>!arg.startsWith('--')).length>1 ||
    args.some(arg=>arg.startsWith('--')&&!['--test','--offline'].includes(arg))) {
  console.error('Usage: node scripts/build-android.mjs [debug|release|both|test] [--test] [--offline]');
  process.exit(2);
}

try {
  const jdk=resolve(process.env.JAVA_HOME || join(tools,'jdk17'));
  const sdk=resolve(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(tools,'android-sdk'));
  const gradle=resolve(process.env.GRADLE_HOME || join(tools,'gradle'));
  const java=join(jdk,'bin',windows?'java.exe':'java');
  const launcher=join(gradle,'lib','gradle-gradle-cli-main-8.13.jar');
  for (const [path,kind] of [[java,'JDK 17'],[launcher,'Gradle 8.13'],[join(sdk,'platforms','android-36','android.jar'),'Android platform 36'],
    [join(sdk,'build-tools','36.0.0',windows?'aapt2.exe':'aapt2'),'Android Build Tools 36.0.0']]) {
    if (!existsSync(path)) throw Error(kind+' not found: '+path);
  }

  const builds=mode==='both'?['Debug','Release']:mode==='test'?[]:[mode==='debug'?'Debug':'Release'];
  const tasks=builds.map(name=>'assemble'+name);
  if (mode==='test'||args.includes('--test')) tasks.push('testDebugUnitTest');
  const env={...process.env,JAVA_HOME:jdk,ANDROID_HOME:sdk,ANDROID_SDK_ROOT:sdk,
    GRADLE_USER_HOME:process.env.GRADLE_USER_HOME||join(tools,'gradle-cache')};
  const build=spawnSync(java,['-Dfile.encoding=UTF-8','-classpath',launcher,'org.gradle.launcher.GradleMain',
    '--no-daemon','--console=plain',...args.includes('--offline')?['--offline']:[],...tasks],
    {cwd:android,env,stdio:'inherit',windowsHide:true});
  if (build.error) throw build.error;
  if (build.status!==0) process.exit(build.status||1);
  for (const variant of builds) {
    const dir=join(android,'app','build','outputs','apk',variant.toLowerCase());
    for (const file of readdirSync(dir).filter(file=>file.endsWith('.apk'))) {
      const path=join(dir,file),bytes=statSync(path).size;
      console.log(path+'  ('+bytes.toLocaleString('en-US')+' bytes)');
    }
  }
  if (builds.includes('Debug')) {
    const dist=join(root,'apps','mobile','dist');
    const apk=join(dist,'StarPort-Mobile.apk');
    const temporary=apk+'.'+process.pid+'.tmp';
    mkdirSync(dist,{recursive:true});
    try {
      copyFileSync(join(android,'app','build','outputs','apk','debug','app-debug.apk'),temporary);
      renameSync(temporary,apk);
    } finally { rmSync(temporary,{force:true}); }
    console.log(apk+'  ('+statSync(apk).size.toLocaleString('en-US')+' bytes)');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode=1;
}
