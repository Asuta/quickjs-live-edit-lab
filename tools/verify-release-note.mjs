// Release-note issuance and CLI entry points, independent of browser timing or actual gameplay.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFile,mkdir,mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createNoteConsumer,readReleaseNote,releaseNoteFile} from '../framework/runtime/release-note.mjs';

const temp=await mkdtemp(path.join(await realpath(tmpdir()),'qjs-note-'));
const game=path.join(temp,'game'),alias=path.join(temp,'linked game'),dir=pathToFileURL(game+path.sep);
try{
  await mkdir(path.join(game,'runtime'),{recursive:true});
  for(const name of ['release-note.mjs','publication.mjs']){
    await copyFile(new URL('../framework/runtime/'+name,import.meta.url),path.join(game,'runtime',name));
  }
  for(const name of ['game.mjs','renderer.mjs','listeners.json','migration.mjs','input.mjs'])await writeFile(path.join(game,name),'initial');
  await symlink(game,alias,process.platform==='win32'?'junction':'dir');
  const entry=path.join(alias,'runtime','release-note.mjs');
  function cli(...args){
    const r=spawnSync(process.execPath,[entry,...args],{cwd:alias,encoding:'utf8'});
    if(r.error)throw r.error;
    return r;
  }
  const help=cli('--help');assert.equal(help.status,0);assert.match(help.stdout,/scene\|input/);
  const invalid=cli('invalid');assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/用法/);
  for(const channel of ['scene','input']){
    const file=releaseNoteFile(dir,channel),text='本次改动';
    const issue=async()=>{const r=cli(channel,text);assert.equal(r.status,0,r.stderr);const note=await readReleaseNote(file);assert.ok(r.stdout.includes(note.hash));return note;};
    const first=await issue(),consume=await createNoteConsumer(dir,channel);
    assert.equal(consume(first,first.hash),text);
    assert.equal(consume(first,'different release'),undefined);
    assert.equal(consume(first,first.hash),undefined); // A -> B -> A, same process
    const restarted=await createNoteConsumer(dir,channel);
    assert.equal(restarted(first,first.hash),undefined);
    const second=await issue();assert.notEqual(second.id,first.id);
    assert.equal(restarted(second,second.hash),text); // explicitly issue the same text again
    const missed=await issue();assert.equal(restarted(missed,'different release'),undefined);
    assert.equal(restarted(missed,missed.hash),undefined);
    await writeFile(file,JSON.stringify({channel,hash:first.hash,summary:'旧格式说明'}));
    const legacy=await readReleaseNote(file);assert.equal(restarted(legacy,legacy.hash),'旧格式说明');
    assert.equal((await createNoteConsumer(dir,channel))(await readReleaseNote(file),legacy.hash),undefined);
    await writeFile(new URL(`.release-note-${channel}-used.json`,dir),'{');
    const recover=await createNoteConsumer(dir,channel);
    assert.equal(recover(legacy,legacy.hash),undefined);
    const fresh=await issue();assert.equal(recover(fresh,fresh.hash),text);
  }
  console.log('PASS release notes: CLI through directory link, both channels single-use across rollback/restart, explicit reissue and legacy notes');
}finally{
  if(await realpath(temp)===temp&&path.dirname(temp)===await realpath(tmpdir())&&path.basename(temp).startsWith('qjs-note-'))await rm(temp,{recursive:true,force:true});
}
