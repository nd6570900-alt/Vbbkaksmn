import { sha256, sha384, sha512 } from '@noble/hashes/sha2.js';
import { cbc } from '@noble/ciphers/aes.js';
import { getRandomBytes } from 'expo-crypto';

export const secure = {
  sha256, sha384, sha512,
  aesCbc: (key, iv, data, pad) => cbc(key, iv, { disablePadding: !pad }).encrypt(data),
  random: (length) => getRandomBytes(length),
};
