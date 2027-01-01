// Starts Northstar, Meridian, the network app and the console in one command.
// Usage: node scripts/start-all.js   (Ctrl+C stops all four)
// Requires `pnpm install` at the repo root first.
const { spawn } = require('child_process');
const path = require('path');
const root = path.join(__dirname, '..');
const services = [
  ['northstar', 'pnpm', ['--dir', path.join(root, 'northstar'), 'dev']],
  ['meridian', 'pnpm', ['--dir', path.join(root, 'meridian'), 'dev']],
  ['network', 'pnpm', ['--dir', path.join(root, 'network'), 'dev']],
  ['console', 'node', [path.join(root, 'console', 'server.js')]],
];
const procs = services.map(([dir, cmd, args]) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = `[${dir}] `;
  const prefix = d => process.stdout.write(String(d).split('\n').map(l => l ? tag + l : l).join('\n'));
  p.stdout.on('data', prefix);
  p.stderr.on('data', d => process.stderr.write(tag + d));
  p.on('exit', code => { console.error(`${tag}exited (${code}); shutting down`); shutdown(code || 1); });
  return p;
});
function shutdown(code) {
  procs.forEach(p => { try { p.kill(); } catch {} });
  setTimeout(() => process.exit(code), 300);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
