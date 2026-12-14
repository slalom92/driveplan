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
    fetch: (url) => { fetches.push(url);
      const qs = Object.fromEntries(url.split('?')[1].split('&').map((kv) => kv.split('=').map(decodeURIComponent)));
      const q = qs.query || '';
      let docs = [];
      if (url.includes('/address.json') && q === '서울 중구 세종대로 110') docs = [{ x: '126.978', y: '37.5665', address_name: '서울 중구 태평로1가 31', road_address: { address_name: '서울 중구 세종대로 110', building_name: '서울특별시청' } }];
      // 장소 검색: 띄어 쓴 "호반베르디움 6차"만 찾히고, 같은 이름 단지가 두 곳(화성·광주)
      if (url.includes('/keyword.json') && q === '호반베르디움 6차') {
        const hwaseong = { place_name: '동탄호반베르디움6차', road_address_name: '경기 화성시 동탄대로 100', address_name: '경기 화성시 영천동 1', x: '127.10', y: '37.20' };
        const gwangju = { place_name: '광주호반베르디움6차', road_address_name: '광주 북구 첨단로 1', address_name: '광주 북구 1', x: '126.85', y: '35.21' };
        docs = qs.radius ? [hwaseong] : [gwangju, hwaseong];   // 기준 위치 근처 검색이면 화성만
      }
      // 네이버 지역 검색: 시·군·구를 붙인 검색어면 화성 단지만, 아니면 광주가 먼저
      if (url.includes('naverapihub') || url.includes('openapi.naver.com')) {
        const hw = { title: '동탄<b>호반베르디움6차</b>', roadAddress: '경기 화성시 동탄대로 100', address: '', mapx: url.includes('openapi') ? '1271000000' : '127.1', mapy: url.includes('openapi') ? '372000000' : '37.2' };
        const gj = { title: '광주<b>호반베르디움6차</b>', roadAddress: '광주 북구 첨단로 1', address: '', mapx: '126.85', mapy: '35.21' };
        const items = q === '화성시 호반베르디움6차' ? [hw] : q === '호반베르디움6차' ? [gj, hw] : [];
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ items }) };
      }
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ documents: docs }) }; },
    fetchAll: (reqs) => reqs.map((r) => { const b = JSON.parse(r.payload);
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ routes: b.destinations.map(d => ({ key: d.key, result_code: 0, summary: { duration: 100 + Number(d.key) } })) }) }; }),
  },
  Maps: { newGeocoder: () => ({ setRegion() { return this; }, setLanguage() { return this; }, geocode: () => ({ status: 'ZERO_RESULTS', results: [] }) }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  ContentService: { createTextOutput: (s) => ({ s, setMimeType() { return JSON.parse(s); } }), MimeType: { JSON: 'json' } },
  Utilities: { getUuid: () => 'u-u-i-d' }, Logger: { log: console.log }, console,
};
vm.createContext(ctx); vm.runInContext(fs.readFileSync('apps-script/Code.gs', 'utf8'), ctx);
const C = (sh, name) => sh.data[0].indexOf(name);   // 헤더 이름 → 0부터 시작하는 열 번호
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
main.data[1][C(main,'위도')] = 37.1; main.data[1][C(main,'경도')] = 127.1; main.data[1][C(main,'좌표주소')] = ''; r = post({ action: 'list', token: 'tok' }); assert.equal(r.students[0].lat, 37.1);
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
assert.equal(suwon.data[1][1], '경기 수원시 영통구 광교중앙로 140'); assert.equal(suwon.data[1][C(suwon,'위도')], 37.288);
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

// ───── 등원/하원 ─────
const yong = makeSheet([['학원생 이름', '목적지', '승차여부'], ['가나', '서울 중구 세종대로 110', 'O'], ['다라', '서울 중구 세종대로 110', '']], '용인점');
order.splice(2, 0, yong);
r = post({ action: 'list', token: 'tok', sheet: '용인점' });
assert.ok(r.ok, r.error); assert.equal(r.hasUpDest, false);
assert.equal(r.students[0].boarded, true); assert.equal(r.students[0].boardedUp, false); assert.equal(r.students[0].upDest, '');
console.log('용인점 헤더(등원지 없음):', JSON.stringify(yong.data[0]));
assert.ok(!yong.data[0].includes('등원지') && yong.data[0].includes('등원승차'));
// 등원 체크 저장 → 등원승차 열, 하원(승차여부)은 그대로
r = post({ action: 'save', token: 'tok', sheet: '용인점', mode: 'up', checked: [{ row: 3, name: '다라' }] });
assert.ok(r.ok, r.error);
assert.deepEqual(yong.data.slice(1).map((x) => [x[C(yong, '승차여부')], x[C(yong, '등원승차')]]), [['O', 'X'], ['', 'O']]);
const log = sheets['운행기록'].data; console.log('운행기록 마지막:', JSON.stringify(log[log.length - 1].slice(1)));
assert.equal(log[log.length - 1][2], '등원');
// 등원지 수정 → '등원지'와 등원 좌표 열이 생기고, 목적지는 그대로
r = post({ action: 'updateDest', token: 'tok', sheet: '용인점', mode: 'up', row: 2, name: '가나', dest: '경기 용인시 수지구 포은대로 499', lat: 37.32, lng: 127.1 });
assert.ok(r.ok, r.error); assert.equal(r.student.upDest, '경기 용인시 수지구 포은대로 499'); assert.equal(r.student.upLat, 37.32);
assert.equal(r.student.dest, '서울 중구 세종대로 110');
console.log('등원지 생긴 헤더:', JSON.stringify(yong.data[0]));
r = post({ action: 'list', token: 'tok', sheet: '용인점' });
assert.equal(r.hasUpDest, true); assert.equal(r.students[0].upLat, 37.32); assert.equal(r.students[1].upDest, '');
// 시트에서 등원지를 직접 입력하면 다음 목록에서 좌표를 찾음
yong.data[2][C(yong, '등원지')] = '서울 중구 세종대로 110';
r = post({ action: 'list', token: 'tok', sheet: '용인점' }); assert.equal(r.students[1].upLat, 37.5665);
// 새 학생 + 등원지, 등원 모드 체크
r = post({ action: 'addStudent', token: 'tok', sheet: '용인점', mode: 'up', name: '마바', dest: '서울 중구 세종대로 110', lat: 37.5665, lng: 126.978, upDest: '용인 어딘가', upLat: 37.3, upLng: 127.11, boarded: true });
assert.ok(r.ok, r.error); assert.equal(r.student.boardedUp, true); assert.equal(r.student.boarded, false); assert.equal(r.student.upLat, 37.3);
// 예전 형식 운행기록(구분 열 없음) → C열에 '구분' 추가
const oldLog = sheets['운행기록']; oldLog.data = [['저장 일시', '지점', '승차 학생', '인원'], ['d', '금곡점', '가', 1]];
post({ action: 'save', token: 'tok', sheet: '용인점', checked: [] });
console.log('예전 기록 변환:', JSON.stringify(oldLog.data.map((x) => x.slice(1))));
assert.deepEqual(oldLog.data[0].slice(0, 5), ['저장 일시', '지점', '구분', '승차 학생', '인원']);
console.log('등원/하원 테스트 통과');

// ───── 주소·장소 검색 ─────
r = post({ action: 'search', token: 'tok', q: '호반베르디움6차' });           // 기준 위치 없음 → 전국
assert.ok(r.ok, r.error); console.log('기준 위치 없이:', r.results.map((x) => x.label).join(', '));
assert.equal(r.results[0].label, '광주호반베르디움6차');
r = post({ action: 'search', token: 'tok', q: '호반베르디움6차', near: { lat: 37.2, lng: 127.07 } });   // 화성 학원 근처
console.log('학원 근처 먼저:', r.results.map((x) => `${x.label}(${x.distance}m)`).join(', '), '| 저장될 주소:', r.results[0].dest);
assert.equal(r.results[0].label, '동탄호반베르디움6차'); assert.equal(r.results[0].dest, '경기 화성시 동탄대로 100 동탄호반베르디움6차');
r = post({ action: 'search', token: 'tok', q: '호반베르디움6차 101동 1203호', near: { lat: 37.2, lng: 127.07 } });   // 동·호수 붙어도
assert.equal(r.results[0].label, '동탄호반베르디움6차');
r = post({ action: 'search', token: 'tok', q: '서울 중구 세종대로 110' });
assert.equal(r.results[0].src, 'address'); console.log('도로명주소:', r.results[0].dest);
r = post({ action: 'geocode', token: 'tok', q: '호반베르디움6차', near: { lat: 37.2, lng: 127.07 } });
assert.equal(r.point.lat, 37.2);
// 시트에 "호반베르디움6차"만 적어도 목록을 불러올 때 학원 근처 단지로 좌표를 찾음
const tab = makeSheet([['학원생 이름', '목적지'], ['홍길동', '호반베르디움6차']], '기산점'); order.splice(3, 0, tab);
r = post({ action: 'list', token: 'tok', sheet: '기산점', near: { lat: 37.2, lng: 127.07 } });
assert.equal(r.students[0].lat, 37.2); console.log('시트 이름만 적은 목적지 → 좌표:', r.students[0].lat, r.students[0].lng);
console.log('주소 검색 테스트 통과');

// ───── 네이버 지역 검색만 쓸 때 (카카오 키 없음) ─────
delete props.KAKAO_REST_KEY; props.NAVER_HUB_ID = 'id'; props.NAVER_HUB_SECRET = 'sec';
r = post({ action: 'search', token: 'tok', q: '호반베르디움6차', near: { lat: 37.2, lng: 127.07, area: '화성시' } });
assert.ok(r.ok, r.error); console.log('네이버(HUB):', r.engine, r.results.map((x) => `${x.label}(${x.distance}m)`).join(', '));
assert.equal(r.engine, 'naver'); assert.equal(r.results[0].label, '동탄호반베르디움6차'); assert.equal(r.results[0].lat, 37.2);
assert.ok(fetches.some((u) => u.includes('naverapihub') && decodeURIComponent(u).includes('화성시 호반베르디움6차')), '시·군·구를 붙여 먼저 찾아야 함');
r = post({ action: 'search', token: 'tok', q: '호반베르디움6차', near: { lat: 37.2, lng: 127.07 } });   // 지역 이름 없어도 가까운 순 정렬
assert.equal(r.results[0].label, '동탄호반베르디움6차');
delete props.NAVER_HUB_ID; delete props.NAVER_HUB_SECRET; props.NAVER_CLIENT_ID = 'cid'; props.NAVER_CLIENT_SECRET = 'cs';
r = post({ action: 'search', token: 'tok', q: '호반베르디움6차', near: { lat: 37.2, lng: 127.07, area: '화성시' } });
console.log('네이버(개발자센터, 정수 좌표):', r.results[0].label, r.results[0].lat, r.results[0].lng);
assert.equal(r.results[0].lat, 37.2); assert.equal(r.results[0].lng, 127.1);
delete props.NAVER_CLIENT_ID; delete props.NAVER_CLIENT_SECRET;
r = post({ action: 'search', token: 'tok', q: '호반베르디움6차' });
assert.equal(r.engine, 'google'); console.log('키 없음 안내:', r.warnings[0]);
props.KAKAO_REST_KEY = 'k';
console.log('네이버 검색 테스트 통과');

// ───── 카카오·네이버 키가 둘 다 있으면 네이버 먼저 ─────
props.NAVER_HUB_ID = 'id'; props.NAVER_HUB_SECRET = 'sec';
fetches.length = 0;
r = post({ action: 'search', token: 'tok', q: '호반베르디움6차', near: { lat: 37.2, lng: 127.07, area: '화성시' } });
assert.equal(r.engine, 'kakao+naver'); assert.equal(r.results[0].src, 'naver');
console.log('둘 다 있을 때:', r.results.map((x) => `${x.src}:${x.label}`).join(', '));
assert.ok(fetches[0].includes('naverapihub'), '첫 요청이 네이버여야 함');
fetches.length = 0;
r = post({ action: 'geocode', token: 'tok', q: '호반베르디움6차', near: { lat: 37.2, lng: 127.07, area: '화성시' } });
assert.equal(r.point.lat, 37.2); assert.ok(!fetches.some((u) => u.includes('dapi.kakao.com')), '네이버에서 찾았으면 카카오는 안 부름');
fetches.length = 0;
r = post({ action: 'search', token: 'tok', q: '서울 중구 세종대로 110', near: { lat: 37.2, lng: 127.07, area: '화성시' } });   // 네이버에 없으면 카카오 주소
assert.equal(r.results[0].src, 'address'); assert.ok(!fetches.some((u) => decodeURIComponent(u).includes('화성시 서울')), '지역이 들어 있는 검색어에는 시·군·구를 안 붙임');
console.log('네이버에 없는 도로명주소 → 카카오:', r.results[0].dest);
delete props.NAVER_HUB_ID; delete props.NAVER_HUB_SECRET;
console.log('네이버 우선 테스트 통과');

// ───── 이름 바꾸기 ─────
r = post({ action: 'list', token: 'tok', sheet: '용인점' });
const g = r.students[0];
r = post({ action: 'renameStudent', token: 'tok', sheet: '용인점', row: g.row, name: g.name, newName: '  가나(새이름) ' });
assert.ok(r.ok, r.error); assert.equal(r.student.name, '가나(새이름)'); assert.equal(yong.data[g.row - 1][0], '가나(새이름)');
assert.equal(r.student.dest, g.dest);
r = post({ action: 'renameStudent', token: 'tok', sheet: '용인점', row: g.row, name: '가나(새이름)', newName: '다라' });   // 같은 이름 있음
assert.equal(r.duplicate, true);
r = post({ action: 'renameStudent', token: 'tok', sheet: '용인점', row: g.row, name: '가나(새이름)', newName: '다라', allowDuplicate: true });
assert.equal(r.student.name, '다라');
r = post({ action: 'renameStudent', token: 'tok', sheet: '용인점', row: g.row, name: '엉뚱', newName: 'x' }); assert.equal(r.ok, false);
r = post({ action: 'renameStudent', token: 'tok', sheet: '용인점', row: g.row, name: '다라', newName: '  ' }); assert.equal(r.ok, false);
console.log('이름 바꾸기 테스트 통과');

// ───── 등원지 지우기 ─────
r = post({ action: 'list', token: 'tok', sheet: '용인점' });
const withUp = r.students.find((x) => x.upDest);
r = post({ action: 'updateDest', token: 'tok', sheet: '용인점', mode: 'up', clear: true, row: withUp.row, name: withUp.name });
assert.ok(r.ok, r.error); assert.equal(r.student.upDest, ''); assert.equal(r.student.upLat, null); assert.equal(r.student.dest, withUp.dest);
assert.equal(yong.data[withUp.row - 1][C(yong, '등원지')], '');
r = post({ action: 'updateDest', token: 'tok', sheet: '용인점', mode: 'down', clear: true, row: withUp.row, name: withUp.name });
assert.equal(r.ok, false);   // 하원 목적지는 지울 수 없음
console.log('등원지 지우기 테스트 통과');
