// GNOME Shell transport only. Rust owns history, validation, deduplication and disk writes.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
export const MAX_BYTES = 4 * 1024 * 1024;
export const isText = mime => mime === 'UTF8_STRING' || mime.startsWith('text/plain');

export class RustHistory {
    constructor(binary, storage, onChange, onSaveError) {
        this.items = [];
        this.closed = false;
        this.onChange = onChange;
        this.onSaveError = onSaveError;
        this.queue = Promise.resolve();
        this.cancel = new Gio.Cancellable();
        this.proc = Gio.Subprocess.new([binary, '--store', storage],
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        this.input = this.proc.get_stdin_pipe();
        this.output = new Gio.DataInputStream({base_stream:this.proc.get_stdout_pipe(),close_base_stream:true});
    }
    // Single request in flight. Asynchronous writes and reads never block GNOME's main loop.
    async exchange(req) {
        const payload = new TextEncoder().encode(JSON.stringify(req)+'\n');
        let offset=0;
        while(offset<payload.length) {
            const chunk = new GLib.Bytes(payload.subarray(offset, Math.min(offset+65536,payload.length)));
            const n = await new Promise((resolve,reject)=>this.input.write_bytes_async(chunk,GLib.PRIORITY_DEFAULT,this.cancel,(stream,res)=>{
                try { resolve(stream.write_bytes_finish(res)); } catch(e) { reject(e); }
            }));
            if(n<=0)throw Error('Rust core pipe closed');
            offset+=n;
        }
        const line=await new Promise((resolve,reject)=>this.output.read_line_async(GLib.PRIORITY_DEFAULT,this.cancel,(stream,res)=>{
            try { const [line]=stream.read_line_finish_utf8(res); resolve(line); } catch(e) { reject(e); }
        }));
        if(line===null)throw Error('Rust core exited');
        const response=JSON.parse(line);
        if(!response.ok)throw Error(response.error || 'Rust core request failed');
        return response.result;
    }
    apply(result) {
        if(!result.order)return;
        const cache=new Map(this.items.map(e=>[e.id,e]));
        for(const e of result.entries??[])cache.set(e.id,e);
        if(result.entry)cache.set(result.entry.id,result.entry);
        // This is a UI projection, not a second history engine; Rust provides the order and pins.
        this.items=result.order.map(({id,pinned})=>{
            const entry=cache.get(id);
            if(!entry)throw Error('Rust core returned an unknown history entry');
            return {...entry,pinned};
        });
        if(result.save_error)this.onSaveError?.();
        this.onChange?.();
    }
    request(req) {
        const run=this.queue.then(async()=>{
            if(this.closed)throw Error('Rust core stopped');
            const result=await this.exchange(req);
            if(!this.closed)this.apply(result);
            return result;
        });
        this.queue=run.catch(()=>{});
        return run;
    }
    close() {
        this.closed=true;
        this.cancel.cancel();
        // Close stdin after any in-flight write is cancelled; the child exits on EOF.
        // If a request was interrupted during shutdown, already committed pins remain atomic.
        this.queue.finally(()=>{
            try { this.input.close(null); this.output.close?.(null); } catch(_) { try { this.proc.force_exit(); } catch(_) {} }
        });
        this.items=[];
        this.onChange=null; this.onSaveError=null;
    }
}
