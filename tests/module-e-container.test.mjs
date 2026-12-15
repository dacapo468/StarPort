import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Store, historyArchivePath } from '../src/storage.mjs';
import { createHub } from '../src/server.mjs';

for (const surface of ['world', 'workbench']) {
  const cases = [
    { mode: 'move' }, { mode: 'delete' }, { mode: 'export' },
    { mode: 'delete', unassigned: true }, { mode: 'export', unassigned: true }
  ];
  for (const { mode, unassigned } of cases) {
    test(`${surface === 'world' ? 'retired grouping is inert on ' + mode : 'project ' + mode + ' preserves Little Planet chat and archives'} (${unassigned ? 'unassigned' : 'project-bound'})`, async t => {
      const dir = mkdtempSync(join(tmpdir(), 'starport-container-'));
      t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
      const primary = join(dir, 'primary'), extra = join(dir, 'extra');
      for (const path of [primary, extra]) mkdirSync(path);
      const old = new Store(join(dir, 'hub.sqlite'));
      const room = old.group('Observatory');
      old.setRoomFolders(room.id, [primary, extra]);
      const folderProject = old.addProject('Folder marker', primary);
      const chat = old.newChat({ group_id: room.id, project_id: folderProject.id, workspace: primary, workspaces: [primary, extra] });
      const turn = old.message(chat.id, 'user', null, 'Keep the observation log.');
      const desk = old.newChat({ group_id: room.id, workspace: primary, workspaces: [primary, extra],
        options: { desk: { parentChatId: chat.id, persistent: true } } });
      const deskTurn = old.message(desk.id, 'assistant', 'codex', 'Persistent desk record');
      const files = [chat, desk].map(row => historyArchivePath({ id: row.id, workspace: primary }));
      const archiveContents = files.map(file => 'Retained archive: ' + file);
      mkdirSync(dirname(files[0]), { recursive: true });
      files.forEach((file, index) => writeFileSync(file, archiveContents[index]));
      old.setSetting('workbench.migrated', false);
      old.close();

      const hub = createHub({ dataDir: dir, port: 0, mobilePort: 0 });
      try {
        const s = hub.store;
        const projectId = s.chat(chat.id).project_id;
        assert.ok(s.workbench.get(projectId));
        assert.notEqual(projectId, folderProject.id);
        assert.deepEqual([s.chat(chat.id).world_visible, s.chat(chat.id).project_bound], [1, 1]);
        const world = surface === 'world';
        if (unassigned) {
          if (world) s.workbench.moveChat(chat.id, null);
          else {
            s.updateChat(chat.id, { group_id: null });
            s.updateChat(desk.id, { group_id: null });
          }
        }
        const privateWorkspace = !world && mode === 'export';
        if (privateWorkspace) {
          const cleared = s.workbench.folders(chat.id, [extra], '');
          files[0] = historyArchivePath({ id: chat.id, workspace: s.executionFolder(cleared) });
        }
        const exclusive = s.newChat(world
          ? { group_id: room.id, workspace: primary }
          : { project_id: projectId, project_bound: 1, world_visible: 0, workspace: primary });
        const exclusiveFile = historyArchivePath(exclusive);
        writeFileSync(exclusiveFile, 'single owner');
        const route = world ? 'groups/' + room.id : 'workbench/projects/' + projectId;
        const response = await fetch('http://127.0.0.1:' + await hub.listen() + '/api/' + route + '/delete', {
          method: 'POST', headers: { 'X-Hub-Token': hub.token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode, exportDir: dir })
        });
        const result = await response.json();
        if (world) {
          assert.equal(response.status,404,JSON.stringify(result));
          assert.equal(s.chat(chat.id).project_id,unassigned?null:projectId);
          assert.equal(s.chat(chat.id).world_visible,1);
          assert.equal(s.chat(desk.id).options.desk.parentChatId,chat.id);
          assert.ok(s.workbench.get(projectId));
          assert.ok(s.chat(exclusive.id));
          assert.equal(readFileSync(exclusiveFile,'utf8'),'single owner');
          files.forEach((file,index)=>assert.equal(readFileSync(file,'utf8'),archiveContents[index]));
          assert.deepEqual(s.messages(chat.id).map(row=>row.id),[turn.id]);
          assert.deepEqual(s.messages(desk.id).map(row=>row.id),[deskTurn.id]);
          return;
        }
        assert.equal(response.status, 200, JSON.stringify(result));

        const kept = s.chat(chat.id);
        assert.ok(kept);
        assert.ok(s.chat(desk.id));
        assert.equal(s.chat(desk.id).options.desk.parentChatId, chat.id);
        assert.deepEqual(s.chat(desk.id).workspaces, [primary, extra]);
        assert.deepEqual(s.messages(desk.id).map(row => row.id), [deskTurn.id]);
        assert.deepEqual(s.messages(chat.id).map(row => [row.id, row.content]), [[turn.id, turn.content]]);
        assert.deepEqual(kept.workspaces, privateWorkspace ? [extra] : [primary, extra]);
        assert.equal(kept.workspace, privateWorkspace ? '' : primary);
        assert.equal(historyArchivePath({ id: kept.id, workspace: s.executionFolder(kept) }), files[0]);
        files.forEach((file, index) => assert.equal(readFileSync(file, 'utf8'), archiveContents[index]));
        assert.equal(s.list(world ? 'workbench' : 'world').chats.some(row => row.id === kept.id), true);
        assert.equal(s.list(surface).chats.some(row => row.id === kept.id), !world && mode === 'move');
        assert.equal(kept.group_id, world || unassigned ? null : room.id);
        assert.equal(kept.world_visible, world ? 0 : 1);
        assert.equal(kept.project_id, world && !unassigned ? projectId : null);
        assert.equal(kept.project_bound, Number(world || mode === 'move'));
        assert.equal(s.rooms().some(row => row.id === room.id), !world);
        assert.equal(!!s.workbench.get(projectId), world);
        assert.equal(!!s.chat(exclusive.id), mode === 'move');
        assert.equal(existsSync(exclusiveFile), mode === 'move');
        if (mode === 'export') {
          assert.equal(result.exportedCount, 2);
          const exports = readdirSync(result.exportedPath);
          for (const suffix of ['.md', '.html', '.starport.json']) {
            const file = exports.find(name => name.endsWith(chat.id + suffix));
            assert.ok(file, suffix);
            assert.ok(readFileSync(join(result.exportedPath, file), 'utf8').includes(turn.content));
          }
          s.deleteChat(kept.id);
          assert.equal(s.chat(kept.id), null);
          for (const file of files) assert.equal(existsSync(file), false);
        }
      } finally {
        await hub.close();
      }
    });
  }
}
