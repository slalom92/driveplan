/**
 * 하원 경로 도우미 — Google Apps Script API
 *
 * 스프레드시트(1행 = 헤더)에서 학생 목록을 읽고, 승차여부를 저장하고,
 * 주소를 좌표로 바꾸고(결과는 시트에 캐시), 도로 기준 이동시간 표를 계산합니다.
 *
 * 스크립트 속성(프로젝트 설정 > 스크립트 속성)
 *   API_TOKEN       : 웹앱 접근 토큰 (setup() 실행 시 자동 생성)
 *   KAKAO_REST_KEY  : (선택·권장) 카카오 REST API 키 — 주소 검색 정확도 + 도로 기준 시간
 *   SPREADSHEET_ID  : (선택) 시트에 묶이지 않은 독립 스크립트로 쓸 때만
 */

const CONFIG = {
  SHEET_NAME: '',            // 지점을 지정하지 않았을 때 쓸 탭 (비우면 학생 목록이 있는 첫 번째 탭)
  COL_NAME: '학원생 이름',
  COL_DEST: '목적지',
  COL_BOARD: '승차여부',
  COL_LAT: '위도',
  COL_LNG: '경도',
  COL_GEO_ADDR: '좌표주소',   // 위도/경도를 계산할 때 쓴 주소 (목적지가 바뀌면 자동 재계산)
  BOARD_YES: 'O',
  BOARD_NO: 'X',
  LOG_SHEET: '운행기록',
  ARCHIVE_SHEET: '삭제된 학생',  // 웹앱에서 지운 학생을 보관 (실수로 지웠을 때 복구용)
  MAX_GEOCODE_PER_REQUEST: 60,
};

const WARNINGS_ = [];
function warn_(msg) { if (WARNINGS_.indexOf(msg) < 0) WARNINGS_.push(msg); }

/* ───────────────────────── 진입점 ───────────────────────── */

function doGet() {
  return json_({ ok: true, message: '하원 경로 API가 동작 중입니다.' });
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: '요청 형식이 올바르지 않습니다.' });
  }
  try {
    checkToken_(body.token);
    let result;
    switch (body.action) {
      case 'list':    result = listStudents_(body.sheet); break;
      case 'save':    result = saveBoarding_(body.checked, body.sheet); break;
      case 'updateDest': result = updateDest_(body); break;
      case 'addStudent': result = addStudent_(body); break;
      case 'deleteStudent': result = deleteStudent_(body); break;
      case 'geocode': result = { point: geocode_(String(body.q || '')) }; break;
      case 'matrix':  result = roadMatrix_(body.points); break;
      default: throw new Error('알 수 없는 요청입니다: ' + body.action);
    }
    return json_(Object.assign({ ok: true, warnings: WARNINGS_ }, result));
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

/** 최초 1회 편집기에서 실행: 권한 승인 + 토큰 생성 + 헤더 확인 */
function setup() {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('API_TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '');
    props.setProperty('API_TOKEN', token);
  }
  branchSheets_(getSpreadsheet_()).forEach(ensureCols_);
  UrlFetchApp.fetch('https://www.google.com', { muteHttpExceptions: true }); // 외부 요청 권한 승인용
  Logger.log('API_TOKEN: ' + token);
  Logger.log('KAKAO_REST_KEY 설정됨: ' + (props.getProperty('KAKAO_REST_KEY') ? '예' : '아니오 (구글 지오코더 + 직선거리로 동작)'));
}

/** 편집기에서 주소 검색이 되는지 시험할 때 사용 */
function testGeocode() {
  Logger.log(JSON.stringify(geocode_('서울특별시 중구 세종대로 110')));
  Logger.log(JSON.stringify(WARNINGS_));
}

/* ───────────────────────── 시트 ───────────────────────── */

function getSpreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  const ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('스프레드시트를 찾지 못했습니다. 시트에서 [확장 프로그램 > Apps Script]로 만들거나 SPREADSHEET_ID를 설정하세요.');
  return ss;
}

/** 1행에 "학원생 이름"과 "목적지"가 있는 탭 = 지점 탭 (운행기록 탭 제외) */
function branchSheets_(ss) {
  return ss.getSheets().filter(function (sh) {
    if (sh.getName() === CONFIG.LOG_SHEET || sh.getName() === CONFIG.ARCHIVE_SHEET) return false;
    const lc = sh.getLastColumn();
    if (lc < 1) return false;
    const h = sh.getRange(1, 1, 1, lc).getValues()[0].map(function (v) { return String(v).trim(); });
    return h.indexOf(CONFIG.COL_NAME) >= 0 && h.indexOf(CONFIG.COL_DEST) >= 0;
  });
}

