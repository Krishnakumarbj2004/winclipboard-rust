import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const src=fs.readFileSync(new URL('../extension/bridge.js',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replaceAll('export ','')+'\nRustHistory;';
function setup(handler){
    let buffer=Buffer.alloc(0), replies=[], cancelled=false, ended=false, changes=0, errors=0;
    const requests=[];
    const input={write_bytes_async(chunk,_p,_c,cb){const n=Math.min(13,chunk.data.length);buffer=Buffer.concat([buffer,Buffer.from(chunk.data.subarray(0,n))]);const nl=buffer.indexOf(10);if(nl>=0){const r=JSON.parse(buffer.subarray(0,nl).toString());requests.push(r);replies.push(JSON.stringify(handler(r)));buffer=buffer.subarray(nl+1);}queueMicrotask(()=>cb(input,n));},write_bytes_finish:n=>n,close(){ended=true;}};
    const output={read_line_async(_p,_c,cb){queueMicrotask(()=>cb(output,replies.shift()??null));},read_line_finish_utf8:r=>[r]};
    const Gio={Cancellable:class{cancel(){cancelled=true;}},Subprocess:{new:()=>({get_stdin_pipe:()=>input,get_stdout_pipe:()=>output,force_exit(){ended=true;}})},SubprocessFlags:{STDIN_PIPE:1,STDOUT_PIPE:2},DataInputStream:class{constructor(){return output;}}};
    const GLib={Bytes:class{constructor(data){this.data=data;}},PRIORITY_DEFAULT:0};
    const RustHistory=vm.runInNewContext(src,{Gio,GLib,TextEncoder});
    const h=new RustHistory('/binary','/store',()=>changes++,()=>errors++);
    return {h,requests,changes:()=>changes,errors:()=>errors,cancelled:()=>cancelled,ended:()=>ended};
}
const good=result=>({ok:true,result});
const entry=(id,pinned=false)=>({id,pinned,preview:id,parts:[]});
const order=(...items)=>items.map(({id,pinned})=>({id,pinned}));
test('init, capture delta, pin delta and removal are projected in Rust order',async()=>{
    const a=entry('a',true),b=entry('b');const s=setup(r=>good(r.op==='init'?{entries:[a],order:order(a)}:r.op==='capture'?{entry:b,order:order(b,a)}:r.op==='pin'?{order:order({...b,pinned:true},a)}:{order:order(a)}));
    await s.h.request({op:'init'});await s.h.request({op:'capture',parts:[]});await s.h.request({op:'pin',id:'b'});
    assert.equal(s.h.items[0].id,'b');assert.equal(s.h.items[0].pinned,true);assert.equal(s.h.items[1].id,'a');
    await s.h.request({op:'remove',id:'b'});assert.equal(s.h.items.length,1);assert.equal(s.changes(),4);
});
test('partial writes and queued requests preserve framing, order and Unicode',async()=>{
    const s=setup(r=>good({mimes:r.mimes}));
    const [a,b]=await Promise.all([s.h.request({op:'choose',mimes:['தமிழ் 🐧']}),s.h.request({op:'choose',mimes:['text/plain']})]);
    assert.equal(a.mimes[0],'தமிழ் 🐧');assert.equal(b.mimes[0],'text/plain');assert.equal(s.requests.length,2);assert.equal(s.changes(),0);
});
test('failed operation does not break subsequent queued requests',async()=>{
    const s=setup(r=>r.op==='bad'?{ok:false,error:'unknown operation'}:good({order:[]}));
    await assert.rejects(s.h.request({op:'bad'}),/unknown operation/);await s.h.request({op:'clear'});assert.equal(s.changes(),1);
});
test('save failure reported and cache updated',async()=>{
    const s=setup(()=>good({order:[],save_error:true}));await s.h.request({op:'pin',id:'a'});assert.equal(s.errors(),1);assert.equal(s.changes(),1);
});
test('closing cancels the bridge and rejects new operations',async()=>{
    const s=setup(()=>good({order:[]}));await s.h.request({op:'init'});s.h.close();await assert.rejects(s.h.request({op:'clear'}),/stopped/);assert.equal(s.cancelled(),true);assert.equal(s.ended(),true);
});
