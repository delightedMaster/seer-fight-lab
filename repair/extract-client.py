"""Extract local TextAssets without launching or changing the game client."""
import sys, pathlib, json, hashlib, os, argparse, re
ROOT = pathlib.Path(__file__).resolve().parents[1]
if (ROOT / 'repair/python-packages').exists():
    sys.path.insert(0, str(ROOT / 'repair/python-packages'))
import UnityPy

parser = argparse.ArgumentParser(description='Extract Seer Unity client configs and raw DLLs.')
parser.add_argument('--launcher', default=os.environ.get('SEER_LAUNCHER_DIR', ''), help='Path to SeerLauncher directory or Seer_Data directory')
args = parser.parse_args()

def resolve_seer_data(launcher_arg: str) -> pathlib.Path:
    candidates = []
    if launcher_arg:
        p = pathlib.Path(launcher_arg)
        candidates.extend([p, p / 'Games/NewSeer/Seer_Data', p / 'NewSeer/Seer_Data', p / 'Seer_Data'])
    candidates.extend([
        ROOT / 'Seer/Seer/SeerLauncher/Games/NewSeer/Seer_Data',
        pathlib.Path(r'D:\game\SeerLauncher\Games\NewSeer\Seer_Data'),
    ])
    for c in candidates:
        if (c / 'yoo/ConfigPackage').exists():
            return c
    raise FileNotFoundError(f'Could not locate Seer_Data/yoo/ConfigPackage from: {candidates}')

def resolve_config_bundle(data_dir: pathlib.Path) -> tuple[pathlib.Path, str]:
    pkg = data_dir / 'yoo/ConfigPackage'
    manifests = pkg / 'ManifestFiles'
    version = (manifests / 'PackageManifest_ConfigPackage.version').read_text(encoding='utf-8').strip()
    manifest_bytes = (manifests / f'PackageManifest_ConfigPackage_{version}.bytes').read_bytes()
    cache_dir = pkg / 'CacheBundleFiles'
    bundles = [p for p in cache_dir.rglob('__data') if p.is_file()]
    for b in bundles:
        h = b.parent.name.encode('ascii')
        if h in manifest_bytes:
            return b, version
    if len(bundles) == 1:
        return bundles[0], version
    raise FileNotFoundError(f'Could not match ConfigPackage bundle for version {version} among {len(bundles)} cached bundles')

DATA = resolve_seer_data(args.launcher)
bundle, config_version = resolve_config_bundle(DATA)
print(f'Using Seer_Data: {DATA}')
print(f'ConfigPackage version: {config_version}, bundle: {bundle}')

OUT = ROOT / 'data/client-extracted'
OUT.mkdir(parents=True, exist_ok=True)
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
print('Extracted', len(inventory), 'TextAssets')
for row in inventory:
    if row['name'].lower() in ['monsters','moves','skill_effect','effectdes','effectinfo','typesrelation','skilltypes','resistance','mintmark','nature','battle_effects','petbook','sp_hide_moves','hide_moves','effectbuff','effectag']:
        raw = (OUT / row['file']).read_bytes()
        print(row['name'], row['size'], repr(raw[:60]))

code_out = ROOT / 'data/client-code'
code_out.mkdir(parents=True, exist_ok=True)
code_inventory = []
for package, pattern, prefix in [
    ('DefaultPackage', rb'game_dll_[a-z0-9_]+_dll_bytes', 'game_dll_'),
    ('StartupPackage', rb'startuppackage_assets_game_startup_dll_[a-z0-9_]+_dll_bytes', 'startuppackage_assets_game_startup_dll_')
]:
    manifests = DATA / 'yoo' / package / 'ManifestFiles'
    version = (manifests / f'PackageManifest_{package}.version').read_text(encoding='utf-8').strip()
    manifest = (manifests / f'PackageManifest_{package}_{version}.bytes').read_bytes()
    for match in re.finditer(pattern, manifest):
        pos = match.end() + 6
        cache_hash = manifest[pos:pos+32].decode('ascii')
        file = DATA / 'yoo' / package / 'CacheRawFiles' / cache_hash[:2] / cache_hash / '__data'
        if not file.exists():
            print('Missing raw DLL', match.group().decode(), cache_hash)
            continue
        raw = file.read_bytes()
        if raw[:2] != b'MZ':
            raise ValueError(f'Unexpected raw DLL header in {file}')
        if hashlib.md5(raw).hexdigest() != cache_hash:
            raise ValueError(f'Raw DLL does not match manifest hash: {file}')
        name = match.group().decode().removeprefix(prefix).removesuffix('_dll_bytes') + '.dll'
        (code_out / name).write_bytes(raw)
        code_inventory.append(dict(name=name, package=package, version=version, cache_hash=cache_hash, sha256=hashlib.sha256(raw).hexdigest(), size=len(raw)))
        print('Raw DLL', name, len(raw))
(code_out / 'inventory.json').write_text(json.dumps(code_inventory, ensure_ascii=False, indent=2), encoding='utf-8')
