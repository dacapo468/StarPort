import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMentions } from '../src/workflows/planning.mjs';

test('mention boundaries skip embedded identifiers and email while preserving Chinese prose and longest names', () => {
  const people = [{name:'Gem', id:'short'}, {name:'Gemini', id:'g'}, {name:'星港', id:'s'}, {name:'bücher', id:'books'}];
  for (const text of ['me@Gemini.com', 'abc123＠Gem', 'repo_@Gemini','josé@Gemini.com','"team lead"@Gemini.com','@Gemini.com', 'first.last+tag@Gemini',
    '联系方式 小林@Gemini-研发.公司', '小林@星港.公司', '小林@bücher.example',
    '联系方式 小林@Gemini-team.com', '小林@Gemini-team.xn--55qx5d', '@Gemini-team.example.com']) {
    assert.deepEqual(parseMentions(text, people), [], text);
  }
  const hits = parseMentions('请＠Gemini看看@主模型核查', people, {main:true});
  assert.deepEqual(hits.map(h=>[h.companion.id,h.segment]), [['g','看看'], ['main','核查']]);
  assert.deepEqual(parseMentions('请@Gemini帮我看', people).map(h=>h.companion.id), ['g']);
});

test('Chinese instructions can mention a companion immediately before a filename', () => {
  const people = [{name:'Gemini', id:'g'}, {name:'Bob', id:'b'}, {name:'小助手', id:'helper'}];
  for (const [text, expected] of [
    ['@Gemini先读paper.tex，再@Bob复核', ['g','b']],
    ['请@Gemini先读paper.tex', ['g']],
    ['@小助手看paper.tex', ['helper']],
    ['请＠Gemini先读paper.tex', ['g']],
    ['＠Gemini.com', ['g']],
    ['请＠Gemini.com', ['g']],
  ]) {
    assert.deepEqual(parseMentions(text, people).map(hit => hit.companion.id), expected, text);
  }
});

test('explicit selections resolve identical names and reject stale or forged bindings', () => {
  const members = [{name:'Gemini', id:'a'}, {name:'Gemini', id:'b'}];
  assert.throws(() => parseMentions('@Gemini todo', members), /同名/);
  const ref = {start:0,end:7,companionId:'b'};
  assert.equal(parseMentions('@Gemini todo',members,{refs:[ref]})[0].companion.id,'b');
  for(const bad of [[{...ref,companionId:'not-in-room'}],[{...ref,end:4}],[{...ref,start:1}],[ref,ref],{}]) {
    assert.throws(() => parseMentions('@Gemini todo',members,{refs:bad}),/失效/);
  }
});