/** name: 지점 탭 이름. 비우면 기본 탭 */
function getSheet_(name) {
  const ss = getSpreadsheet_();
  name = String(name || '').trim();
  if (name) {
    const sh = ss.getSheetByName(name);
    if (!sh || name === CONFIG.LOG_SHEET || name === CONFIG.ARCHIVE_SHEET) throw new Error('"' + name + '" 탭을 찾지 못했습니다. 탭 이름을 확인하세요.');
    return sh;
  }
  if (CONFIG.SHEET_NAME) {
    const sh = ss.getSheetByName(CONFIG.SHEET_NAME);
    if (sh) return sh;
  }
  const list = branchSheets_(ss);
  return list.length ? list[0] : ss.getSheets()[0];
}

/** 헤더 위치를 찾고, 없는 보조 열(승차여부/위도/경도/좌표주소)은 맨 오른쪽에 만듭니다. */
function ensureCols_(sh) {
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const header = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) { return String(v).trim(); });
  const find = function (name) { const i = header.indexOf(name); return i < 0 ? 0 : i + 1; };
  const cols = { name: find(CONFIG.COL_NAME), dest: find(CONFIG.COL_DEST) };
  if (!cols.name || !cols.dest) {
    throw new Error('1행에 "' + CONFIG.COL_NAME + '"과 "' + CONFIG.COL_DEST + '" 열이 있어야 합니다.');
  }
  let next = header.length + 1;
  [['board', CONFIG.COL_BOARD], ['lat', CONFIG.COL_LAT], ['lng', CONFIG.COL_LNG], ['geo', CONFIG.COL_GEO_ADDR]]
    .forEach(function (pair) {
      let c = find(pair[1]);
      if (!c) { c = next++; sh.getRange(1, c).setValue(pair[1]); }
      cols[pair[0]] = c;
    });
  return cols;
}

function readRows_(sh, cols) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  const width = Math.max(sh.getLastColumn(), cols.geo);
  return sh.getRange(2, 1, last - 1, width).getValues();
}

function isBoarded_(v) {
  if (v === true) return true;
  const s = String(v).trim().toUpperCase();
  return ['O', 'Y', 'YES', 'TRUE', '1', '○', 'V', '승차'].indexOf(s) >= 0;
}

function listStudents_(sheetName) {
  const sh = getSheet_(sheetName);
  const cols = ensureCols_(sh);
  const rows = readRows_(sh, cols);
  const lat = [], lng = [], geo = [];
  let changed = false, geocoded = 0;
  const students = [];

  rows.forEach(function (r, i) {
    let la = toNum_(r[cols.lat - 1]), ln = toNum_(r[cols.lng - 1]);
    let g = String(r[cols.geo - 1]).trim();
    const name = String(r[cols.name - 1]).trim();
    const dest = String(r[cols.dest - 1]).trim();

    // 좌표가 있고, 좌표주소가 비어 있거나(직접 입력) 목적지와 같으면 그대로 사용
    const cached = la != null && ln != null && (g === '' || g === dest);
    if (name && dest && !cached && geocoded < CONFIG.MAX_GEOCODE_PER_REQUEST) {
      geocoded++;
      const p = geocode_(dest);
      if (p) { la = p.lat; ln = p.lng; g = dest; }
      else { la = null; ln = null; g = ''; }
      changed = true;
    }
    lat.push([la == null ? '' : la]);
    lng.push([ln == null ? '' : ln]);
    geo.push([g]);

    if (name) {
      students.push({
        row: i + 2,
        name: name,
        dest: dest,
        boarded: isBoarded_(r[cols.board - 1]),
        lat: la, lng: ln,
      });
    }
  });

  if (changed && rows.length) {
    sh.getRange(2, cols.lat, rows.length, 1).setValues(lat);
    sh.getRange(2, cols.lng, rows.length, 1).setValues(lng);
    sh.getRange(2, cols.geo, rows.length, 1).setValues(geo);
  }
  if (geocoded >= CONFIG.MAX_GEOCODE_PER_REQUEST) {
    warn_('주소 변환이 많아 일부만 처리했습니다. 새로고침하면 이어서 처리합니다.');
  }
  return {
    sheet: sh.getName(),
    sheets: branchSheets_(sh.getParent()).map(function (x) { return x.getName(); }),
    students: students,
    updatedAt: new Date().toISOString(),
  };
}

