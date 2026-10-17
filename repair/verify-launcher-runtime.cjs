const fs = require('fs');
const vm = require('vm');
const source = fs.readFileSync(require('path').resolve(__dirname, '../Seer/seerLaunch/SeerLauncher/resources/app.asar/lib/FileUtil.js'), 'utf8');
const context = { exports: {}, require: n => n === './LogUtil' ? {log(){}} : require(n), process, console, Buffer, setTimeout, clearTimeout };
vm.runInNewContext(source, context);
context.exports.getWindowsDiskSpace('D').then(result=>console.log('Launcher runtime disk query passed:', JSON.stringify(result))).catch(error=>{console.error(error);process.exitCode=1;});
