use serde_json::{json, Value};
use std::{io::{self, BufRead, Write}, path::{Path, PathBuf}};
use winclip_core::{choose, Entry, History, Part};

fn order(h: &History) -> Value { json!(h.items.iter().map(|e| json!({"id":e.id,"pinned":e.pinned})).collect::<Vec<_>>()) }
fn handle(h: &mut History, path: &Path, req: Value) -> Result<Value, String> {
    let op = req["op"].as_str().ok_or("missing operation")?;
    let id = || req["id"].as_str().ok_or_else(|| "missing id".to_string());
    match op {
        "init" => Ok(json!({"entries":h.items,"order":order(h)})),
        "choose" => { let m: Vec<String> = serde_json::from_value(req["mimes"].clone()).map_err(|_| "invalid MIME list")?; Ok(json!({"mimes":choose(&m)})) },
        "capture" => {
            let parts: Vec<Part> = serde_json::from_value(req["parts"].clone()).map_err(|_| "invalid parts")?;
            let entry = Entry::capture(parts);
            let added = match entry { Some(e) => { if h.add(e) { h.items.first() } else { None } }, None => None };
            Ok(json!({"entry":added,"order":order(h)}))
        },
        "pin" | "remove" | "clear" => {
            let mut save_error = false;
            match op {
                "pin" => { if h.pin(id()?) { save_error = h.save(path).is_err(); } },
                "remove" => { let id=id()?; let pinned=h.items.iter().any(|e| e.id==id && e.pinned); h.remove(id); if pinned { save_error=h.save(path).is_err(); } },
                _ => h.clear(),
            }
            Ok(json!({"order":order(h),"save_error":save_error}))
        },
        _ => Err("unknown operation".into()),
    }
}
fn main() -> io::Result<()> {
    let mut args=std::env::args_os().skip(1);
    let path=match (args.next(),args.next(),args.next()) {
        (Some(flag),Some(path),None) if flag=="--store" => PathBuf::from(path),
        _ => { eprintln!("Usage: winclip-core --store /path/to/pinned.json"); std::process::exit(2); }
    };
    let mut history=History::load(&path).unwrap_or_else(|_| { eprintln!("WinClip: could not read pinned history"); History::default() });
    let stdin=io::stdin(); let stdout=io::stdout(); let mut input=stdin.lock(); let mut output=stdout.lock();
    let mut line=String::new();
    loop {
        line.clear();
        if input.read_line(&mut line)?==0 { break; }
        let reply=match serde_json::from_str::<Value>(&line) {
            Ok(req)=>match handle(&mut history,&path,req) { Ok(v)=>json!({"ok":true,"result":v}), Err(e)=>json!({"ok":false,"error":e}) },
            Err(_)=>json!({"ok":false,"error":"invalid JSON"}),
        };
        serde_json::to_writer(&mut output,&reply).map_err(io::Error::other)?;
        output.write_all(b"\n")?; output.flush()?;
    }
    Ok(())
}
