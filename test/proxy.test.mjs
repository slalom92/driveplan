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
// APP_PASSWORD만 있으면: 앱 들어갈 때 + 학생 정보 바꿀 때(한 번 더) 둘 다 그 비밀번호
const penv = { ...env, APP_PASSWORD: '1234' };
for (const action of ['list', 'save', 'search', 'geocode', 'matrix']) {
  r = await handleSheet({ method: 'POST', body: { action }, env: penv, fetchImpl: okFetch });
  assert.equal(r.status, 401, action + '는 앱 비밀번호 필요'); assert.equal(r.json.scope, 'view');
  assert.equal((await handleSheet({ method: 'POST', body: { action }, password: '1234', env: penv, fetchImpl: okFetch })).status, 200, action);
}
for (const action of ['updateDest', 'addStudent', 'deleteStudent', 'renameStudent']) {
  sent = null;
  r = await handleSheet({ method: 'POST', body: { action }, password: '1234', env: penv, fetchImpl: okFetch });
  assert.equal(r.status, 401, action); assert.equal(r.json.scope, 'edit'); assert.equal(sent, null, 'Apps Script까지 가지 않음');
  r = await handleSheet({ method: 'POST', body: { action }, password: '1234', editPassword: '0000', env: penv, fetchImpl: okFetch });
  assert.equal(r.status, 401); assert.match(r.json.error, /틀렸/);
  assert.equal((await handleSheet({ method: 'POST', body: { action }, password: '1234', editPassword: '1234', env: penv, fetchImpl: okFetch })).status, 200);
  assert.equal((await handleSheet({ method: 'POST', body: { action }, editPassword: '1234', env: penv, fetchImpl: okFetch })).status, 401, '앱 비밀번호 없이는 안 됨');
}
// 비밀번호를 안 넣으면 모두 자유
assert.equal((await handleSheet({ method: 'POST', body: { action: 'deleteStudent' }, env, fetchImpl: okFetch })).status, 200);
// VIEW_PASSWORD를 따로 넣으면 들어갈 때는 그 비밀번호, 수정은 APP_PASSWORD
const venv = { ...penv, VIEW_PASSWORD: 'v' };
r = await handleSheet({ method: 'POST', body: { action: 'list' }, password: '1234', env: venv, fetchImpl: okFetch });
assert.equal(r.status, 401); assert.equal(r.json.scope, 'view');
assert.equal((await handleSheet({ method: 'POST', body: { action: 'list' }, password: 'v', env: venv, fetchImpl: okFetch })).status, 200);
assert.equal((await handleSheet({ method: 'POST', body: { action: 'renameStudent' }, password: 'v', env: venv, fetchImpl: okFetch })).status, 401);
assert.equal((await handleSheet({ method: 'POST', body: { action: 'renameStudent' }, password: 'v', editPassword: '1234', env: venv, fetchImpl: okFetch })).status, 200);
// HTML(로그인 페이지 등) 응답
r = await handleSheet({ method: 'POST', body: { action: 'list' }, env, fetchImpl: async () => ({ status: 200, text: async () => '<html>' }) });
assert.equal(r.status, 502);
r = await handleSheet({ method: 'POST', body: { action: 'list' }, env, fetchImpl: async () => { throw new Error('down'); } });
assert.equal(r.status, 504);
console.log('프록시 테스트 통과');
