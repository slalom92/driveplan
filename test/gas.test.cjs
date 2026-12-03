const fs = require('fs'), vm = require('vm'), assert = require('assert');
function makeSheet(data, name) {
  const sh = { data, name, getName: () => sh.name,
    insertColumnAfter: (c) => sh.data.forEach((r) => r.splice(c, 0, '')),
    deleteRow: (r) => sh.data.splice(r - 1, 1),
    getLastRow: () => sh.data.length, getLastColumn: () => Math.max(...sh.data.map(r => r.length)),
    getRange: (r, c, nr = 1, nc = 1) => ({
      getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (sh.data[r - 1 + i] || [])[c - 1 + j] ?? '')),
      getValue: () => (sh.data[r - 1] || [])[c - 1] ?? '',
      setValue: (v) => { (sh.data[r - 1] ||= [])[c - 1] = v; },
      setValues: (vs) => vs.forEach((row, i) => row.forEach((v, j) => { (sh.data[r - 1 + i] ||= [])[c - 1 + j] = v; })),
    }),
    appendRow: (row) => sh.data.push(row), getParent: () => ss };
  return sh;
}
const main = makeSheet([['학원생 이름', '목적지', '비고'], ['김민수', '서울 중구 세종대로 110 101동', ''], ['김민지', '서울 중구 세종대로 110 101동', ''], ['', '', ''], ['이지아', '없는주소', '']], '금곡점');
const suwon = makeSheet([['학원생 이름', '목적지'], ['박수원', '서울 중구 세종대로 110']], '수원점');
const memo = makeSheet([['메모']], '메모');
const order = [main, suwon, memo];
const ss = { getSheets: () => order, getSheetByName: (n) => order.find((x) => x.name === n) || null,
  insertSheet: (n) => { const x = makeSheet([], n); order.push(x); return x; } };
const sheets = new Proxy({}, { get: (_, n) => ss.getSheetByName(n) });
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

// 지점 탭
r = post({ action: 'list', token: 'tok', sheet: '수원점' });
assert.ok(r.ok, r.error); assert.equal(r.sheet, '수원점'); assert.deepEqual(r.sheets, ['금곡점', '수원점']);
assert.equal(r.students[0].name, '박수원');
r = post({ action: 'list', token: 'tok' }); assert.equal(r.sheet, '금곡점');
r = post({ action: 'list', token: 'tok', sheet: '운행기록' }); assert.equal(r.ok, false);
r = post({ action: 'list', token: 'tok', sheet: '없는점' }); assert.equal(r.ok, false); console.log('없는 탭:', r.error);
r = post({ action: 'save', token: 'tok', sheet: '수원점', checked: [{ row: 2, name: '박수원' }] });
assert.ok(r.ok, r.error); assert.equal(suwon.data[1][2], 'O');
console.log('운행기록:', JSON.stringify(sheets['운행기록'].data.map((x) => x.slice(1))));
console.log('지점 테스트 통과');

// 목적지 직접 수정
r = post({ action: 'updateDest', token: 'tok', sheet: '수원점', row: 2, name: '박수원', dest: '경기 수원시 영통구 광교중앙로 140', lat: 37.288, lng: 127.051 });
assert.ok(r.ok, r.error); assert.equal(r.student.dest, '경기 수원시 영통구 광교중앙로 140');
console.log('수정된 행:', JSON.stringify(suwon.data[1]));
assert.equal(suwon.data[1][1], '경기 수원시 영통구 광교중앙로 140'); assert.equal(suwon.data[1][3], 37.288);
r = post({ action: 'list', token: 'tok', sheet: '수원점' }); assert.equal(r.students[0].lat, 37.288);   // 다시 찾지 않고 유지
r = post({ action: 'updateDest', token: 'tok', sheet: '수원점', row: 2, name: '다른이름', dest: 'x', lat: 37.2, lng: 127 }); assert.equal(r.ok, false);
r = post({ action: 'updateDest', token: 'tok', sheet: '수원점', row: 2, name: '박수원', dest: '서울 중구 세종대로 110' }); // 좌표 없음 → 서버에서 찾음
assert.ok(r.ok, r.error); assert.equal(r.student.lat, 37.5665);
r = post({ action: 'updateDest', token: 'tok', sheet: '수원점', row: 2, name: '박수원', dest: '없는주소' }); assert.equal(r.ok, false); console.log('못 찾음:', r.error);
console.log('목적지 수정 테스트 통과');

