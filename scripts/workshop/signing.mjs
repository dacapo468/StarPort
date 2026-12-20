// Publisher tools only. The client only ever receives public keys and signatures.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, sha256 } from '../../src/workshop/archive.mjs';
import { signable } from '../../src/workshop/format.mjs';

export function signed(kind, value, key) {
  return { ...value, signature: sign(null, signable(kind, value), key).toString('base64') };
}
const publicText = key => key.export({ type: 'spki', format: 'pem' });
const vault = publicKey => join(process.env.LOCALAPPDATA, 'StarPort-Signing', sha256(publicKey) + '.dpapi');

function protect(bytes, operation) {
  check(process.platform === 'win32', 'Use an externally provisioned signing key on this platform.');
  const ps = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$data=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$result=[Security.Cryptography.ProtectedData]::' + operation +
      '($data,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($result))',
  ].join(';');
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
    { input: bytes.toString('base64'), windowsHide: true, encoding: 'utf8' });
  return Buffer.from(output, 'base64');
}
export function keyFor(name, publicKey) {
  const envKey = process.env['STARPORT_' + name.toUpperCase() + '_SIGNING_KEY'];
  const key = envKey ? createPrivateKey(envKey.replaceAll('\\n', '\n')) :
    createPrivateKey({ key: protect(readFileSync(vault(publicKey)), 'Unprotect'), format: 'der', type: 'pkcs8' });
  check(publicText(createPublicKey(key)) === publicKey, 'The signing key does not match the application trust root.');
  return key;
}
function newKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pem = publicText(publicKey);
  const bytes = privateKey.export({ type: 'pkcs8', format: 'der' });
  try {
    const encrypted = protect(bytes, 'Protect');
    mkdirSync(join(process.env.LOCALAPPDATA, 'StarPort-Signing'), { recursive: true, mode: 0o700 });
    writeFileSync(vault(pem), encrypted, { mode: 0o600, flag: 'wx' });
    check(protect(encrypted, 'Unprotect').equals(bytes), 'Failed to verify the local signing vault.');
  } finally { bytes.fill(0); }
  return pem;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  check(process.argv[2] === 'init' && process.argv[3], 'Usage: node scripts/workshop/signing.mjs init <new-public-keys.json>');
  const keys = { official: newKey(), catalog: newKey() };
  writeFileSync(process.argv[3], JSON.stringify(keys, null, 2) + '\n', { flag: 'wx' });
  console.log('New public keys written. The two signing keys are protected by Windows DPAPI outside the repository.');
}
