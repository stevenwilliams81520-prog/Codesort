import assert from 'node:assert/strict';
import * as C from '../www/js/crypto.js';

const secret = C.newGroupSecret();
const blob = await C.encryptJSON(secret, { name: '12 High St', code: '1234#' });
assert.ok(!blob.includes('High') && !blob.includes('1234'));
assert.deepEqual(await C.decryptJSON(secret, blob), { name: '12 High St', code: '1234#' });
await assert.rejects(C.decryptJSON(C.newGroupSecret(), blob));
const gid = C.randomId(12);
assert.deepEqual(C.parseInvite('Join us: ' + C.makeInvite(gid, secret) + ' thanks'), { groupId: gid, secret });
assert.throws(() => C.parseInvite('nonsense'));
assert.match(await C.joinHash(secret), /^[0-9a-f]{64}$/);
console.log('crypto tests passed');
