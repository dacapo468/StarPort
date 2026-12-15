import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, lstatSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

// Only migrate genuine built-in images, scoped to their original filenames.
// Includes the adult built-ins and the first chibi release.
export const legacyAvatarHashes = {
  'chatgpt.png': [
    '6078b6824d21012b97c9a653ca2b5c686680b2b9ce1135f6103faf77f9b521cd',
    'c0f2da88d7abebab2e56f391609dd7b1d9c8c24aac5d281520e23de6bb953228',
    'a3bcc76b36dc7089823fa7e8f05e8068f60121c2200bf1813bc46db3beb57967',
  ],
  'claude.png': [
    '5433eb0419e63a2742cda23e8f8d44cd1a34c2b305b6ed5d0143684d6b128fff',
    '6947e730aae3d3af9a7301abb095309edb6bbe6d175b1b84faafce1a025ce840',
    'ec00287d2f3a0603d9bd82885dc9954bb31cce49be66c8639030ac74f8fc6688',
  ],
  'deepseek.png': [
    '3ae9ba6a97c2c976ad3bd5cb2f4f570990e1db3de43b3bc1e67cb833b7c2739a',
    '6a87755476cf3815e33d25c9013849397ea067369da19f5733219bf97bab272b',
    '4b138cf157e43d849ad78d52154576b711157de5a590f343f522c4bd2bc4a286',
  ],
  'gemini.png': [
    '6e82e321ed803a4945bcd6c50b69135c4b19e03b8303f806ffa1c549db0f20a0',
    'af6707cfe49b03c3db6251f2261de2298c2f55839aec42306bf2fdf69f353481',
    '5f2cb0e1a495f66c7556de72f66965d2c7bd54b41a29e5368d348b436cd34fa8',
  ],
  'glm.png': [
    '755a808aa3c5bce95b8fee536c6e421ab7551d0d939d8a46ff369e4d3927b16e',
    'c8355e6537ddb2c8679746e667842516d9e12848bcf1ca022bffcf40c5e7efd8',
    '9480db6e7f8a51b96da46b03c6c2ac4a12d1e980adef4fd82e0a638fafe39d8c',
  ],
  'grok.png': [
    '02c417df3f03c102329443b0eaff565ffae5bc2aff8211395c2a98534b1a945f',
    'c46d1859540675e0a5fa990d0700317d62b85434e919f4bd8f16650fc956ba7e',
    '2cc2aba58021d1d01357146eb904c0025a26e9392b56c539542914322e71adb8',
  ],
  'hunyuan.png': [
    '6ab4c2761ece49a76349a019c4d275c0adf9e2751fcf0dae4d8b69c777296b3e',
    '7e00a0eca057abe3ba3f933bca0081af48d0804ac833b4f4ab3a3608f02b4891',
    '98f119755ffe530a0eff256b8b590fa1ed253e011d140f04a234c3acc43a4308',
    '9110a0f364e5439ed29268db81079eb14fe4ceb28b4bf0aa8bd37f49076a50e5',
  ],
  'kimi.png': [
    '55527eebd4e20621eeed93372ec2bf09cb5aac891e7879b3cd776f45736afdc5',
    'd2334fb01dd14fe685bec2cd0c6966ac86c275425fd2275097c9c86eb63f51ad',
    'ac2d65dfc26aaa81fd48d7c6aa97115f275464617e07727484ec7f5b53e773c5',
  ],
  'minimax.png': [
    '421d59029db906c7e7ecd956171dac8a8d6d919797042a94c46e34e0f3e2ca59',
    '4968ada19559c503cc78d7c235f10e8bd7eb7ce6fbe54f2aff3f6a5463bdf0e5',
    '69c2fecfdc782a6888c2ac6d65d1f47dd727e7f9b098ed26d11edcd778cb48e6',
    'a81cdcc3fb764858ffe27c0f5f7731a54bc6fd0ae5e90e37b2f527d4f9f126f2',
  ],
  'qwen.png': [
    '75e816cbc390c3f125641e2c418f70e657fbd2121e10d5d3db65f3f291905c4f',
    'fcb23572f3cd898726d052ac3f189fbafbc52bb3695313621fff1321e0bbebfc',
    '0723a5ac6449754b462746afb8065f1a2f3cd9d750717654e0f0e9dc86bbbda9',
  ],
};
for (const hashes of Object.values(legacyAvatarHashes)) Object.freeze(hashes);
Object.freeze(legacyAvatarHashes);

function avatarKind(path, legacyHashes) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return 'missing';
  if (!entry.isFile() || !legacyHashes) return 'custom';
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex');
  return legacyHashes.includes(hash) ? 'legacy' : 'custom';
}

export function seedBuiltinCompanionAvatars(source, destination, knownHashes = legacyAvatarHashes) {
  let entries;
  try { entries = readdirSync(source, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(?:png|webp|jpe?g|gif)$/i.test(entry.name)) continue;

    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    const hashes = knownHashes[entry.name];
    try {
      const kind = avatarKind(to, hashes);
      if (kind === 'missing') {
        copyFileSync(from, to, constants.COPYFILE_EXCL);
      } else if (kind === 'legacy') {
        const staged = to + '.' + randomUUID() + '.tmp';
        try {
          copyFileSync(from, staged, constants.COPYFILE_EXCL);
          if (avatarKind(to, hashes) === 'legacy') renameSync(staged, to);
        } finally {
          rmSync(staged, { force: true });
        }
      }
    } catch {
      // An unavailable file must not prevent startup or seeding other avatars.
    }
  }
}
