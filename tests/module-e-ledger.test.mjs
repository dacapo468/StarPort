import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHub} from '../src/server.mjs';
import {pathKey} from '../src/projects.mjs';

test('physical ledger shares the run lock and migrates old scores across folder renames',async()=>{
  const root=mkdtempSync(join(tmpdir(),'starport-ledger-key-'));
  const folder=join(root,'first'),renamed=join(root,'renamed');
  mkdirSync(folder);
  const hub=createHub({dataDir:join(root,'data'),port:0,mobilePort:0,registry:{list:async()=>[]}});
  try{
    const store=hub.store,flows=hub.workflows,ledger=flows.ledger;
    const legacy=store.addProject('旧目录',folder);
    const [a,b]=['甲','乙'].map(name=>{
      const p=store.workbench.create({name,workspace:folder});
      const c=store.newChat({project_id:p.id,project_bound:1,world_visible:0,workspace:folder});
      return {workflowId:'proof',chatId:c.id,id:'mount-'+name};
    });
    const insert=store.db.prepare('INSERT INTO prediction_scores VALUES(?,?,?,?,?,?,?)');
    insert.run('project:'+legacy.id+':proof','C1','author',0.75,1,0.0625,'2026-01-01');
    insert.run('folder:'+pathKey(folder)+':proof','C1','author',0.75,0,0.5625,'2026-02-01');
    const first=ledger.target(a);
    assert.equal(first.key,ledger.target(b).key);
    const run={ledgerKey:first.key};
    flows.runs.set('demo',run);
    assert.equal(flows.ledgerRun(ledger.target(b).key),run);
    flows.runs.delete('demo');
    // A second workflow still has a pre-upgrade path score when the user renames the folder.
    insert.run('folder:'+pathKey(folder)+':other','C2','author',0.5,1,0.25,'2026-03-01');
    await store.projectFolders.renameFolder(folder,'renamed');
    const other=ledger.target({...b,workflowId:'other'});
    assert.equal(other.project.workspace,renamed);
    const otherBook={claims:[{id:'C2',by:'author',prediction:{probability:0.5},history:[],status:'verified'}]};
    assert.ok(ledger.changeClaim(other.key,otherBook,{id:'C2',status:'open'},'user','manual').change);
    const moved=ledger.target(b);
    assert.equal(moved.key,first.key);
    const scores=()=>store.db.prepare('SELECT mount_id,outcome FROM prediction_scores').all().map(row=>({...row}));
    assert.deepEqual(scores(),[{mount_id:moved.key,outcome:0}]);
    const book={claims:[{id:'C1',by:'author',prediction:{probability:0.75},history:[],status:'refuted'}]};
    assert.ok(ledger.changeClaim(moved.key,book,{id:'C1',status:'open'},'user','manual').change);
    assert.deepEqual(scores(),[]);
  }finally{hub.workflows.runs.delete('demo');await hub.close();rmSync(root,{recursive:true,force:true});}
});
