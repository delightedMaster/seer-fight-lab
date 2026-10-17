"""Extract local TextAssets without launching or changing the game client."""
import sys, pathlib, json, hashlib
ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'repair/python-packages'))
import UnityPy
DATA = ROOT / 'Seer/Seer/SeerLauncher/Games/NewSeer/Seer_Data'
OUT = ROOT / 'data/client-extracted'
OUT.mkdir(parents=True, exist_ok=True)
bundle = DATA / 'yoo/ConfigPackage/CacheBundleFiles/80/808b915e773503fada2c1840033834d8/__data'
env = UnityPy.load(str(bundle))
inventory = []
for obj in env.objects:
    if obj.type.name != 'TextAsset':
        continue
    item = obj.read()
    name = item.m_Name
    raw = item.m_Script
    if isinstance(raw, str):
        raw = raw.encode('utf-8', errors='surrogateescape')
    target = OUT / (pathlib.Path(name).name + '.bytes')
    target.write_bytes(raw)
    inventory.append(dict(name=name, size=len(raw), sha256=hashlib.sha256(raw).hexdigest(), file=target.name))
(OUT / 'inventory.json').write_text(json.dumps(inventory, ensure_ascii=False, indent=2), encoding='utf-8')
print('Extracted',len(inventory),'TextAssets')
for row in inventory:
    if row['name'].lower() in ['monsters','moves','skill_effect','effectdes','effectinfo','typesrelation','skilltypes','resistance','mintmark','nature','battle_effects','petbook','sp_hide_moves','hide_moves','effectbuff','effectag']:
        raw=(OUT/row['file']).read_bytes()
        print(row['name'],row['size'], repr(raw[:60]))

code_out = ROOT / 'data/client-code'
code_out.mkdir(parents=True, exist_ok=True)
import re
code_inventory=[]
for package, pattern, prefix in [
    ('DefaultPackage',rb'game_dll_[a-z0-9_]+_dll_bytes','game_dll_'),
    ('StartupPackage',rb'startuppackage_assets_game_startup_dll_[a-z0-9_]+_dll_bytes','startuppackage_assets_game_startup_dll_')
]:
    manifests=DATA/'yoo'/package/'ManifestFiles'
    version=(manifests/f'PackageManifest_{package}.version').read_text().strip()
    manifest=(manifests/f'PackageManifest_{package}_{version}.bytes').read_bytes()
    for match in re.finditer(pattern,manifest):
        pos=match.end()+6
        cache_hash=manifest[pos:pos+32].decode('ascii')
        file=DATA/'yoo'/package/'CacheRawFiles'/cache_hash[:2]/cache_hash/'__data'
        if not file.exists():
            print('Missing raw DLL',match.group().decode(),cache_hash)
            continue
        raw=file.read_bytes()
        if raw[:2]!=b'MZ':
            raise ValueError(f'Unexpected raw DLL header in {file}')
        if hashlib.md5(raw).hexdigest()!=cache_hash:
            raise ValueError(f'Raw DLL does not match manifest hash: {file}')
        name=match.group().decode().removeprefix(prefix).removesuffix('_dll_bytes')+'.dll'
        (code_out/name).write_bytes(raw)
        code_inventory.append(dict(name=name,package=package,version=version,cache_hash=cache_hash,sha256=hashlib.sha256(raw).hexdigest(),size=len(raw)))
        print('Raw DLL',name,len(raw))
(code_out/'inventory.json').write_text(json.dumps(code_inventory,ensure_ascii=False,indent=2),encoding='utf-8')
