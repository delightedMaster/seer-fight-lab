"""Safely unpack MW APK and inventory data/code without installing or running it."""
import pathlib,zipfile,json,re,struct,hashlib,sys
sys.stdout.reconfigure(encoding='utf-8')
ROOT=pathlib.Path(__file__).resolve().parents[1]
APK=ROOT/'Seer/MW/MW-manual-24.02.25.2007.apk'
OUT=ROOT/'Seer/MW/unpacked'
OUT.mkdir(parents=True,exist_ok=True)
inventory=[]
with zipfile.ZipFile(APK) as apk:
    if sum(i.file_size for i in apk.infolist())>512*1024*1024:
        raise ValueError('Unexpectedly large APK contents')
    for info in apk.infolist():
        target=(OUT/info.filename).resolve()
        if not target.is_relative_to(OUT.resolve()):raise ValueError('Unsafe ZIP path')
        if info.is_dir():continue
        target.parent.mkdir(parents=True,exist_ok=True)
        raw=apk.read(info)
        target.write_bytes(raw)
        inventory.append(dict(name=info.filename,bytes=len(raw),sha256=hashlib.sha256(raw).hexdigest()))
(OUT.parent/'apk-inventory.json').write_text(json.dumps(inventory,indent=2),encoding='utf-8')
print('Extracted',len(inventory),'files',sum(i['bytes'] for i in inventory),'bytes')
for i in inventory:
    if i['name'].startswith('assets/') or i['name'].endswith(('.dex','.db','.sqlite','.json','.xml','.csv')):
        print(i['name'],i['bytes'])

def uleb(raw,p):
    n=0;shift=0
    while True:
        b=raw[p];p+=1;n|=(b&127)<<shift
        if b<128:return n,p
        shift+=7
        if shift>35:raise ValueError('Malformed ULEB')
for file in OUT.glob('classes*.dex'):
    raw=file.read_bytes()
    if not raw.startswith(b'dex\n'):raise ValueError('Unexpected DEX header')
    count,offset=struct.unpack_from('<II',raw,56)
    strings=[]
    for i in range(count):
        p=struct.unpack_from('<I',raw,offset+4*i)[0]
        _,p=uleb(raw,p)
        end=raw.index(0,p)
        strings.append(raw[p:end].decode('utf-8',errors='replace'))
    (OUT.parent/(file.name+'.strings.json')).write_text(json.dumps(strings,ensure_ascii=False,indent=2),encoding='utf-8')
    relevant=[s for s in strings if len(s)<600 and re.search(r'https?://|skill_effect|effectInfo|peekay|mw_manual|\.db$|\.xml$|\.json$|\.zip$|\.sqlite$|SideEffect|效果',s,re.I)]
    (OUT.parent/(file.name+'.relevant-strings.json')).write_text(json.dumps(relevant,ensure_ascii=False,indent=2),encoding='utf-8')
    print('DEX',file.name,'strings',count)
    for s in relevant[:150]:print(ascii(s))
