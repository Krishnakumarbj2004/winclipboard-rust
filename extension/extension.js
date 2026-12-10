import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Pango from 'gi://Pango';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {RustHistory, MAX_BYTES, isText} from './bridge.js';
const CLIP = Meta.SelectionType.SELECTION_CLIPBOARD;
const BUS_PATH = '/org/gnome/Shell/Extensions/WinClip';
const XML = '<node><interface name="org.gnome.Shell.Extensions.WinClip"><method name="Open"/></interface></node>';
const decode = bytes => new TextDecoder().decode(bytes);
const bytes = p => new GLib.Bytes(GLib.base64_decode(p.data));
export default class WinClip extends Extension {
    enable() {
        this.live = true; this.serial = 0; this.pasteTimer = 0; this.panel = null; this.owner = null;
        this.settings = this.getSettings();
        const storage = GLib.build_filenamev([GLib.get_user_data_dir(), 'winclip', 'pinned.json']);
        const core = GLib.build_filenamev([this.path, 'winclip-core']);
        this.history = new RustHistory(core, storage,
            ()=>{if(this.live&&this.panel)this.render();},
            ()=>{if(this.live)Main.notify('WinClip','Could not save pinned clipboard items.');});
        const history=this.history;
        history.request({op:'init'}).catch(e=>{if(this.live&&this.history===history){console.error(`WinClip Rust core: ${e.message}`);Main.notify('WinClip','Could not start clipboard history. See GNOME Shell logs.');}});
        this.selection = global.display.get_selection();
        this.signal = this.selection.connect('owner-changed', (_s,type,source) => { if(type===CLIP) this.capture(source); });
        this.sessionSignal = Main.sessionMode.connect('updated',()=>{if(Main.sessionMode.isLocked){this.cancelRead();this.cancelPaste();this.close();}});
        this.keyboard=null;
        try { this.keyboard=global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE); } catch(e) { console.error(`WinClip virtual keyboard: ${e.message??e}`); }
        const action=Main.wm.addKeybinding('winclip-open-history',this.settings,Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,Shell.ActionMode.NORMAL,()=>{console.log('WinClip: shortcut received');this.toggle();});
        console.log(`WinClip Rust v4: shortcut action=${action}; binding=${this.settings.get_strv('winclip-open-history').join(',')}; keyboard=${Boolean(this.keyboard)}`);
        if(action===Meta.KeyBindingAction.NONE)console.warn('WinClip: shortcut registration failed; check conflicting extensions or shortcuts');
        this.bus=Gio.DBusExportedObject.wrapJSObject(XML,{Open:()=>{if(!Main.sessionMode.isLocked&&!this.panel){if(Main.overview.visible){Main.overview.hide();}this.open();}}});
        this.bus.export(Gio.DBus.session,BUS_PATH);
        if(!Main.sessionMode.isLocked) this.capture(null);
    }
    cancelRead(){ this.serial++; this.readCancel?.cancel(); this.readCancel=null; }
    cancelPaste(){if(this.pasteTimer){GLib.Source.remove(this.pasteTimer);this.pasteTimer=0;}}
    async capture(source){
        if(!this.live || Main.sessionMode.isLocked || this.writing || (source && source===this.owner))return;
        this.cancelRead();
        const token=this.serial, cancel=new Gio.Cancellable(); this.readCancel=cancel;
        try {
            const mimes=this.selection.get_mimetypes(CLIP)??[];
            const history=this.history;
            const {mimes:chosen}=await history.request({op:'choose',mimes});
            if(token!==this.serial||!this.live||Main.sessionMode.isLocked||!chosen.length)return;
            const parts=[]; let remaining=MAX_BYTES;
            for(const mime of chosen){
                if(remaining<1)break;
                const out=Gio.MemoryOutputStream.new_resizable();
                try {
                    await new Promise((resolve,reject)=>this.selection.transfer_async(CLIP,mime,remaining+1,out,cancel,(sel,res)=>{try{sel.transfer_finish(res);resolve();}catch(e){reject(e);}}));
                    if(token!==this.serial||!this.live||Main.sessionMode.isLocked)return;
                    if(!out.is_closed())out.close(null);
                    const raw=out.steal_as_bytes();const n=raw.get_size();
                    if(n===0||n>remaining)continue;
                    parts.push({mime,size:n,data:GLib.base64_encode(raw.get_data())});remaining-=n;
                } catch(e) {if(cancel.is_cancelled())return;console.debug(`WinClip: transfer failed for ${mime}: ${e.message}`);}
                finally {try{if(!out.is_closed())out.close(null);}catch(_) {}}
            }
            if(!parts.length||token!==this.serial||!this.live)return;
            if(!Main.sessionMode.isLocked && this.history===history)
                await history.request({op:'capture',parts});
        }catch(e){if(!cancel.is_cancelled())console.error(`WinClip capture: ${e.message}`);}finally{if(this.readCancel===cancel)this.readCancel=null;}
    }
    mutate(op,id){
        const history=this.history, panel=this.panel;
        history.request({op,id}).then(()=>{if(this.live&&this.panel===panel&&panel)panel.grab_key_focus();})
            .catch(e=>{if(this.live&&this.history===history){console.error(`WinClip Rust core: ${e.message}`);Main.notify('WinClip','Could not update clipboard history.');}});
    }
    btn(label,fn,style=''){const b=new St.Button({label,style_class:`wc-btn ${style}`,can_focus:true,reactive:true});b.connect('clicked',fn);return b;}
    toggle(){if(this.panel)this.close();else this.open();}
    open(){
        try { this.buildPanel(); } catch(e) { try{this.close();}catch(cleanup){console.error(`WinClip cleanup: ${cleanup.message??cleanup}`);} console.error(`WinClip UI: ${e.message??e}\n${e.stack??""}`); Main.notify("WinClip", "Could not open clipboard history. See GNOME Shell logs."); }
    }
    buildPanel(){
        if(!this.live||Main.sessionMode.isLocked)return;
        this.cancelPaste();this.target=global.display.get_focus_window();this.openedAt=GLib.get_monotonic_time();this.selected=0;
        console.log(`WinClip: opening popup; target=${Boolean(this.target)}`);
        this.overlay=new St.Widget({reactive:true,layout_manager:new Clutter.FixedLayout()});
        this.overlay.set_size(global.stage.width,global.stage.height);Main.layoutManager.addTopChrome(this.overlay);
        this.panel=new St.BoxLayout({orientation:Clutter.Orientation.VERTICAL,reactive:true,can_focus:true,style_class:'wc-panel'});
        try{if(new Gio.Settings({schema_id:'org.gnome.desktop.interface'}).get_string('color-scheme')==='prefer-dark')this.panel.add_style_class_name('wc-dark');}catch(_){}
        this.overlay.add_child(this.panel);
        const [x,y]=global.get_pointer();const m=Main.layoutManager.monitors.find(a=>x>=a.x&&x<a.x+a.width&&y>=a.y&&y<a.y+a.height)??Main.layoutManager.primaryMonitor;
        const work=Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.monitors.indexOf(m));const w=Math.min(390,work.width-24),h=Math.min(490,work.height-24);
        this.panel.set_size(w,h);this.panel.set_position(Math.max(work.x+8,Math.min(x,work.x+work.width-w-8)),Math.max(work.y+8,Math.min(y,work.y+work.height-h-8)));
        const header=new St.BoxLayout({style_class:'wc-header'});this.panel.add_child(header);
        header.add_child(new St.Icon({gicon:Gio.FileIcon.new(Gio.File.new_for_path(`${this.path}/clipboard.svg`)),icon_size:22}));
        header.add_child(new St.Label({text:'Clipboard',style_class:'wc-title',x_expand:true,y_align:Clutter.ActorAlign.CENTER}));
        header.add_child(this.btn('Clear all',()=>{this.selected=0;this.mutate('clear');},'wc-clear'));
        const close=this.btn('×',()=>this.close());close.accessible_name='Close clipboard';header.add_child(close);
        this.scroll=new St.ScrollView({x_expand:true,y_expand:true,overlay_scrollbars:true});this.scroll.set_policy(St.PolicyType.NEVER,St.PolicyType.AUTOMATIC);this.panel.add_child(this.scroll);
        this.list=new St.BoxLayout({orientation:Clutter.Orientation.VERTICAL,style_class:'wc-list'});if(this.scroll.set_child)this.scroll.set_child(this.list);else this.scroll.add_actor(this.list);
        this.panel.add_child(new St.Label({text:'↑ ↓  Select     Enter  Paste     Esc  Close',style_class:'wc-sub'}));
        this.overlay.connect('button-press-event',(_a,event)=>{if(!this.panel)return Clutter.EVENT_PROPAGATE;const [x,y]=event.get_coords();const [px,py]=this.panel.get_transformed_position();const [w,h]=this.panel.get_transformed_size();if(x<px||x>=px+w||y<py||y>=py+h){this.close();return Clutter.EVENT_STOP;}return Clutter.EVENT_PROPAGATE;});
        this.overlay.connect('key-press-event',(_a,event)=>this.key(event));
        this.grab=Main.pushModal(this.overlay,{actionMode:Shell.ActionMode.POPUP});
        if(!this.grab){this.close();return;}
        this.render();this.panel.grab_key_focus();
    }
    render(){
        if(!this.list)return;this.list.destroy_all_children();this.cards=[];
        const items=this.history.items;this.selected=Math.max(0,Math.min(this.selected,items.length-1));
        if(!items.length){this.list.add_child(new St.Label({text:'Nothing here yet\n\nCopy something to see it in your clipboard.',style_class:'wc-empty'}));return;}
        items.forEach((e,i)=>{
            const card=new St.BoxLayout({orientation:Clutter.Orientation.VERTICAL,style_class:'wc-card'});this.list.add_child(card);this.cards.push(card);
            const paste=new St.Button({reactive:true,can_focus:true,x_expand:true,accessible_name:e.parts[0].mime.startsWith('image/')?'Paste image':`Paste ${e.preview.slice(0,80)}`});
            if(e.parts[0].mime.startsWith('image/')){paste.set_child(new St.Icon({gicon:Gio.BytesIcon.new(bytes(e.parts[0])),icon_size:96}));}
            else {const text=new St.Label({text:e.preview.slice(0,280),style_class:'wc-preview',x_expand:true});text.clutter_text.line_wrap=true;text.clutter_text.line_wrap_mode=Pango.WrapMode.WORD_CHAR;text.clutter_text.ellipsize=Pango.EllipsizeMode.END;text.clutter_text.single_line_mode=false;paste.set_child(text);}
            paste.connect('clicked',()=>this.paste(e));card.add_child(paste);
            const actions=new St.BoxLayout({style_class:'wc-actions'});card.add_child(actions);
            actions.add_child(new St.Label({text:e.parts[0].mime.startsWith('image/')?'Image':e.parts.some(p=>p.mime==='text/html')?'Formatted text':'Text',style_class:'wc-sub',x_expand:true,y_align:Clutter.ActorAlign.CENTER}));
            if(e.parts.some(p=>p.mime==='text/html')&&e.parts.some(p=>isText(p.mime)))actions.add_child(this.btn('HTML',()=>this.paste(e,true)));
            actions.add_child(this.btn(e.pinned?'Unpin':'Pin',()=>{this.mutate('pin',e.id);},e.pinned?'wc-pin':''));
            actions.add_child(this.btn('Delete',()=>{this.mutate('remove',e.id);}));
        });this.highlight();
    }
    highlight(){this.cards?.forEach((c,i)=>{if(i===this.selected)c.add_style_class_name('wc-selected');else c.remove_style_class_name('wc-selected');});}
    key(event){const k=event.get_key_symbol();if(k===Clutter.KEY_Escape){this.close();return Clutter.EVENT_STOP;}if((k===Clutter.KEY_v||k===Clutter.KEY_V)&&(event.get_state()&(Clutter.ModifierType.SUPER_MASK|Clutter.ModifierType.MOD4_MASK))){if(GLib.get_monotonic_time()-this.openedAt>350000)this.close();return Clutter.EVENT_STOP;}
        if(k===Clutter.KEY_Up||k===Clutter.KEY_Down){this.selected=Math.max(0,Math.min(this.history.items.length-1,this.selected+(k===Clutter.KEY_Up?-1:1)));this.highlight();const c=this.cards?.[this.selected];if(c){const a=this.scroll.get_vadjustment();if(a){const top=c.y,bottom=top+c.height;if(top<a.value)a.value=top;else if(bottom>a.value+a.page_size)a.value=bottom-a.page_size;}}return Clutter.EVENT_STOP;}
        if((k===Clutter.KEY_Return||k===Clutter.KEY_KP_Enter)&&global.stage.get_key_focus()===this.panel){const e=this.history.items[this.selected];if(e)this.paste(e);return Clutter.EVENT_STOP;}return Clutter.EVENT_PROPAGATE;
    }
    paste(e,html=false){
        this.cancelRead();this.cancelPaste();const target=this.target;
        const p=(html?e.parts.find(p=>p.mime==='text/html'):e.parts.find(p=>isText(p.mime)))??e.parts[0];
        this.close();
        try{this.writing=true;if(isText(p.mime)){// St.set_text advertises standard text targets; never use St.get_content.
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD,decode(GLib.base64_decode(p.data)));
            }else{this.owner=Meta.SelectionSourceMemory.new(p.mime,bytes(p));this.selection.set_owner(CLIP,this.owner);}
        }catch(err){Main.notify('WinClip','Could not restore clipboard item.');console.error(err);return;}finally{this.writing=false;}
        console.log('WinClip: clipboard item restored');
        if(!this.settings.get_boolean('auto-paste')){console.log('WinClip: auto-paste disabled');return;}
        if(!target||!this.keyboard){console.warn(`WinClip: paste skipped; target=${Boolean(target)} keyboard=${Boolean(this.keyboard)}`);return;}
        const start=GLib.get_monotonic_time();
        this.pasteTimer=GLib.timeout_add(GLib.PRIORITY_DEFAULT,120,()=>{
            if(!this.live||Main.sessionMode.isLocked){this.pasteTimer=0;return GLib.SOURCE_REMOVE;}
            try {
                const focus=global.display.get_focus_window();
                const mods=global.get_pointer()[2];
                const held=mods&(Clutter.ModifierType.SUPER_MASK|Clutter.ModifierType.CONTROL_MASK|Clutter.ModifierType.SHIFT_MASK|Clutter.ModifierType.MOD1_MASK|Clutter.ModifierType.MOD4_MASK);
                if(focus!==target||held){
                    if(GLib.get_monotonic_time()-start<2400000)return GLib.SOURCE_CONTINUE;
                    console.warn(`WinClip: paste skipped; focus restored=${focus===target}; modifiers held=${Boolean(held)}`);
                    this.pasteTimer=0;return GLib.SOURCE_REMOVE;
                }
                this.pasteTimer=0;
                const terminal=/terminal|ptyxis|kgx|org\.gnome\.console|konsole|kitty|alacritty|foot|wezterm|ghostty|terminator|tilix|xterm|blackbox/i.test(target.get_wm_class()??'');
                const keys=terminal?[Clutter.KEY_Control_L,Clutter.KEY_Shift_L,Clutter.KEY_v]:[Clutter.KEY_Control_L,Clutter.KEY_v];
                const pressed=[];
                try {for(const k of keys){this.keyboard.notify_keyval(GLib.get_monotonic_time(),k,Clutter.KeyState.PRESSED);pressed.push(k);}}
                finally {for(const k of pressed.reverse()){try{this.keyboard.notify_keyval(GLib.get_monotonic_time(),k,Clutter.KeyState.RELEASED);}catch(e){console.error(`WinClip: key release failed: ${e.message}`);}}}
                console.log(`WinClip: paste keys sent; terminal=${terminal}`);
            }catch(e){this.pasteTimer=0;console.error(`WinClip: paste error: ${e.message??e}\n${e.stack??''}`);}
            return GLib.SOURCE_REMOVE;
        });
    }
    close(){if(this.grab){Main.popModal(this.grab);this.grab=null;}if(this.overlay){Main.layoutManager.removeChrome(this.overlay);this.overlay.destroy();}this.overlay=null;this.panel=null;this.list=null;this.scroll=null;this.cards=[];}
    disable(){this.live=false;this.cancelRead();this.cancelPaste();this.close();if(this.signal)this.selection.disconnect(this.signal);if(this.sessionSignal)Main.sessionMode.disconnect(this.sessionSignal);Main.wm.removeKeybinding('winclip-open-history');this.bus?.unexport();this.bus=null;this.keyboard=null;this.selection=null;this.owner=null;this.settings=null;this.history?.close();this.history=null;}
}
