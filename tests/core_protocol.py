"""End-to-end Rust subprocess protocol and v3 persistence compatibility."""
import base64, hashlib, json, pathlib, subprocess, sys, tempfile
binary = str(pathlib.Path(sys.argv[1]).resolve())
def part(s):
    return {'mime':'text/plain','data':base64.b64encode(s).decode(),'size':len(s)}
def entry(s):
    p=part(s); return {'id':hashlib.sha256(('text/plain:'+p['data']).encode()).hexdigest(),'preview':s.decode(),'pinned':True,'parts':[p]}
with tempfile.TemporaryDirectory() as tmp:
    path=pathlib.Path(tmp)/'winclip'/'pinned.json'; path.parent.mkdir()
    original=entry(b'v3 pinned entry'); path.write_text(json.dumps([original]))
    def start(): return subprocess.Popen([binary,'--store',str(path)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding='utf-8')
    def req(p,op,**kw):
        p.stdin.write(json.dumps(dict(op=op,**kw))+'\n'); p.stdin.flush()
        r=json.loads(p.stdout.readline()); assert r['ok'], r; return r['result']
    p=start()
    try:
        assert req(p,'init')['entries']==[original]
        assert req(p,'choose',mimes=['text/plain','text/html'])['mimes']==['text/plain','text/html']
        a=req(p,'capture',parts=[part(b'new')])['entry']; assert a['preview']=='new'
        assert req(p,'pin',id=a['id'])['order'][0]['pinned']
        req(p,'capture',parts=[part(b'temporary')]); req(p,'clear')
        assert [x['id'] for x in req(p,'init')['entries']]==[a['id'],original['id']]
        req(p,'remove',id=original['id']); assert path.stat().st_mode & 0o777 == 0o600
    finally:
        p.stdin.close(); assert p.wait(timeout=10)==0
    p=start()
    try:
        assert [x['id'] for x in req(p,'init')['entries']]==[a['id']]
    finally:
        p.stdin.close(); assert p.wait(timeout=10)==0
print('Rust IPC / v3 pinned-history migration checks passed')
