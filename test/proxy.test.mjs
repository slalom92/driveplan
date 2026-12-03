import assert from 'node:assert/strict';
import { handleSheet } from '../lib/sheet-proxy.js';

const env = { APPS_SCRIPT_URL: 'https://script.google.com/macros/s/X/exec', API_TOKEN: 'secret' };
let sent;
const okFetch = async (url, opt) => { sent = { url, ...opt, body: JSON.parse(opt.body) }; return { status: 200, text: async () => '{"ok":true,"students":[]}' }; };

let r = await handleSheet({ method: 'POST', body: { action: 'list' }, env, fetchImpl: okFetch });
assert.equal(r.status, 200); assert.equal(sent.body.token, 'secret'); assert.equal(sent.redirect, 'follow');
// 브라우저가 보낸 token은 서버 값으로 덮어씀
await handleSheet({ method: 'POST', body: { action: 'list', token: 'hack' }, env, fetchImpl: okFetch });
assert.equal(sent.body.token, 'secret');
assert.equal((await handleSheet({ method: 'GET', body: null, env, fetchImpl: okFetch })).status, 405);
assert.equal((await handleSheet({ method: 'POST', body: { action: 'drop' }, env, fetchImpl: okFetch })).status, 400);
assert.equal((await handleSheet({ method: 'POST', body: { action: 'list' }, env: {}, fetchImpl: okFetch })).status, 500);
// 비밀번호
const penv = { ...env, APP_PASSWORD: '1234' };
r = await handleSheet({ method: 'POST', body: { action: 'list' }, env: penv, fetchImpl: okFetch });
assert.equal(r.status, 401); assert.equal(r.json.needPassword, true);
assert.equal((await handleSheet({ method: 'POST', body: { action: 'list' }, password: '1234', env: penv, fetchImpl: okFetch })).status, 200);
// HTML(로그인 페이지 등) 응답
r = await handleSheet({ method: 'POST', body: { action: 'list' }, env, fetchImpl: async () => ({ status: 200, text: async () => '<html>' }) });
assert.equal(r.status, 502);
r = await handleSheet({ method: 'POST', body: { action: 'list' }, env, fetchImpl: async () => { throw new Error('down'); } });
assert.equal(r.status, 504);
console.log('프록시 테스트 통과');