// 새 학생 추가
const before = suwon.data.length;
r = post({ action: 'addStudent', token: 'tok', sheet: '수원점', name: '최하은', dest: '경기 수원시 팔달구 효원로 1', lat: 37.26, lng: 127.03, boarded: true });
assert.ok(r.ok, r.error); assert.equal(r.student.row, before + 1); console.log('추가된 행:', JSON.stringify(suwon.data[r.student.row - 1]));
assert.equal(suwon.data[r.student.row - 1][0], '최하은'); assert.equal(suwon.data[r.student.row - 1][2], 'O');
r = post({ action: 'addStudent', token: 'tok', sheet: '수원점', name: '최하은', dest: '다른 주소', lat: 37.2, lng: 127 });
assert.ok(r.ok); assert.equal(r.duplicate, true); console.log('중복:', JSON.stringify(r.existing));
r = post({ action: 'addStudent', token: 'tok', sheet: '수원점', name: '최하은', dest: '서울 중구 세종대로 110', allowDuplicate: true });
assert.ok(r.ok, r.error); assert.equal(r.student.lat, 37.5665); assert.equal(r.student.boarded, false);
r = post({ action: 'addStudent', token: 'tok', sheet: '수원점', name: '', dest: 'x' }); assert.equal(r.ok, false);
r = post({ action: 'addStudent', token: 'tok', sheet: '수원점', name: '새학생', dest: '없는주소' }); assert.equal(r.ok, false);
r = post({ action: 'list', token: 'tok', sheet: '수원점' }); console.log('수원점 학생:', r.students.map((x) => x.name + '(' + x.row + ')').join(', '));
// 중간에 빈 줄이 있어도 마지막 학생 다음에 기록
suwon.data.push(['', '', '', '', '', '']); suwon.data.push(['', '', '', '', '', '']);
r = post({ action: 'addStudent', token: 'tok', sheet: '수원점', name: '빈줄뒤', dest: 'x', lat: 37.3, lng: 127.1 });
console.log('빈 줄 뒤 추가 행:', r.student.row, '/ 마지막 학생 행 + 1 이어야 함');
console.log('학생 추가 테스트 통과');

// 학생 삭제
r = post({ action: 'list', token: 'tok', sheet: '수원점' });
const victim = r.students[1];
const n0 = suwon.data.length;
r = post({ action: 'deleteStudent', token: 'tok', sheet: '수원점', row: victim.row, name: victim.name });
assert.ok(r.ok, r.error); assert.equal(suwon.data.length, n0 - 1);
console.log('보관 탭:', JSON.stringify(sheets['삭제된 학생'].data.map((x) => x.slice(1, 4))));
r = post({ action: 'deleteStudent', token: 'tok', sheet: '수원점', row: 2, name: '엉뚱한이름' }); assert.equal(r.ok, false);
r = post({ action: 'deleteStudent', token: 'tok', sheet: '수원점', row: 99, name: 'x' }); assert.equal(r.ok, false);
r = post({ action: 'list', token: 'tok', sheet: '수원점' });
assert.ok(!r.sheets.includes('삭제된 학생'), '보관 탭은 지점 목록에서 빠져야 함');
r = post({ action: 'list', token: 'tok', sheet: '삭제된 학생' }); assert.equal(r.ok, false);
console.log('학생 삭제 테스트 통과');