/** checked: [{row, name}] — 체크된 학생만 보내면 나머지는 자동으로 X */
function saveBoarding_(checked, sheetName) {
  if (!Array.isArray(checked)) throw new Error('저장할 목록이 없습니다.');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getSheet_(sheetName);
    const cols = ensureCols_(sh);
    const rows = readRows_(sh, cols);

    // 목록을 불러온 뒤 시트의 행이 바뀌었는지 확인 (다른 학생에게 잘못 저장되는 것 방지)
    const on = {};
    checked.forEach(function (c) {
      const r = rows[Number(c.row) - 2];
      if (!r || String(r[cols.name - 1]).trim() !== String(c.name).trim()) {
        throw new Error('시트 내용이 바뀌었습니다. 새로고침한 뒤 다시 저장하세요. (' + c.name + ')');
      }
      on[c.row] = true;
    });

    const useBool = rows.some(function (r) { return typeof r[cols.board - 1] === 'boolean'; });
    const out = rows.map(function (r, i) {
      if (!String(r[cols.name - 1]).trim()) return [r[cols.board - 1]];
      const yes = !!on[i + 2];
      return [useBool ? yes : (yes ? CONFIG.BOARD_YES : CONFIG.BOARD_NO)];
    });
    if (rows.length) sh.getRange(2, cols.board, rows.length, 1).setValues(out);

    // 운행기록 시트에 한 줄 남기기
    const ss = sh.getParent();
    let log = ss.getSheetByName(CONFIG.LOG_SHEET);
    if (!log) {
      log = ss.insertSheet(CONFIG.LOG_SHEET);
      log.appendRow(['저장 일시', '지점', '승차 학생', '인원']);
    } else if (String(log.getRange(1, 2).getValue()).trim() !== '지점') {
      log.insertColumnAfter(1);                       // 예전 형식(지점 열 없음)이면 B열에 추가
      log.getRange(1, 2).setValue('지점');
    }
    log.appendRow([new Date(), sh.getName(), checked.map(function (c) { return c.name; }).join(', '), checked.length]);

    return { saved: checked.length, sheet: sh.getName() };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 웹앱에서 직접 입력한 주소로 한 학생의 목적지를 바꿈
 * p: { sheet, row, name, dest, lat?, lng? } — lat/lng가 없거나 이상하면 여기서 다시 찾음
 */
function updateDest_(p) {
  const dest = String(p.dest || '').trim();
  if (!dest) throw new Error('주소가 비어 있습니다.');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getSheet_(p.sheet);
    const cols = ensureCols_(sh);
    const row = Number(p.row);
    if (!(row >= 2) || row > sh.getLastRow()) throw new Error('학생 행을 찾지 못했습니다. 새로고침 후 다시 시도하세요.');
    const r = sh.getRange(row, 1, 1, Math.max(sh.getLastColumn(), cols.geo)).getValues()[0];
    const name = String(r[cols.name - 1]).trim();
    if (name !== String(p.name || '').trim()) {
      throw new Error('시트 내용이 바뀌었습니다. 새로고침한 뒤 다시 저장하세요. (' + p.name + ')');
    }
    let lat = Number(p.lat), lng = Number(p.lng);
    const inKorea = lat > 33 && lat < 39.5 && lng > 124 && lng < 132;
    if (!inKorea) {
      const pt = geocode_(dest);
      if (!pt) throw new Error('주소를 찾지 못했습니다: ' + dest);
      lat = pt.lat; lng = pt.lng;
    }
    sh.getRange(row, cols.dest).setValue(dest);
    sh.getRange(row, cols.lat).setValue(lat);
    sh.getRange(row, cols.lng).setValue(lng);
    sh.getRange(row, cols.geo).setValue(dest);
    return { student: { row: row, name: name, dest: dest, lat: lat, lng: lng, boarded: isBoarded_(r[cols.board - 1]) } };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 웹앱에서 새 학생 추가 → 지점 탭 맨 아래에 한 줄 추가
 * p: { sheet, name, dest, lat?, lng?, boarded?, allowDuplicate? }
 */
function addStudent_(p) {
  const name = String(p.name || '').trim();
  const dest = String(p.dest || '').trim();
  if (!name) throw new Error('학생 이름을 입력하세요.');
  if (!dest) throw new Error('목적지 주소를 입력하세요.');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getSheet_(p.sheet);
    const cols = ensureCols_(sh);
    const rows = readRows_(sh, cols);

    if (!p.allowDuplicate) {
      const same = rows.filter(function (r) { return String(r[cols.name - 1]).trim() === name; });
      if (same.length) {
        return { duplicate: true, existing: same.map(function (r) { return String(r[cols.dest - 1]).trim(); }) };
      }
    }

    let lat = Number(p.lat), lng = Number(p.lng);
    if (!(lat > 33 && lat < 39.5 && lng > 124 && lng < 132)) {
      const pt = geocode_(dest);
      if (!pt) throw new Error('주소를 찾지 못했습니다: ' + dest);
      lat = pt.lat; lng = pt.lng;
    }

    const useBool = rows.some(function (r) { return typeof r[cols.board - 1] === 'boolean'; });
    const yes = !!p.boarded;
    const line = [];
    for (let i = 0; i < Math.max(sh.getLastColumn(), cols.geo); i++) line.push('');
    line[cols.name - 1] = name;
    line[cols.dest - 1] = dest;
    line[cols.board - 1] = useBool ? yes : (yes ? CONFIG.BOARD_YES : CONFIG.BOARD_NO);
    line[cols.lat - 1] = lat;
    line[cols.lng - 1] = lng;
    line[cols.geo - 1] = dest;

    // 이름 열 기준으로 마지막 학생 다음 줄에 기록 (중간 빈 줄·서식만 있는 줄은 건너뜀)
    let last = rows.length;
    while (last > 0 && !String(rows[last - 1][cols.name - 1]).trim()) last--;
    const row = last + 2;
    sh.getRange(row, 1, 1, line.length).setValues([line]);

    return { student: { row: row, name: name, dest: dest, lat: lat, lng: lng, boarded: yes } };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 웹앱에서 학생 삭제 → 지점 탭에서 그 줄을 지우고, '삭제된 학생' 탭에 원래 내용을 보관
 * p: { sheet, row, name }
 */
function deleteStudent_(p) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getSheet_(p.sheet);
    const cols = ensureCols_(sh);
    const row = Number(p.row);
    if (!(row >= 2) || row > sh.getLastRow()) throw new Error('학생 행을 찾지 못했습니다. 새로고침 후 다시 시도하세요.');
    const width = Math.max(sh.getLastColumn(), cols.geo);
    const header = sh.getRange(1, 1, 1, width).getValues()[0];
    const values = sh.getRange(row, 1, 1, width).getValues()[0];
    const name = String(values[cols.name - 1]).trim();
    if (!name || name !== String(p.name || '').trim()) {
      throw new Error('시트 내용이 바뀌었습니다. 새로고침한 뒤 다시 삭제하세요. (' + p.name + ')');
    }

    const ss = sh.getParent();
    let archive = ss.getSheetByName(CONFIG.ARCHIVE_SHEET);
    if (!archive) {
      archive = ss.insertSheet(CONFIG.ARCHIVE_SHEET);
      archive.appendRow(['삭제 일시', '지점'].concat(header));
    }
    archive.appendRow([new Date(), sh.getName()].concat(values));

    sh.deleteRow(row);
    return { deleted: { row: row, name: name } };
  } finally {
    lock.releaseLock();
  }
}

/* ───────────────────────── 주소 → 좌표 ───────────────────────── */

function geocode_(q) {
  q = String(q || '').trim();
  if (!q) return null;
  const key = prop_('KAKAO_REST_KEY');
  if (key) {
    const p = kakaoGeocode_(q, key);
    if (p) return p;
  }
  return googleGeocode_(q);
}

/** "OO아파트 101동 1203호"처럼 상세주소가 붙어 있으면 뒤에서부터 떼어내며 재시도 */
function addressCandidates_(q) {
  const parts = q.replace(/[(),]/g, ' ').split(/\s+/).filter(String);
  const out = [];
  for (let n = parts.length; n >= Math.max(2, parts.length - 3); n--) {
    const c = parts.slice(0, n).join(' ');
    if (out.indexOf(c) < 0) out.push(c);
  }
  return out.length ? out : [q];
}

function kakaoGeocode_(q, key) {
  const cands = addressCandidates_(q);
  for (let i = 0; i < cands.length; i++) {
    const p = kakaoSearch_('address', cands[i], key);
    if (p) return p;
  }
  for (let i = 0; i < cands.length; i++) {
    const p = kakaoSearch_('keyword', cands[i], key);
    if (p) return p;
  }
  return null;
}

function kakaoSearch_(type, q, key) {
  const url = 'https://dapi.kakao.com/v2/local/search/' + type + '.json?size=1&query=' + encodeURIComponent(q);
  const res = UrlFetchApp.fetch(url, { headers: { Authorization: 'KakaoAK ' + key }, muteHttpExceptions: true });
  const code = res.getResponseCode();
  if (code !== 200) {
    warn_('카카오 주소 검색 오류(HTTP ' + code + '). REST 키와 [카카오맵] 사용 설정을 확인하세요. 구글 지오코더로 대신 찾습니다.');
    return null;
  }
  const doc = (JSON.parse(res.getContentText()).documents || [])[0];
  return doc ? { lat: Number(doc.y), lng: Number(doc.x) } : null;
}

function googleGeocode_(q) {
  try {
    const r = Maps.newGeocoder().setRegion('kr').setLanguage('ko').geocode(q);
    if (r.status === 'OK' && r.results.length) {
      const loc = r.results[0].geometry.location;
      return { lat: loc.lat, lng: loc.lng };
    }
  } catch (err) {
    warn_('구글 지오코더 오류: ' + err.message);
  }
  return null;
}

/* ───────────────────────── 도로 기준 이동시간 ───────────────────────── */

/**
 * points: [{lat, lng}] → durations[i][j] (초). 카카오모빌리티 '다중 목적지 길찾기' 사용.
 * 키가 없거나 실패한 칸은 null → 웹앱이 직선거리로 추정해서 채웁니다.
 */
function roadMatrix_(points) {
  const key = prop_('KAKAO_REST_KEY');
  if (!key) return { mode: 'none', reason: 'KAKAO_REST_KEY 미설정' };
  if (!Array.isArray(points) || points.length < 2 || points.length > 40) {
    throw new Error('지점 수는 2~40개여야 합니다.');
  }
  const n = points.length;
  const M = [];
  for (let i = 0; i < n; i++) { M.push([]); for (let j = 0; j < n; j++) M[i].push(i === j ? 0 : null); }

  const reqs = [], owner = [];
  for (let i = 0; i < n; i++) {
    const others = [];
    for (let j = 0; j < n; j++) if (j !== i) others.push(j);
    for (let k = 0; k < others.length; k += 30) {            // API 1회당 목적지 최대 30개
      const batch = others.slice(k, k + 30);
      reqs.push({
        url: 'https://apis-navi.kakaomobility.com/v1/destinations/directions',
        method: 'post',
        contentType: 'application/json',
        headers: { Authorization: 'KakaoAK ' + key },
        payload: JSON.stringify({
          origin: { x: String(points[i].lng), y: String(points[i].lat) },
          destinations: batch.map(function (j) {
            return { x: String(points[j].lng), y: String(points[j].lat), key: String(j) };
          }),
          radius: 10000,                                      // 출발지 반경 10km 이내만 계산됨
          priority: 'TIME',
        }),
        muteHttpExceptions: true,
      });
      owner.push(i);
    }
  }

  let ok = 0, lastCode = 0;
  UrlFetchApp.fetchAll(reqs).forEach(function (res, idx) {
    lastCode = res.getResponseCode();
    if (lastCode !== 200) return;
    const routes = JSON.parse(res.getContentText()).routes || [];
    routes.forEach(function (r) {
      if (r.result_code === 0 && r.summary) { M[owner[idx]][Number(r.key)] = r.summary.duration; ok++; }
    });
  });

  if (!ok) return { mode: 'none', reason: '도로 기준 계산 실패 (HTTP ' + lastCode + ')' };
  return { mode: 'road', durations: M };
}

/* ───────────────────────── 공통 ───────────────────────── */

function checkToken_(t) {
  const token = prop_('API_TOKEN');
  if (!token) throw new Error('API_TOKEN이 없습니다. 편집기에서 setup()을 먼저 실행하세요.');
  if (String(t || '') !== token) throw new Error('토큰이 올바르지 않습니다.');
}

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }

function toNum_(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return isFinite(n) && n !== 0 ? n : null;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
