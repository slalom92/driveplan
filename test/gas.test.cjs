const fs = require('fs'), vm = require('vm'), assert = require('assert');
function makeSheet(data) {
  const sh = { data, name: 'S1',
    getLastRow: () => sh.data.length, getLastColumn: () => Math.max(...sh.data.map(r => r.length)),
    getRange: (r, c, nr = 1, nc = 1) => ({
      getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (sh.data[r - 1 + i] || [])[c - 1 + j] ?? '')),
      setValue: (v) => { (sh.data[r - 1] ||= [])[c - 1] = v; },
      setValues: (vs) => vs.forEach((row, i) => row.forEach((v, j) => { (sh.data[r - 1 + i] ||= [])[c - 1 + j] = v; })),
    }),
    appendRow: (row) => sh.data.push(row), getParent: () => ss };
  return sh;
}
const main = makeSheet([['학원생 이름', '목적지', '비고'], ['김민수', '서울 중구 세종대로 110 101동', ''], ['김민지', '서울 중구 세종대로 110 101동', ''], ['', '', ''], ['이지아', '없는주소', '']]);
const sheets = { S1: main };
const ss = { getSheets: () => [main], getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = makeSheet([])) };
const props = { API_TOKEN: 'tok', KAKAO_REST_KEY: 'k' };
let fetches = [];
const ctx = {
  SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => (props[k] = v) }) },
  UrlFetchApp: {
    fetch: (url) => { fetches.push(url); const q = decodeURIComponent(url.split('query=')[1] || '');
      const hit = url.includes('/address.json') && q === '서울 중구 세종대로 110';
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ documents: hit ? [{ x: '126.978', y: '37.5665' }] : [] }) }; },
    fetchAll: (reqs) => reqs.map((r) => { const b = JSON.parse(r.payload);
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ routes: b.destinations.map(d => ({ key: d.key, result_code: 0, summary: { duration: 100 + Number(d.key) } })) }) }; }),
  },
  Maps: { newGeocoder: () => ({ setRegion() { return this; }, setLanguage() { return this; }, geocode: () => ({ status: 'ZERO_RESULTS', results: [] }) }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  ContentService: { createTextOutput: (s) => ({ s, setMimeType() { return JSON.parse(s); } }), MimeType: { JSON: 'json' } },
  Utilities: { getUuid: () => 'u-u-i-d' }, Logger: { log: console.log }, console,
};
vm.createContext(ctx); vm.runInContext(fs.readFileSync('apps-script/Code.gs', 'utf8'), ctx);
const post = (b) => ctx.doPost({ postData: { contents: JSON.stringify(b) } });

assert.equal(post({ action: 'list', token: 'bad' }).ok, false);
let r = post({ action: 'list', token: 'tok' });
assert.ok(r.ok, r.error); console.log(JSON.stringify(r.students));
assert.equal(r.students.length, 3); assert.equal(r.students[0].lat, 37.5665); assert.equal(r.students[2].lat, null);
console.log('헤더', main.data[0]);
const n1 = fetches.length; r = post({ action: 'list', token: 'tok' });
console.log('두번째 호출 추가 요청 수(실패 주소만 재시도):', fetches.length - n1);
r = post({ action: 'save', token: 'tok', checked: [{ row: 2, name: '김민수' }, { row: 5, name: '이지아' }] });
assert.ok(r.ok, r.error); console.log('승차여부', main.data.map(x => x[3]), '로그', sheets['운행기록'].data);
r = post({ action: 'save', token: 'tok', checked: [{ row: 3, name: '김민수' }] }); assert.equal(r.ok, false); console.log('행 불일치:', r.error);
// 주소 변경 → 재계산
main.data[1][1] = '없는주소2'; r = post({ action: 'list', token: 'tok' }); assert.equal(r.students[0].lat, null);
// 직접 입력 좌표 유지
main.data[1][4] = 37.1; main.data[1][5] = 127.1; main.data[1][6] = ''; r = post({ action: 'list', token: 'tok' }); assert.equal(r.students[0].lat, 37.1);
r = post({ action: 'matrix', token: 'tok', points: [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, { lat: 5, lng: 6 }] });
console.log('matrix', r.mode, JSON.stringify(r.durations));
console.log('GAS 테스트 통과');
