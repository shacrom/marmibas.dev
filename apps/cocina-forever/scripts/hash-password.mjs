#!/usr/bin/env node
/**
 * Prints the COCINA_PASSWORD_HASH for a password (scrypt, same format as server/auth.ts).
 *   node scripts/hash-password.mjs          asks for the password twice (not shown)
 *   echo -n 'secret' | node scripts/hash-password.mjs
 */
import { randomBytes, scryptSync } from 'node:crypto';
import { createInterface } from 'node:readline';

const N = 2 ** 15;
const r = 8;
const p = 1;

function hash(password) {
  const salt = randomBytes(16);
  const key = scryptSync(password.normalize('NFKC'), salt, 32, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 });
  return ['scrypt', N, r, p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => {
      if (s.includes(question)) process.stdout.write(question);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text.replace(/\r?\n$/, '');
}

let password;
if (process.stdin.isTTY) {
  password = await askHidden('Contraseña: ');
  const again = await askHidden('Repite la contraseña: ');
  if (password !== again) {
    console.error('No coinciden.');
    process.exit(1);
  }
} else {
  password = await readStdin();
}
if (password.length < 10) {
  console.error('Usa al menos 10 caracteres.');
  process.exit(1);
}
console.log(hash(password));
