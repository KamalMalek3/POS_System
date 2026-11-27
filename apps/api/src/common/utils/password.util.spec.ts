import { canonicalJson, sha256Hex } from './hash.util';
import { hashPassword, verifyPassword } from './password.util';

describe('Security crypto utilities', () => {
  it('hashes and verifies valid passwords and rejects invalid passwords', async () => {
    const hash1 = await hashPassword('SuperSecretPass123!');
    const hash2 = await hashPassword('SuperSecretPass123!');

    expect(hash1).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(hash1).not.toEqual(hash2);
    await expect(verifyPassword('SuperSecretPass123!', hash1)).resolves.toBe(true);
    await expect(verifyPassword('WrongPassword!', hash1)).resolves.toBe(false);
    await expect(verifyPassword('SuperSecretPass123!', 'malformed-hash')).resolves.toBe(false);
  });

  it('produces deterministic canonical JSON hashes regardless of object key order', () => {
    const payloadA = { b: 2, a: 1, nested: { z: true, a: 'hello' } };
    const payloadB = { nested: { a: 'hello', z: true }, a: 1, b: 2 };

    expect(canonicalJson(payloadA)).toEqual(canonicalJson(payloadB));
    expect(sha256Hex(canonicalJson(payloadA))).toEqual(sha256Hex(canonicalJson(payloadB)));
  });
});
