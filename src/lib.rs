use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, io::{self, Read, Write}, os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt}, path::Path};

pub const LIMIT: usize = 25;
pub const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_FILE: u64 = 150 * 1024 * 1024;
const TYPES: [&str; 8] = ["text/plain;charset=utf-8", "text/plain", "UTF8_STRING", "text/html", "image/png", "image/jpeg", "image/bmp", "image/x-bmp"];

pub fn is_text(m: &str) -> bool { m == "UTF8_STRING" || m.starts_with("text/plain") }
pub fn choose(mimes: &[String]) -> Vec<String> {
    if mimes.iter().any(|m| { let m = m.to_ascii_lowercase();
        ["passwordmanagerhint", "concealedtype", "x-kde-secret", "x-keepass", "x-sensitive"].iter().any(|s| m.contains(*s)) || m == "text/uri-list" || m == "x-special/gnome-copied-files"
    }) { return vec![]; }
    let has = |s: &str| mimes.iter().any(|m| m == s);
    let text = TYPES[..3].iter().copied().find(|s| has(s));
    let html = has("text/html");
    let image = TYPES[4..].iter().copied().find(|s| has(s));
    let mut result = Vec::new();
    if let Some(t) = text { result.push(t.to_owned()); }
    if html { result.push("text/html".into()); }
    if result.is_empty() { if let Some(i) = image { result.push(i.to_owned()); } }
    result
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Part { pub mime: String, pub size: usize, pub data: String }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Entry { pub id: String, pub preview: String, pub pinned: bool, pub parts: Vec<Part> }
fn valid_parts(parts: &[Part]) -> bool {
    if parts.is_empty() { return false; }
    let mut total = 0usize;
    for p in parts {
        if !TYPES.contains(&p.mime.as_str()) || p.size == 0 || p.size > MAX_BYTES || p.data.len() != 4 * ((p.size + 2) / 3) { return false; }
        total += p.size;
        if total > MAX_BYTES || !matches!(STANDARD.decode(&p.data), Ok(b) if b.len() == p.size) { return false; }
    }
    true
}
impl Entry {
    pub fn capture(parts: Vec<Part>) -> Option<Self> {
        if !valid_parts(&parts) { return None; }
        let first = &parts[0];
        let preview = if first.mime.starts_with("image/") { "Image".into() } else {
            let bytes = STANDARD.decode(&first.data).ok()?;
            let text = String::from_utf8_lossy(&bytes);
            let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
            // JS v3 used slice(0,1200): preserve its UTF-16 length limit without splitting a surrogate pair.
            let mut len = 0;
            text.chars().take_while(|c| { len += c.len_utf16(); len <= 1200 }).collect::<String>()
        };
        if preview.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}').is_empty() { return None; }
        let mut h = Sha256::new();
        for (i, p) in parts.iter().enumerate() {
            if i != 0 { h.update(b"|"); }
            h.update(if is_text(&p.mime) { "text/plain" } else { &p.mime });
            h.update(b":"); h.update(p.data.as_bytes());
        }
        let id = format!("{:x}", h.finalize());
        Some(Self { id, preview, pinned: false, parts })
    }
}

