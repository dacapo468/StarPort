// Export the optional clients and the same standalone MCP source tree.
// No network, installation, process launches or package discovery.
import {constants,copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {assemble} from '../assemble.mjs';

const files={
  'Electron-OptIn':['Live.test.mjs','README.md','live.cjs','preload.cjs'],
  'Desktop-Practice':['Agent.cmd','DesktopPractice.cs','LocalAgent.mjs','LocalAgent.test.mjs','README.md','Start.cmd'],
  'Local-Agent':['Actions.mjs','Actions.test.mjs','Controls.cmd','Predict.mjs','README.md','Session.mjs','Start.cmd','Task.mjs'],
};
export function assembleExamples(directory){
  if(!directory)throw Error('Pass a new output directory.');
  const root=resolve(directory);
  mkdirSync(root);
  const service=assemble(join(root,'BackgroundAgent'));
  for(const [kind,names] of Object.entries(files)){
    const client=join(root,kind);
    mkdirSync(client);
    copyFileSync(join(service,'LICENSE'),join(client,'LICENSE'),constants.COPYFILE_EXCL);
    for(const name of names){
      const src=join(import.meta.dirname,kind,name);
      const lf=readFileSync(src,'utf8').replaceAll('\r\n','\n');
      writeFileSync(join(client,name),name.endsWith('.cmd')?lf.replaceAll('\n','\r\n'):lf,{flag:'wx'});
    }
  }
  return root;
}
if(import.meta.main)console.log(assembleExamples(process.argv[2]));
