'use strict';
/** 守护进程：server.js 意外退出时自动拉起 */
const { spawn } = require('child_process');
const path = require('path');

const SERVER = path.join(__dirname, 'server.js');
let restarts = 0;

function start() {
  const child = spawn(process.execPath, [SERVER], {
    cwd: __dirname,
    stdio: 'inherit',
    env: process.env,
  });
  child.on('exit', (code, signal) => {
    restarts++;
    const delay = Math.min(5000, 1000 + restarts * 500);
    console.error(`[supervisor] server exited code=${code} signal=${signal}, restart #${restarts} in ${delay}ms`);
    setTimeout(start, delay);
  });
  child.on('error', (err) => {
    console.error('[supervisor] spawn error:', err.message);
    setTimeout(start, 3000);
  });
}

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
start();