#[derive(Default)]
pub struct History { pub items: Vec<Entry> }
impl History {
    pub fn from_pinned(entries: Vec<Entry>) -> Self {
        let mut h = Self::default();
        for e in entries.into_iter().take(LIMIT).rev() { if e.pinned { h.add(e); } }
        h
    }
    pub fn add(&mut self, mut entry: Entry) -> bool {
        if !valid_parts(&entry.parts) { return false; }
        let old = self.items.iter().position(|e| e.id == entry.id);
        if old.is_none() && self.items.len() >= LIMIT && self.items.iter().all(|e| e.pinned) { return false; }
        if let Some(i) = old { entry.pinned |= self.items.remove(i).pinned; }
        self.items.insert(0, entry);
        while self.items.len() > LIMIT {
            if let Some(i) = self.items.iter().rposition(|e| !e.pinned) { self.items.remove(i); } else { break; }
        }
        true
    }
    pub fn pin(&mut self, id: &str) -> bool {
        if let Some(e) = self.items.iter_mut().find(|e| e.id == id) { e.pinned = !e.pinned; true } else { false }
    }
    pub fn remove(&mut self, id: &str) -> bool {
        let old = self.items.len(); self.items.retain(|e| e.id != id); self.items.len() != old
    }
    pub fn clear(&mut self) { self.items.retain(|e| e.pinned); }
    pub fn pinned(&self) -> Vec<&Entry> { self.items.iter().filter(|e| e.pinned).collect() }
    pub fn load(path: &Path) -> io::Result<Self> {
        let file = match fs::File::open(path) { Ok(f) => f, Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Self::default()), Err(e) => return Err(e) };
        if file.metadata()?.len() > MAX_FILE { return Err(io::Error::new(io::ErrorKind::InvalidData, "pinned file too large")); }
        let mut buf = Vec::new(); file.take(MAX_FILE + 1).read_to_end(&mut buf)?;
        if buf.len() as u64 > MAX_FILE { return Err(io::Error::new(io::ErrorKind::InvalidData, "pinned file too large")); }
        let values: Vec<serde_json::Value> = serde_json::from_slice(&buf).map_err(io::Error::other)?;
        let entries = values.into_iter().take(LIMIT).filter_map(|v| serde_json::from_value(v).ok()).collect();
        Ok(Self::from_pinned(entries))
    }
    pub fn save(&self, path: &Path) -> io::Result<()> {
        let dir = path.parent().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing parent directory"))?;
        fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        // Create a private temporary file in the same directory, then atomically replace the original.
        let tmp = dir.join(format!(".pinned-{}-{}.tmp", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos()));
        let mut f = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
        let result = (|| { serde_json::to_writer(&mut f, &self.pinned()).map_err(io::Error::other)?; f.flush()?; f.sync_all()?; fs::rename(&tmp, path)?; Ok(()) })();
        if result.is_err() { let _ = fs::remove_file(&tmp); }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn p(s: &[u8], mime: &str) -> Part { Part { mime: mime.into(), size: s.len(), data: STANDARD.encode(s) } }
    fn e(id: &str, pinned: bool) -> Entry { Entry { id: id.into(), preview: id.into(), pinned, parts: vec![p(id.as_bytes(), "text/plain")] } }
    fn ids(h: &History) -> Vec<&str> { h.items.iter().map(|e| e.id.as_str()).collect() }
    fn choose_str(m: &[&str]) -> Vec<String> { choose(&m.iter().map(|s| s.to_string()).collect::<Vec<_>>()) }
    #[test] fn empty() { assert!(History::default().items.is_empty()); }
    #[test] fn newest_first() { let mut h=History::default(); h.add(e("a",false)); h.add(e("b",false)); assert_eq!(ids(&h), vec!["b","a"]); }
    #[test] fn duplicates_preserve_pin() { let mut h=History::default(); h.add(e("a",false)); h.pin("a"); h.add(e("b",false)); h.add(e("a",false)); assert_eq!(ids(&h),vec!["a","b"]); assert!(h.items[0].pinned); }
    #[test] fn cap_evicts_unpinned() { let mut h=History::default(); h.add(e("pin",true)); for i in 0..30 { h.add(e(&i.to_string(),false)); } assert_eq!(h.items.len(),LIMIT); assert!(ids(&h).contains(&"pin")); assert!(!ids(&h).contains(&"0")); }
    #[test] fn all_pinned() { let mut h=History::default(); for i in 0..LIMIT { h.add(e(&i.to_string(),true)); } assert!(!h.add(e("new",false))); assert_eq!(h.items.len(),LIMIT); }
    #[test] fn clear_keeps_pins() { let mut h=History::default(); h.add(e("a",true)); h.add(e("b",false)); h.clear(); assert_eq!(ids(&h),vec!["a"]); }
    #[test] fn delete() { let mut h=History::default(); h.add(e("a",true)); h.add(e("b",false)); assert!(h.remove("a")); assert!(h.remove("b")); assert!(!h.remove("b")); }
    #[test] fn pin_toggle() { let mut h=History::default(); h.add(e("a",false)); assert!(h.pin("a")); assert_eq!(h.pinned().len(),1); h.pin("a"); assert!(h.pinned().is_empty()); assert!(!h.pin("missing")); }
    #[test] fn restore_order() { let h=History::from_pinned(vec![e("c",true),e("b",false),e("a",true)]); assert_eq!(ids(&h),vec!["c","a"]); }
    #[test] fn unicode() { let s="தமிழ் 🐧 café"; let x=Entry::capture(vec![p(s.as_bytes(),"text/plain")]).unwrap(); assert_eq!(x.preview,s); assert_eq!(STANDARD.decode(&x.parts[0].data).unwrap(),s.as_bytes()); }
    #[test] fn size_cap() { assert!(Entry::capture(vec![p(&vec![b'x';MAX_BYTES],"text/plain")]).is_some()); assert!(Entry::capture(vec![p(&vec![b'x';MAX_BYTES+1],"text/plain")]).is_none()); }
    #[test] fn combined_cap() { assert!(Entry::capture(vec![p(&vec![b'x';MAX_BYTES],"text/plain"),p(b"x","text/html")]).is_none()); }
    #[test] fn corrupted() { let mut a=e("bad",true); a.parts[0].data="@@@@".into(); assert!(History::from_pinned(vec![a]).items.is_empty()); }
    #[test] fn file_unknown() { assert!(choose_str(&["application/octet-stream"]).is_empty()); assert!(choose_str(&["text/plain","text/uri-list"]).is_empty()); }
    #[test] fn password_hint() { assert!(choose_str(&["text/plain","x-kde-passwordManagerHint"]).is_empty()); }
    #[test] fn plain_html() { assert_eq!(choose_str(&["text/html","text/plain"]),vec!["text/plain","text/html"]); assert!(is_text("UTF8_STRING")); }
    #[test] fn image() { let b=[137,80,78,71,13,10,26,10]; let a=Entry::capture(vec![p(&b,"image/png")]).unwrap(); assert_eq!(a.preview,"Image"); assert_eq!(STANDARD.decode(&a.parts[0].data).unwrap(),b); assert_eq!(choose_str(&["image/png"]),vec!["image/png"]); }
    #[test] fn alias_hash() { let a=Entry::capture(vec![p(b"hello","text/plain")]).unwrap(); let b=Entry::capture(vec![p(b"hello","UTF8_STRING")]).unwrap(); assert_eq!(a.id,b.id); assert_eq!(a.id,format!("{:x}",Sha256::digest(b"text/plain:aGVsbG8="))); }
    #[test] fn blank_and_preview() { assert!(Entry::capture(vec![p(b" \n","text/plain")]).is_none()); assert_eq!(Entry::capture(vec![p("🐧".repeat(800).as_bytes(),"text/plain")]).unwrap().preview.chars().count(),600); }
    #[test] fn persistence_private() { let dir=std::env::temp_dir().join(format!("winclip-test-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos())); let path=dir.join("pinned.json"); let mut h=History::default(); h.add(e("a",true)); h.add(e("b",false)); h.save(&path).unwrap(); assert_eq!(ids(&History::load(&path).unwrap()),vec!["a"]); assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777,0o600); fs::remove_dir_all(dir).unwrap(); }
}
