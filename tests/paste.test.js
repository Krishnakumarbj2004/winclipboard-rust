import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../extension/extension.js',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace('export default class WinClip','class WinClip')+'\nWinClip;';
function setup(wm='editor', enabled=true){
 let now=0, callback, focus, mods=0, clipboard, closed=0;const keys=[],logs=[];const target={get_wm_class:()=>wm};focus=target;
 const context={Extension:class{},Meta:{SelectionType:{SELECTION_CLIPBOARD:1}},GLib:{base64_decode:s=>Buffer.from(s,'base64'),get_monotonic_time:()=>now,timeout_add:(_p,_ms,cb)=>{callback=cb;return 42;},Source:{remove:()=>{}},SOURCE_CONTINUE:true,SOURCE_REMOVE:false},TextDecoder,St:{Clipboard:{get_default:()=>({set_text:(_t,s)=>clipboard=s})},ClipboardType:{CLIPBOARD:1}},Clutter:{ModifierType:{SUPER_MASK:1,CONTROL_MASK:2,SHIFT_MASK:4,MOD1_MASK:8,MOD4_MASK:16},KEY_Control_L:10,KEY_Shift_L:11,KEY_v:12,KEY_V:13,KEY_Escape:14,KeyState:{PRESSED:1,RELEASED:0},EVENT_STOP:true},Main:{sessionMode:{isLocked:false},notify:()=>{}},global:{display:{get_focus_window:()=>focus},get_pointer:()=>[0,0,mods]},isText:m=>m==='text/plain',console:{log:s=>logs.push(s),warn:s=>logs.push(s),error:s=>logs.push(s)}};
 const App=vm.runInNewContext(source,context);const app=new App();Object.assign(app,{target,keyboard:{notify_keyval:(_t,k,state)=>keys.push([k,state])},settings:{get_boolean:()=>enabled},live:true,close:()=>closed++,cancelRead:()=>{},pasteTimer:0});
 const item={parts:[{mime:'text/plain',data:Buffer.from('test text').toString('base64')}]};
 return {app,context,keys,logs,target,item,focus:v=>focus=v,mods:v=>mods=v,tick:t=>{now=t;return callback?.();},clipboard:()=>clipboard,closed:()=>closed};
}
test('editor paste restores clipboard and sends Ctrl+V in reverse release order',()=>{const a=setup();a.app.paste(a.item);assert.equal(a.clipboard(),'test text');assert.equal(a.closed(),1);assert.equal(a.tick(120000),false);assert.deepEqual(a.keys,[[10,1],[12,1],[12,0],[10,0]]);});
test('Ptyxis terminal sends Ctrl+Shift+V',()=>{const a=setup('org.gnome.Ptyxis');a.app.paste(a.item);a.tick(120000);assert.deepEqual(a.keys,[[10,1],[11,1],[12,1],[12,0],[11,0],[10,0]]);});
test('waits for original window focus to return',()=>{const a=setup();a.app.paste(a.item);a.focus(null);assert.equal(a.tick(120000),true);assert.equal(a.keys.length,0);a.focus(a.target);assert.equal(a.tick(240000),false);assert.equal(a.keys.length,4);});
test('never sends paste keys to another focused window',()=>{const a=setup();a.app.paste(a.item);a.focus({});assert.equal(a.tick(120000),true);assert.equal(a.tick(2500000),false);assert.equal(a.keys.length,0);});
test('waits for Super release before pasting',()=>{const a=setup();a.app.paste(a.item);a.mods(1);assert.equal(a.tick(120000),true);a.mods(0);assert.equal(a.tick(240000),false);assert.equal(a.keys.length,4);});
test('auto-paste disabled still restores clipboard',()=>{const a=setup('editor',false);a.app.paste(a.item);assert.equal(a.clipboard(),'test text');assert.equal(a.tick(120000),undefined);assert.equal(a.keys.length,0);});
test('locked session cancels queued paste',()=>{const a=setup();a.app.paste(a.item);a.context.Main.sessionMode.isLocked=true;assert.equal(a.tick(120000),false);assert.equal(a.keys.length,0);});
test('key injection error releases previously pressed keys',()=>{const a=setup();a.app.keyboard.notify_keyval=(_t,k,s)=>{if(k===12&&s===1)throw Error('test error');a.keys.push([k,s]);};a.app.paste(a.item);assert.equal(a.tick(120000),false);assert.deepEqual(a.keys,[[10,1],[10,0]]);assert.ok(a.logs.some(x=>x.includes('paste error')));});
