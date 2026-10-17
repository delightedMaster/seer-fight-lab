const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const archive = path.resolve(__dirname, '../Seer/seerLaunch/SeerLauncher/resources/app.asar');
const original = fs.readFileSync(archive);
const dataStart = 8 + original.readUInt32LE(4);
const header = JSON.parse(original.subarray(16, 16 + original.readUInt32LE(12)).toString());
const entry = header.files.lib.files['FileUtil.js'];
const source = original.subarray(dataStart + Number(entry.offset), dataStart + Number(entry.offset) + entry.size).toString();
const start = source.indexOf('function getWindowsDiskSpace(driveLetter) {');
const end = source.indexOf('exports.getWindowsDiskSpace = getWindowsDiskSpace;', start);
if (start < 0 || end < 0 || !source.slice(start, end).includes('wmic logicaldisk')) throw new Error('Unexpected source; no changes made');
const replacement = `function getWindowsDiskSpace(driveLetter) {
    return new Promise((resolve, reject) => {
        const match = /^([a-z])(?::[\\\\/]?)?$/i.exec(String(driveLetter));
        if (!match) {
            reject(new Error('Invalid drive letter'));
            return;
        }
        const drive = match[1].toUpperCase();
        const script = "$ErrorActionPreference='Stop'; $disk = New-Object System.IO.DriveInfo('" + drive + ":\\\\'); @{ total = $disk.TotalSize; free = $disk.TotalFreeSpace; available = $disk.AvailableFreeSpace } | ConvertTo-Json -Compress";
        const powershell = path.join(process.env.SystemRoot || 'C:\\\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        require('child_process').execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 }, (error, stdout) => {
            if (error) {
                reject(error);
                return;
            }
            try {
                const disk = JSON.parse(stdout.trim().replace(/^\\uFEFF/, ''));
                if (!['total', 'free', 'available'].every(key => typeof disk[key] === 'number' && Number.isFinite(disk[key]) && disk[key] >= 0) || disk.total <= 0) {
                    throw new Error('Invalid disk space response');
                }
                resolve(disk);
            } catch (err) {
                reject(err);
            }
        });
    });
}
`;
const patched = source.slice(0, start) + replacement + source.slice(end);
new vm.Script(patched, { filename: 'FileUtil.js' });
const context = { exports: {}, require: name => name === './LogUtil' ? {log(){}} : require(name), process, console, Buffer, setTimeout, clearTimeout };
vm.runInNewContext(patched, context);
(async () => {
    for (const drive of ['D', 'C:']) {
        const disk = await context.exports.getWindowsDiskSpace(drive);
        if (disk.available > disk.total || disk.free > disk.total) throw new Error('Invalid disk space values');
        console.log('Disk check passed:', drive, JSON.stringify(disk));
    }
    try { await context.exports.getWindowsDiskSpace('D;exit'); throw new Error('Unsafe drive accepted'); }
    catch (e) { if (e.message !== 'Invalid drive letter') throw e; }
    const bytes = Buffer.from(patched);
    entry.offset = String(original.length - dataStart);
    entry.size = bytes.length;
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    entry.integrity = { algorithm: 'SHA256', hash, blockSize: 4194304, blocks: [hash] };
    const json = Buffer.from(JSON.stringify(header));
    const headerPickle = Buffer.alloc(8 + json.length + (4 - json.length % 4) % 4);
    headerPickle.writeUInt32LE(headerPickle.length - 4, 0);
    headerPickle.writeUInt32LE(json.length, 4);
    json.copy(headerPickle, 8);
    const sizePickle = Buffer.alloc(8);
    sizePickle.writeUInt32LE(4, 0);
    sizePickle.writeUInt32LE(headerPickle.length, 4);
    const rebuilt = Buffer.concat([sizePickle, headerPickle, original.subarray(dataStart), bytes]);
    const rebuiltStart = 8 + rebuilt.readUInt32LE(4);
    const rebuiltHeader = JSON.parse(rebuilt.subarray(16, 16 + rebuilt.readUInt32LE(12)).toString());
    let checked = 0;
    function verify(a,b){for(const [name,v] of Object.entries(a.files||{})){const w=b.files[name];if(v.files)verify(v,w);else if(!v.unpacked){const before=original.subarray(dataStart+Number(v.offset),dataStart+Number(v.offset)+v.size);const after=rebuilt.subarray(rebuiltStart+Number(w.offset),rebuiltStart+Number(w.offset)+w.size);if(v===entry){if(!after.equals(bytes))throw new Error('Patch mismatch');}else if(!before.equals(after))throw new Error('Changed unexpected file: '+name);checked++;}}}
    const originalHeader = JSON.parse(original.subarray(16, 16 + original.readUInt32LE(12)).toString());
    function verifyOriginal(o,p,prefix=''){for(const [n,v] of Object.entries(o.files||{})){const w=p.files[n];const key=prefix+n;if(v.files)verifyOriginal(v,w,key+'/');else if(!v.unpacked){const expected=key==='lib/FileUtil.js'?bytes:original.subarray(dataStart+Number(v.offset),dataStart+Number(v.offset)+v.size);const actual=rebuilt.subarray(rebuiltStart+Number(w.offset),rebuiltStart+Number(w.offset)+w.size);if(!expected.equals(actual))throw new Error('Mismatch: '+key);checked++;}}}
    verifyOriginal(originalHeader,rebuiltHeader);
    const backup = archive + '.before-wmic-fix.bak';
    fs.copyFileSync(archive, backup, fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(archive + '.tmp', rebuilt);
    fs.renameSync(archive + '.tmp', archive);
    console.log('Archive verified:', checked, 'files. Backup:', backup);
})().catch(e=>{console.error(e);process.exitCode=1;});
