/**
 * 등·하원 경로 도우미 — Google Apps Script API
 *
 * 스프레드시트(1행 = 헤더)에서 학생 목록을 읽고, 등원·하원 승차 체크를 저장하고,
 * 주소를 좌표로 바꾸고(결과는 시트에 캐시), 도로 기준 이동시간 표를 계산합니다.
 *
 * 스크립트 속성(프로젝트 설정 > 스크립트 속성)
 *   API_TOKEN       : 웹앱 접근 토큰 (setup() 실행 시 자동 생성)
 *   KAKAO_REST_KEY  : (선택·권장) 카카오 REST API 키 — 주소 검색 정확도 + 도로 기준 시간
 *   NAVER_HUB_ID / NAVER_HUB_SECRET : (선택) 네이버 클라우드 NAVER API HUB 검색 API 키 — 네이버 지역 검색으로 장소 찾기
 *   NAVER_CLIENT_ID / NAVER_CLIENT_SECRET : (선택) 네이버 개발자센터 검색 API 키 (예전 방식, 2027-06-30까지)
 *   SPREADSHEET_ID  : (선택) 시트에 묶이지 않은 독립 스크립트로 쓸 때만
 */

const CONFIG = {
  SHEET_NAME: '',            // 지점을 지정하지 않았을 때 쓸 탭 (비우면 학생 목록이 있는 첫 번째 탭)
  COL_NAME: '학원생 이름',
  COL_DEST: ['하원지', '목적지'], // 하원 때 내려주는 곳 (집). 예전 이름 '목적지'도 그대로 사용
  COL_UP_DEST: '등원지',       // (선택) 등원 때 태우는 곳. 열이 없거나 비어 있으면 하원지를 씀
  COL_BOARD: ['하원승차', '승차여부'],   // 하원 체크 (예전 이름 '승차여부'도 그대로 사용)
  COL_UP_BOARD: ['등원승차', '등원여부'], // 등원 체크 (없으면 '등원승차'로 자동 생성)
  COL_LAT: '위도',
  COL_LNG: '경도',
  // 예전 버전이 만들던 '좌표주소'·'등원좌표주소' 열은 더 이상 쓰지 않음 (cleanupColumns()로 삭제).
  // 대신 시트에서 하원지·등원지를 직접 고치면 onEdit()이 그 줄의 좌표를 지워 다시 계산하게 함
  COL_GEO_ADDR: '좌표주소',
  COL_UP_LAT: '등원위도',
  COL_UP_LNG: '등원경도',
  COL_UP_GEO: '등원좌표주소',
  BOARD_YES: 'O',
  BOARD_NO: 'X',
  LOG_SHEET: '운행기록',
  TZ: 'Asia/Seoul',            // '오늘' 기준 시간대
  ARCHIVE_SHEET: '삭제된 학생',  // 웹앱에서 지운 학생을 보관 (실수로 지웠을 때 복구용)
  MAX_GEOCODE_PER_REQUEST: 60,
};

const MODE_LABEL = { up: '등원', down: '하원' };
const modeOf_ = function (m) { return m === 'up' ? 'up' : 'down'; };

const WARNINGS_ = [];
function warn_(msg) { if (WARNINGS_.indexOf(msg) < 0) WARNINGS_.push(msg); }

/* ───────────────────────── 진입점 ───────────────────────── */

function doGet() {
  return json_({ ok: true, message: '등·하원 경로 API가 동작 중입니다.' });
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
    setNear_(body.near);                  // 주소 검색 때 이 근처를 먼저 찾음
    let result;
    switch (body.action) {
      case 'list':    result = body.sheet === ALL_SHEETS ? listAll_() : listStudents_(body.sheet); break;
      case 'save':    result = saveBoarding_(body.checked, body.sheet, body.mode); break;
      case 'updateDest': result = updateDest_(body); break;
      case 'addStudent': result = addStudent_(body); break;
      case 'deleteStudent': result = deleteStudent_(body); break;
      case 'renameStudent': result = renameStudent_(body); break;
      case 'geocode': result = { point: geocode_(String(body.q || '')) }; break;
      case 'search':  result = searchAction_(body.q); break;
      case 'matrix':  result = roadMatrix_(body.points); break;
      default: throw new Error('알 수 없는 요청입니다: ' + body.action);
    }
    return json_(Object.assign({ ok: true, warnings: WARNINGS_, apiVersion: 4 }, result));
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
  branchSheets_(getSpreadsheet_()).forEach(function (sh) { ensureCols_(sh); });
  UrlFetchApp.fetch('https://www.google.com', { muteHttpExceptions: true }); // 외부 요청 권한 승인용
  Logger.log('API_TOKEN: ' + token);
  Logger.log('KAKAO_REST_KEY 설정됨: ' + (props.getProperty('KAKAO_REST_KEY') ? '예' : '아니오 (구글 지오코더 + 직선거리로 동작)'));
}

/**
 * 시트에서 하원지·등원지 칸을 직접 고치면 그 줄의 좌표를 비움 → 다음 목록 불러오기 때 새 주소로 다시 계산
 * (시트에 묶인 스크립트에서 자동으로 실행되는 단순 트리거. 웹앱이 쓰는 값에는 실행되지 않음)
 */
function onEdit(e) {
  if (!e || !e.range) return;
  const sh = e.range.getSheet();
  if (sh.getName() === CONFIG.LOG_SHEET || sh.getName() === CONFIG.ARCHIVE_SHEET) return;
  const r0 = e.range.getRow(), c0 = e.range.getColumn();
  const nr = e.range.getNumRows(), nc = e.range.getNumColumns();
  if (r0 + nr - 1 < 2) return;                          // 헤더만 고침
  const lc = sh.getLastColumn();
  if (lc < 1) return;
  const header = sh.getRange(1, 1, 1, lc).getValues()[0].map(function (v) { return String(v).trim(); });
  const find = function (names) {
    names = [].concat(names);
    for (let k = 0; k < names.length; k++) { const i = header.indexOf(names[k]); if (i >= 0) return i + 1; }
    return 0;
  };
  const pairs = [
    [find(CONFIG.COL_DEST), find(CONFIG.COL_LAT), find(CONFIG.COL_LNG)],
    [find(CONFIG.COL_UP_DEST), find(CONFIG.COL_UP_LAT), find(CONFIG.COL_UP_LNG)],
  ];
  const top = Math.max(r0, 2), rows = r0 + nr - top;
  pairs.forEach(function (p) {
    if (!p[0] || p[0] < c0 || p[0] > c0 + nc - 1) return;        // 고친 범위에 주소 칸이 없음
    [p[1], p[2]].forEach(function (c) {
      if (c && (c < c0 || c > c0 + nc - 1)) sh.getRange(top, c, rows, 1).clearContent();   // 좌표를 같이 붙여넣은 경우는 그대로 둠
    });
  });
}

/**
 * 한 번만 편집기에서 실행: 모든 지점 탭의 열 이름·구성을 새 방식으로 정리
 * - '목적지' → '하원지', '승차여부' → '하원승차'
 * - '좌표주소'·'등원좌표주소' 열 삭제 (주소가 바뀌었는데 좌표가 예전 것인 줄은 좌표를 비워서 다시 계산)
 * 보호자 전화번호 등 직접 만든 열은 건드리지 않습니다.
 */
function cleanupColumns() {
  const ss = getSpreadsheet_();
  branchSheets_(ss).forEach(function (sh) {
    const lc = sh.getLastColumn();
    const header = sh.getRange(1, 1, 1, lc).getValues()[0].map(function (v) { return String(v).trim(); });
    const col = function (name) { return header.indexOf(name) + 1; };
    const rename = function (from, to) {
      if (col(from) && !col(to)) sh.getRange(1, col(from)).setValue(to);
    };
    rename('목적지', '하원지');
    rename('승차여부', '하원승차');

    const last = sh.getLastRow();
    const drop = [];
    [[['하원지', '목적지'], CONFIG.COL_LAT, CONFIG.COL_LNG, CONFIG.COL_GEO_ADDR],
     [[CONFIG.COL_UP_DEST], CONFIG.COL_UP_LAT, CONFIG.COL_UP_LNG, CONFIG.COL_UP_GEO]].forEach(function (p) {
      const g = col(p[3]);
      if (!g) return;
      const a = p[0].map(col).filter(Boolean)[0], la = col(p[1]), ln = col(p[2]);
      if (a && la && ln && last >= 2) {
        const v = sh.getRange(2, 1, last - 1, lc).getValues();
        v.forEach(function (r, i) {
          const addr = String(r[a - 1]).trim(), geo = String(r[g - 1]).trim();
          if (addr && geo && geo !== addr) {             // 시트에서 주소만 고친 줄 → 좌표 다시 계산
            sh.getRange(i + 2, la).clearContent();
            sh.getRange(i + 2, ln).clearContent();
          }
        });
      }
      drop.push(g);
    });
    drop.sort(function (x, y) { return y - x; }).forEach(function (c) { sh.deleteColumn(c); });
    Logger.log(sh.getName() + ': 정리 완료' + (drop.length ? ' (좌표주소 열 ' + drop.length + '개 삭제)' : ''));
  });
}

/** 편집기에서 주소 검색이 되는지 시험할 때 사용 */
function testGeocode() {
  Logger.log('검색 엔진: ' + engineName_() + (naverMapsKeys_() ? ' · 네이버 주소 검색(Maps) 켜짐' : ' · 네이버 주소 검색(Maps) 키 없음'));
  if (naverMapsKeys_()) Logger.log('네이버 주소 검색: ' + JSON.stringify(naverGeocode_('서울특별시 중구 세종대로 110', naverMapsKeys_())));
  Logger.log(JSON.stringify(geocode_('서울특별시 중구 세종대로 110')));
  Logger.log(JSON.stringify(searchPlaces_('호반베르디움6차', false)));
  Logger.log(JSON.stringify(WARNINGS_));
}

/* ───────────────────────── 시트 ───────────────────────── */

function getSpreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  const ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('스프레드시트를 찾지 못했습니다. 시트에서 [확장 프로그램 > Apps Script]로 만들거나 SPREADSHEET_ID를 설정하세요.');
  return ss;
}

/** 1행에 "학원생 이름"과 "하원지"(또는 예전 이름 "목적지")가 있는 탭 = 지점 탭 (운행기록·삭제된 학생 탭 제외) */
function branchSheets_(ss) {
  return ss.getSheets().filter(function (sh) {
    if (sh.getName() === CONFIG.LOG_SHEET || sh.getName() === CONFIG.ARCHIVE_SHEET) return false;
    const lc = sh.getLastColumn();
    if (lc < 1) return false;
    const h = sh.getRange(1, 1, 1, lc).getValues()[0].map(function (v) { return String(v).trim(); });
    return h.indexOf(CONFIG.COL_NAME) >= 0 && [].concat(CONFIG.COL_DEST).some(function (d) { return h.indexOf(d) >= 0; });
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

/**
 * 헤더 위치를 찾고, 없는 보조 열은 맨 오른쪽에 만듭니다.
 * - 항상: 하원 체크(승차여부/하원승차), 등원승차, 위도, 경도
 * - '등원지' 열이 있을 때만(또는 createUp): 등원위도, 등원경도
 * - 예전 '좌표주소'·'등원좌표주소' 열은 있으면 계속 맞춰 쓰고, 새로 만들지는 않음
 */
function ensureCols_(sh, opts) {
  opts = opts || {};
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const header = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) { return String(v).trim(); });
  const find = function (names) {
    names = [].concat(names);
    for (let k = 0; k < names.length; k++) { const i = header.indexOf(names[k]); if (i >= 0) return i + 1; }
    return 0;
  };
  const cols = { name: find(CONFIG.COL_NAME), dest: find(CONFIG.COL_DEST) };
  if (!cols.name || !cols.dest) {
    throw new Error('1행에 "' + CONFIG.COL_NAME + '"과 "' + [].concat(CONFIG.COL_DEST)[0] + '" 열이 있어야 합니다.');
  }
  let next = header.length + 1;
  // names 중 하나라도 있으면 그 열을 쓰고, 없으면 createAs(기본: 첫 번째 이름)로 새로 만듦
  const need = function (key, names, createAs) {
    let c = find(names);
    if (!c) { c = next++; sh.getRange(1, c).setValue(createAs || [].concat(names)[0]); }
    cols[key] = c;
  };
  need('board', CONFIG.COL_BOARD);
  need('upBoard', CONFIG.COL_UP_BOARD);
  need('lat', CONFIG.COL_LAT);
  need('lng', CONFIG.COL_LNG);
  cols.geo = find(CONFIG.COL_GEO_ADDR);           // 예전 열 (없으면 0)
  cols.upDest = find(CONFIG.COL_UP_DEST);
  if (!cols.upDest && opts.createUp) need('upDest', CONFIG.COL_UP_DEST);
  if (cols.upDest) {
    need('upLat', CONFIG.COL_UP_LAT);
    need('upLng', CONFIG.COL_UP_LNG);
    cols.upGeo = find(CONFIG.COL_UP_GEO);
  }
  cols.width = Math.max(next - 1, header.length);
  return cols;
}

function readRows_(sh, cols) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  const width = Math.max(sh.getLastColumn(), cols.width);
  return sh.getRange(2, 1, last - 1, width).getValues();
}

function isBoarded_(v) {
  if (v === true) return true;
  const s = String(v).trim().toUpperCase();
  return ['O', 'Y', 'YES', 'TRUE', '1', '○', 'V', '승차'].indexOf(s) >= 0;
}

/** 시트 한 줄 → 웹앱에 보낼 학생 정보 */
function studentOf_(r, row, cols) {
  const cell = function (c) { return c ? r[c - 1] : ''; };
  const upDest = cols.upDest ? String(cell(cols.upDest)).trim() : '';
  return {
    row: row,
    name: String(cell(cols.name)).trim(),
    dest: String(cell(cols.dest)).trim(),
    lat: toNum_(cell(cols.lat)),
    lng: toNum_(cell(cols.lng)),
    upDest: upDest,
    upLat: upDest ? toNum_(cell(cols.upLat)) : null,
    upLng: upDest ? toNum_(cell(cols.upLng)) : null,
    boarded: isBoarded_(cell(cols.board)),      // 하원 체크 (예전 웹앱 호환용 이름)
    boardedUp: isBoarded_(cell(cols.upBoard)),  // 등원 체크
  };
}

/**
 * 주소 → 좌표 캐시 갱신 (한 줄의 한 쌍)
 * 좌표가 있으면 그대로 사용 (예전 '좌표주소' 열이 남아 있으면 주소가 바뀌었는지도 확인)
 * 좌표가 비어 있으면 주소로 찾아서 채움. 시트에서 주소를 고치면 onEdit()이 좌표를 비워 둠
 */
function refreshCoords_(r, addrCol, latCol, lngCol, geoCol, budget) {
  const addr = String(r[addrCol - 1]).trim();
  const la = toNum_(r[latCol - 1]), ln = toNum_(r[lngCol - 1]);
  const g = geoCol ? String(r[geoCol - 1]).trim() : '';
  if (!addr) return false;
  if (la != null && ln != null && (g === '' || g === addr)) return false;
  if (budget.left <= 0) { budget.over = true; return false; }
  budget.left--;
  const p = geocode_(addr);
  r[latCol - 1] = p ? p.lat : '';
  r[lngCol - 1] = p ? p.lng : '';
  if (geoCol) r[geoCol - 1] = p ? addr : '';
  return true;
}

function listStudents_(sheetName) {
  const sh = getSheet_(sheetName);
  const cols = ensureCols_(sh);
  const rows = readRows_(sh, cols);
  const budget = { left: CONFIG.MAX_GEOCODE_PER_REQUEST, over: false };
  let changed = false, upChanged = false;
  const students = [];

  rows.forEach(function (r, i) {
    if (!String(r[cols.name - 1]).trim()) return;
    if (refreshCoords_(r, cols.dest, cols.lat, cols.lng, cols.geo, budget)) changed = true;
    if (cols.upDest && refreshCoords_(r, cols.upDest, cols.upLat, cols.upLng, cols.upGeo, budget)) upChanged = true;
    students.push(studentOf_(r, i + 2, cols));
  });

  const writeCol = function (c) { sh.getRange(2, c, rows.length, 1).setValues(rows.map(function (r) { return [r[c - 1]]; })); };
  if (changed) [cols.lat, cols.lng, cols.geo].filter(Boolean).forEach(writeCol);
  if (upChanged) [cols.upLat, cols.upLng, cols.upGeo].filter(Boolean).forEach(writeCol);
  if (budget.over) warn_('주소 변환이 많아 일부만 처리했습니다. 새로고침하면 이어서 처리합니다.');

  return {
    sheet: sh.getName(),
    sheets: branchSheets_(sh.getParent()).map(function (x) { return x.getName(); }),
    hasUpDest: !!cols.upDest,
    students: students,
    today: todaySaves_(sh),      // 오늘 이 지점에서 등원/하원 체크를 저장했는지 (웹앱의 기본 체크에 씀)
    date: today_(),
    updatedAt: new Date().toISOString(),
  };
}

/** 웹앱의 '전체 학생' 보기: 모든 지점(반) 탭의 학생을 한 목록으로. 학생마다 sheet(탭 이름)가 붙음 */
const ALL_SHEETS = '__all__';
function listAll_() {
  const ss = getSpreadsheet_();
  const tabs = branchSheets_(ss).map(function (x) { return x.getName(); });
  const students = [], todayBy = {};
  let hasUpDest = false;
  tabs.forEach(function (name) {
    const r = listStudents_(name);
    r.students.forEach(function (s) { s.sheet = r.sheet; students.push(s); });
    todayBy[r.sheet] = r.today;
    if (r.hasUpDest) hasUpDest = true;
  });
  return { sheet: ALL_SHEETS, sheets: tabs, hasUpDest: hasUpDest, students: students, todayBy: todayBy, date: today_(), updatedAt: new Date().toISOString() };
}

function today_() {
  return Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyy-MM-dd');
}

/** 운행기록에서 오늘 이 지점의 저장 여부와 마지막 저장 시각(ms) → { up, down, upAt, downAt } */
function todaySaves_(sh) {
  const out = { up: false, down: false, upAt: 0, downAt: 0 };
  const log = sh.getParent().getSheetByName(CONFIG.LOG_SHEET);
  if (!log || log.getLastRow() < 2) return out;
  const head = log.getRange(1, 1, 1, 3).getValues()[0].map(function (v) { return String(v).trim(); });
  if (head[1] !== '지점' || head[2] !== '구분') return out;
  const last = log.getLastRow();
  const from = Math.max(2, last - 499);                 // 최근 500줄만
  const day = today_();
  const rows = log.getRange(from, 1, last - from + 1, 3).getValues();
  for (let i = rows.length - 1; i >= 0; i--) {
    const d = rows[i][0];
    if (!(d instanceof Date) || Utilities.formatDate(d, CONFIG.TZ, 'yyyy-MM-dd') !== day) continue;
    if (String(rows[i][1]).trim() !== sh.getName()) continue;
    const kind = String(rows[i][2]).trim();
    const at = d.getTime();
    if (kind === MODE_LABEL.up) { out.up = true; out.upAt = Math.max(out.upAt, at); }
    if (kind === MODE_LABEL.down) { out.down = true; out.downAt = Math.max(out.downAt, at); }
  }
  return out;
}

/**
 * checked: [{row, name}] — 체크된 학생만 보내면 나머지는 자동으로 X
 * mode: 'up'(등원) | 'down'(하원, 기본값)
 */
function saveBoarding_(checked, sheetName, mode) {
  if (!Array.isArray(checked)) throw new Error('저장할 목록이 없습니다.');
  mode = modeOf_(mode);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getSheet_(sheetName);
    const cols = ensureCols_(sh);
    const rows = readRows_(sh, cols);
    const col = mode === 'up' ? cols.upBoard : cols.board;

    // 목록을 불러온 뒤 시트의 행이 바뀌었는지 확인 (다른 학생에게 잘못 저장되는 것 방지)
    const on = {};
    checked.forEach(function (c) {
      const r = rows[Number(c.row) - 2];
      if (!r || String(r[cols.name - 1]).trim() !== String(c.name).trim()) {
        throw new Error('시트 내용이 바뀌었습니다. 새로고침한 뒤 다시 저장하세요. (' + c.name + ')');
      }
      on[c.row] = true;
    });

    const useBool = rows.some(function (r) { return typeof r[col - 1] === 'boolean'; });
    const out = rows.map(function (r, i) {
      if (!String(r[cols.name - 1]).trim()) return [r[col - 1]];
      const yes = !!on[i + 2];
      return [useBool ? yes : (yes ? CONFIG.BOARD_YES : CONFIG.BOARD_NO)];
    });
    if (rows.length) sh.getRange(2, col, rows.length, 1).setValues(out);

    writeLog_(sh, mode, checked);
    SpreadsheetApp.flush();                            // 응답 전에 시트에 바로 반영
    return { saved: checked.length, sheet: sh.getName(), mode: mode, column: String(sh.getRange(1, col).getValue()).trim() };
  } finally {
    lock.releaseLock();
  }
}

/** 운행기록: 저장 일시 | 지점 | 구분(등원/하원) | 승차 학생 | 인원 — 예전 형식이면 빠진 열을 끼워 넣음 */
function writeLog_(sh, mode, checked) {
  const ss = sh.getParent();
  let log = ss.getSheetByName(CONFIG.LOG_SHEET);
  if (!log) {
    log = ss.insertSheet(CONFIG.LOG_SHEET);
    log.appendRow(['저장 일시', '지점', '구분', '승차 학생', '인원']);
  } else {
    if (String(log.getRange(1, 2).getValue()).trim() !== '지점') {
      log.insertColumnAfter(1);
      log.getRange(1, 2).setValue('지점');
    }
    if (String(log.getRange(1, 3).getValue()).trim() !== '구분') {
      log.insertColumnAfter(2);
      log.getRange(1, 3).setValue('구분');
    }
  }
  log.appendRow([new Date(), sh.getName(), MODE_LABEL[mode], checked.map(function (c) { return c.name; }).join(', '), checked.length]);
}

/** 학생 줄 확인 (목록을 불러온 뒤 시트가 바뀌었으면 멈춤) */
function rowOf_(sh, cols, p) {
  const row = Number(p.row);
  if (!(row >= 2) || row > sh.getLastRow()) throw new Error('학생 행을 찾지 못했습니다. 새로고침 후 다시 시도하세요.');
  const r = sh.getRange(row, 1, 1, Math.max(sh.getLastColumn(), cols.width)).getValues()[0];
  const name = String(r[cols.name - 1]).trim();
  if (!name || name !== String(p.name || '').trim()) {
    throw new Error('시트 내용이 바뀌었습니다. 새로고침한 뒤 다시 시도하세요. (' + p.name + ')');
  }
  return { row: row, r: r };
}

/** 한국 범위의 좌표면 그대로, 아니면 주소로 다시 찾음 */
function coordsFor_(addr, lat, lng) {
  lat = Number(lat); lng = Number(lng);
  if (lat > 33 && lat < 39.5 && lng > 124 && lng < 132) return { lat: lat, lng: lng };
  const pt = geocode_(addr);
  if (!pt) throw new Error('주소를 찾지 못했습니다: ' + addr);
  return pt;
}

/**
 * 웹앱에서 직접 입력한 주소로 한 학생의 주소를 바꿈
 * p: { sheet, row, name, dest, lat?, lng?, mode } — mode 'up'이면 '등원지'(없으면 열을 만듦), 아니면 '하원지'
 */
function updateDest_(p) {
  const dest = String(p.dest || '').trim();
  const mode = modeOf_(p.mode);
  if (p.clear && mode === 'up') return clearUpDest_(p);   // 등원지 지우기 → 등원 때도 하원지(집)에서 태움
  if (!dest) throw new Error('주소가 비어 있습니다.');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getSheet_(p.sheet);
    const cols = ensureCols_(sh, { createUp: mode === 'up' });
    const at = rowOf_(sh, cols, p);
    const pt = coordsFor_(dest, p.lat, p.lng);
    const set = mode === 'up'
      ? [[cols.upDest, dest], [cols.upLat, pt.lat], [cols.upLng, pt.lng], [cols.upGeo, dest]]
      : [[cols.dest, dest], [cols.lat, pt.lat], [cols.lng, pt.lng], [cols.geo, dest]];
    set.forEach(function (x) { if (!x[0]) return; sh.getRange(at.row, x[0]).setValue(x[1]); at.r[x[0] - 1] = x[1]; });
    return { student: studentOf_(at.r, at.row, cols) };
  } finally {
    lock.releaseLock();
  }
}

/** 등원지를 비워서 등원 때도 하원지(집)를 쓰게 함 */
function clearUpDest_(p) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getSheet_(p.sheet);
    const cols = ensureCols_(sh);
    const at = rowOf_(sh, cols, p);
    if (cols.upDest) {
      [cols.upDest, cols.upLat, cols.upLng, cols.upGeo].filter(Boolean).forEach(function (c) {
        sh.getRange(at.row, c).setValue('');
        at.r[c - 1] = '';
      });
    }
    return { student: studentOf_(at.r, at.row, cols) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 웹앱에서 새 학생 추가 → 지점 탭의 마지막 학생 다음 줄에 기록
 * p: { sheet, name, dest, lat?, lng?, upDest?, upLat?, upLng?, mode, boarded?, allowDuplicate? }
 */
function addStudent_(p) {
  const name = String(p.name || '').trim();
  const dest = String(p.dest || '').trim();
  const upDest = String(p.upDest || '').trim();
  if (!name) throw new Error('학생 이름을 입력하세요.');
  if (!dest) throw new Error('하원지 주소를 입력하세요.');
  const mode = modeOf_(p.mode);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getSheet_(p.sheet);
    const cols = ensureCols_(sh, { createUp: !!upDest });
    const rows = readRows_(sh, cols);

    if (!p.allowDuplicate) {
      const same = rows.filter(function (r) { return String(r[cols.name - 1]).trim() === name; });
      if (same.length) {
        return { duplicate: true, existing: same.map(function (r) { return String(r[cols.dest - 1]).trim(); }) };
      }
    }

    const pt = coordsFor_(dest, p.lat, p.lng);
    const upPt = upDest ? coordsFor_(upDest, p.upLat, p.upLng) : null;
    const col = mode === 'up' ? cols.upBoard : cols.board;
    const useBool = rows.some(function (r) { return typeof r[col - 1] === 'boolean'; });
    const yes = !!p.boarded;

    const line = [];
    for (let i = 0; i < Math.max(sh.getLastColumn(), cols.width); i++) line.push('');
    line[cols.name - 1] = name;
    line[cols.dest - 1] = dest;
    line[cols.lat - 1] = pt.lat;
    line[cols.lng - 1] = pt.lng;
    if (cols.geo) line[cols.geo - 1] = dest;
    line[col - 1] = useBool ? yes : (yes ? CONFIG.BOARD_YES : CONFIG.BOARD_NO);
    if (upPt) {
      line[cols.upDest - 1] = upDest;
      line[cols.upLat - 1] = upPt.lat;
      line[cols.upLng - 1] = upPt.lng;
      if (cols.upGeo) line[cols.upGeo - 1] = upDest;
    }

    // 이름 열 기준으로 마지막 학생 다음 줄에 기록 (중간 빈 줄·서식만 있는 줄은 건너뜀)
    let last = rows.length;
    while (last > 0 && !String(rows[last - 1][cols.name - 1]).trim()) last--;
    const row = last + 2;
    sh.getRange(row, 1, 1, line.length).setValues([line]);

    return { student: studentOf_(line, row, cols) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 웹앱에서 학생 이름 바꾸기
 * p: { sheet, row, name(지금 이름), newName, allowDuplicate? }
 */
function renameStudent_(p) {
  const newName = String(p.newName || '').trim();
  if (!newName) throw new Error('새 이름을 입력하세요.');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = getSheet_(p.sheet);
    const cols = ensureCols_(sh);
    const at = rowOf_(sh, cols, p);
    if (!p.allowDuplicate) {
      const rows = readRows_(sh, cols);
      const same = rows.filter(function (r, i) { return i + 2 !== at.row && String(r[cols.name - 1]).trim() === newName; });
      if (same.length) {
        return { duplicate: true, existing: same.map(function (r) { return String(r[cols.dest - 1]).trim(); }) };
      }
    }
    sh.getRange(at.row, cols.name).setValue(newName);
    at.r[cols.name - 1] = newName;
    return { student: studentOf_(at.r, at.row, cols) };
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
    const at = rowOf_(sh, cols, p);
    const width = at.r.length;
    const header = sh.getRange(1, 1, 1, width).getValues()[0];

    const ss = sh.getParent();
    let archive = ss.getSheetByName(CONFIG.ARCHIVE_SHEET);
    if (!archive) {
      archive = ss.insertSheet(CONFIG.ARCHIVE_SHEET);
      archive.appendRow(['삭제 일시', '지점'].concat(header));
    }
    archive.appendRow([new Date(), sh.getName()].concat(at.r));

    sh.deleteRow(at.row);
    return { deleted: { row: at.row, name: String(at.r[cols.name - 1]).trim() } };
  } finally {
    lock.releaseLock();
  }
}

/* ───────────────────────── 주소·장소 검색 ───────────────────────── */
/*
 * 찾는 순서 (키가 있는 것만 사용)
 *  1) 카카오 주소 검색 — 도로명/지번 주소. 뒤에 붙은 동·호수는 하나씩 떼어내며 다시 찾음
 *  ※ 네이버 검색 키가 있으면 네이버 지역 검색(네이버지도 장소)을 가장 먼저 씀
 *  2) 장소 이름 검색 — 아파트·학교·건물 이름 ("호반베르디움6차", "OO초등학교")
 *     · 네이버 지역 검색: 위치 지정이 안 돼서 "화성시 호반베르디움6차"처럼 학원이 있는 시·군·구 이름을 붙여 먼저 찾음
 *     · 카카오 장소 검색: 기준 위치(학원 또는 현재 위치) 주변 20km 안을 먼저 찾음
 *     · 띄어쓰기를 바꿔 다시 찾음: "호반베르디움6차" ↔ "호반베르디움 6차", 끝에 "아파트" 붙이기
 *     · 결과는 기준 위치에서 가까운 순으로 정렬
 *  3) 그래도 못 찾으면 구글 지오코더 (아파트·건물 이름은 잘 못 찾음)
 */

let NEAR_ = null;   // 요청마다 웹앱이 보내는 기준 위치 {lat, lng, area}
function setNear_(n) {
  NEAR_ = n && isFinite(Number(n.lat)) && isFinite(Number(n.lng)) && Number(n.lat)
    ? { lat: Number(n.lat), lng: Number(n.lng), area: String(n.area || '').trim() }
    : null;
}

/** 네이버 검색 API 키: NAVER API HUB(새 방식) → 개발자센터(예전 방식) */
function naverKeys_() {
  const hubId = prop_('NAVER_HUB_ID'), hubSecret = prop_('NAVER_HUB_SECRET');
  if (hubId && hubSecret) return { hub: true, id: hubId, secret: hubSecret };
  const id = prop_('NAVER_CLIENT_ID'), secret = prop_('NAVER_CLIENT_SECRET');
  if (id && secret) return { hub: false, id: id, secret: secret };
  return null;
}

/** 네이버 클라우드 Maps 애플리케이션 키 (Geocoding: 도로명·지번 주소 → 좌표). 지도에 쓰는 것과 같은 애플리케이션 */
function naverMapsKeys_() {
  const id = prop_('NAVER_MAPS_ID'), secret = prop_('NAVER_MAPS_SECRET');
  return id && secret ? { id: id, secret: secret } : null;
}

function engineName_() {
  const n = !!(naverKeys_() || naverMapsKeys_()), k = !!prop_('KAKAO_REST_KEY');
  return n && k ? 'naver(+kakao)' : n ? 'naver' : k ? 'kakao' : 'google';
}

/** 첫 번째(가장 그럴듯한) 결과의 좌표 */
function geocode_(q) {
  const r = searchPlaces_(q, true);
  return r.length ? { lat: r[0].lat, lng: r[0].lng } : null;
}

/** 웹앱의 [주소 확인]: 후보 여러 개를 돌려주고 사람이 고름 */
function searchAction_(q) {
  q = String(q || '').trim();
  if (!q) throw new Error('검색어를 입력하세요.');
  const results = searchPlaces_(q, false);
  return { results: results, engine: engineName_(), near: !!NEAR_ };
}

/** "OO아파트 101동 1203호"처럼 상세주소가 붙어 있으면 뒤에서부터 떼어내며 재시도 */
function addressCandidates_(q) {
  const parts = q.replace(/[(),]/g, ' ').split(/\s+/).filter(String);
  const out = [];
  for (let n = parts.length; n >= Math.max(1, parts.length - 3); n--) {
    const c = parts.slice(0, n).join(' ');
    if (out.indexOf(c) < 0) out.push(c);
  }
  return out.length ? out : [q];
}

/** 끝에 붙은 동·호·층 떼기: "호반베르디움6차 101동 1203호" → "호반베르디움6차" */
function stripUnit_(q) {
  const parts = q.replace(/[(),]/g, ' ').split(/\s+/).filter(String);
  while (parts.length > 1 && /^([A-Za-z]|\d+[A-Za-z]?|[가-힣]?\d+)(동|호|층)$|^\d+-\d+$/.test(parts[parts.length - 1])) parts.pop();
  return parts.join(' ');
}

/** 띄어쓰기 변형: "호반베르디움6차" → "호반베르디움 6차", 붙여쓰기, "… 아파트" */
function queryVariants_(q) {
  const out = [];
  const add = function (v) { v = String(v).replace(/\s+/g, ' ').trim(); if (v && out.indexOf(v) < 0) out.push(v); };
  add(q);
  add(q.replace(/([가-힣a-zA-Z])(\d)/g, '$1 $2'));
  add(q.replace(/\s+/g, ''));
  if (!/아파트|apt|APT|단지/.test(q) && /(차|단지|마을|타운|빌|힐스|파크|팰리스|캐슬|자이|푸르지오|래미안|아이파크|힐스테이트|베르디움|더샵|e편한세상|롯데캐슬)/i.test(q)) add(q + ' 아파트');
  return out;
}

function distM_(a, b) {
  const R = 6371000, t = Math.PI / 180;
  const dLat = (b.lat - a.lat) * t, dLng = (b.lng - a.lng) * t;
  const h = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(a.lat * t) * Math.cos(b.lat * t) * Math.pow(Math.sin(dLng / 2), 2);
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

/**
 * 후보 목록 [{label, address, dest, lat, lng, src, distance}]
 * firstOnly: 좌표 하나만 필요할 때(시트 주소 변환) 찾자마자 멈춤
 */
function searchPlaces_(q, firstOnly) {
  q = String(q || '').trim();
  if (!q) return [];
  const out = [];
  const seen = function (p) { return out.some(function (o) { return distM_(o, p) < 30; }); };
  const push = function (p) {
    if (!isFinite(p.lat) || !isFinite(p.lng) || seen(p)) return;
    p.dest = p.address + (p.label && p.address.indexOf(p.label) < 0 ? ' ' + p.label : '');
    if (NEAR_) p.distance = distM_(NEAR_, p);
    out.push(p);
  };
  const enough = function (n) { return firstOnly ? out.length >= 1 : out.length >= n; };
  const key = prop_('KAKAO_REST_KEY');
  const naver = naverKeys_();
  const naverMaps = naverMapsKeys_();
  // 장소 이름 검색어 후보 (동·호수 떼기 + 띄어쓰기 변형)
  const kws = [];
  const base = stripUnit_(q);
  [base].concat(addressCandidates_(base).slice(1, 3)).forEach(function (c) {
    queryVariants_(c).forEach(function (v) { if (kws.indexOf(v) < 0) kws.push(v); });
  });

  const kakaoAddress = function () {
    const cands = addressCandidates_(q).filter(function (c) { return /\d/.test(c) && /\s/.test(c); });
    for (let i = 0; i < cands.length && !enough(1); i++) {
      (kakaoGet_('address', { query: cands[i], size: 3 }, key) || []).forEach(function (d) {
        const road = d.road_address;
        push({
          label: (road && road.building_name) || '',
          address: road ? road.address_name : d.address_name,
          lat: Number(d.y), lng: Number(d.x), src: 'address',
        });
      });
    }
  };
  // 카카오 장소: 기준 위치 근처 먼저 → 전국
  const kakaoPlaces = function () {
    const maxTries = firstOnly ? 6 : 10;      // 한 범위(근처/전국)마다 시도하는 검색어 수
    const scopes = NEAR_ ? [{ x: NEAR_.lng, y: NEAR_.lat, radius: 20000 }, null] : [null];
    for (let s = 0; s < scopes.length && !enough(firstOnly ? 1 : 6); s++) {
      for (let i = 0; i < kws.length && i < maxTries && !enough(firstOnly ? 1 : 6); i++) {
        const params = { query: kws[i], size: firstOnly ? 1 : 8 };
        if (scopes[s]) Object.assign(params, scopes[s]);
        (kakaoGet_('keyword', params, key) || []).forEach(function (d) {
          push({
            label: d.place_name,
            address: d.road_address_name || d.address_name,
            lat: Number(d.y), lng: Number(d.x), src: 'place',
          });
        });
      }
    }
  };
  // 네이버 지역 검색: 위치 지정이 안 되므로 학원이 있는 시·군·구 이름을 붙여 먼저 찾음
  const naverPlaces = function () {
    const area = NEAR_ && NEAR_.area;
    // 검색어에 이미 지역(시·도, 시·군·구)이 들어 있으면 붙이지 않음
    const hasRegion = /(^|\s)[가-힣]+(시|군|구|도)(\s|$)/.test(q) ||
      /^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|충청|전북|전남|전라|경북|경남|경상|제주)/.test(q);
    const nq = [];
    kws.forEach(function (v) { if (area && !hasRegion && v.indexOf(area) < 0) nq.push(area + ' ' + v); });
    kws.forEach(function (v) { nq.push(v); });
    const tries = firstOnly ? 4 : 6;
    for (let i = 0; i < nq.length && i < tries && !enough(firstOnly ? 1 : 6); i++) {
      (naverLocal_(nq[i], naver) || []).forEach(function (it) { push(it); });
    }
  };

  // 네이버 주소 검색(Geocoding): 도로명·지번 주소 → 좌표. 학원(기준 위치)에서 가까운 순
  const naverAddress = function () {
    // 주소처럼 보이는 것만 (…로 12, …길 3-4, …동 770 처럼 끝이 번지). 아파트·건물 이름은 지역 검색으로
    const looksAddr = function (c) { return /(로|길|동|리|가)\s*\d+(-\d+)?(\s|$)|\d+(-\d+)?\s*(번지)?$/.test(c); };
    const cands = addressCandidates_(q).filter(looksAddr);
    for (let i = 0; i < cands.length && i < 3 && !enough(1); i++) {
      (naverGeocode_(cands[i], naverMaps) || []).forEach(function (it) { push(it); });
    }
  };

  if (naver || naverMaps) {
    // 네이버 기준: 주소(Geocoding) → 장소 이름(지역 검색). 네이버에서 하나도 못 찾았을 때만 카카오
    if (naverMaps) naverAddress();
    if (naver && (!enough(1) || !firstOnly)) naverPlaces();
    if (key && !out.length) kakaoAddress();
    if (key && !out.length) kakaoPlaces();
  } else if (key) {
    kakaoAddress();
    if (!enough(1) || !firstOnly) kakaoPlaces();
  }

  // 3) 구글
  if (!out.length) {
    try {
      const r = Maps.newGeocoder().setRegion('kr').setLanguage('ko').geocode(q);
      if (r.status === 'OK') {
        r.results.slice(0, firstOnly ? 1 : 5).forEach(function (g) {
          push({ label: '', address: g.formatted_address.replace(/^대한민국\s*/, ''), lat: g.geometry.location.lat, lng: g.geometry.location.lng, src: 'google' });
        });
      }
    } catch (err) {
      warn_('구글 지오코더 오류: ' + err.message);
    }
    if (!key && !naver) warn_('카카오나 네이버 검색 키가 없어 아파트·건물 이름으로는 잘 못 찾아요. 도로명주소로 입력하거나 키를 넣어 주세요.');
  }

  // 순서: 네이버 → 카카오 주소 → 카카오 장소 → 구글, 같은 출처 안에서는 기준 위치에서 가까운 순
  const rank = { naver: 0, address: 1, place: 2, google: 3 };
  out.sort(function (a, b) {
    return (rank[a.src] - rank[b.src]) || (NEAR_ ? (a.distance || 0) - (b.distance || 0) : 0);
  });
  return out.slice(0, 8);
}

/**
 * 네이버 지역 검색 (한 번에 최대 5곳). 좌표는 WGS84 경위도.
 * 예전 개발자센터 응답처럼 정수(×10^7)로 오면 나눠서 맞춤
 */
function naverLocal_(query, k) {
  const url = k.hub
    ? 'https://naverapihub.apigw.ntruss.com/search/v1/local?format=json&display=5&query=' + encodeURIComponent(query)
    : 'https://openapi.naver.com/v1/search/local.json?display=5&query=' + encodeURIComponent(query);
  const headers = k.hub
    ? { 'X-NCP-APIGW-API-KEY-ID': k.id, 'X-NCP-APIGW-API-KEY': k.secret }
    : { 'X-Naver-Client-Id': k.id, 'X-Naver-Client-Secret': k.secret };
  const res = UrlFetchApp.fetch(url, { headers: headers, muteHttpExceptions: true });
  const code = res.getResponseCode();
  if (code !== 200) {
    warn_('네이버 검색 오류(HTTP ' + code + '). ' + (k.hub ? 'NAVER API HUB에서 검색 API 사용 설정과 키' : '개발자센터 애플리케이션의 검색 API 사용 설정과 키') + '를 확인하세요.');
    return null;
  }
  const clean = function (t) { return String(t || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim(); };
  return (JSON.parse(res.getContentText()).items || []).map(function (it) {
    let lng = Number(it.mapx), lat = Number(it.mapy);
    if (Math.abs(lng) > 1000) { lng = lng / 1e7; lat = lat / 1e7; }
    return { label: clean(it.title), address: clean(it.roadAddress || it.address), lat: lat, lng: lng, src: 'naver' };
  }).filter(function (p) { return p.lat > 33 && p.lat < 39.5 && p.lng > 124 && p.lng < 132; });
}

/**
 * 네이버 클라우드 Maps Geocoding. 주소 → [{ label(건물명), address, lat, lng, src:'address' }] / 오류면 null
 * 기준 위치(NEAR_)가 있으면 가까운 순으로 받음
 */
function naverGeocode_(query, k) {
  let qs = 'query=' + encodeURIComponent(query) + '&count=5';
  if (NEAR_) qs += '&coordinate=' + NEAR_.lng + ',' + NEAR_.lat;
  const headers = { 'x-ncp-apigw-api-key-id': k.id, 'x-ncp-apigw-api-key': k.secret, Accept: 'application/json' };
  let res = null, code = 0;
  // 새 주소(maps.apigw) → 예전 주소(naveropenapi.apigw) 순서로 시도
  const hosts = ['https://maps.apigw.ntruss.com', 'https://naveropenapi.apigw.ntruss.com'];
  for (let i = 0; i < hosts.length; i++) {
    res = UrlFetchApp.fetch(hosts[i] + '/map-geocode/v2/geocode?' + qs, { headers: headers, muteHttpExceptions: true });
    code = res.getResponseCode();
    if (code === 200) break;
  }
  if (code !== 200) {
    warn_('네이버 주소 검색 오류(HTTP ' + code + '). 네이버 클라우드 Maps 애플리케이션에서 Geocoding을 켰는지, NAVER_MAPS_ID·NAVER_MAPS_SECRET이 맞는지 확인하세요.');
    return null;
  }
  const body = JSON.parse(res.getContentText());
  return (body.addresses || []).map(function (a) {
    const bld = (a.addressElements || []).filter(function (e) {
      return (e.types || []).indexOf('BUILDING_NAME') >= 0;
    }).map(function (e) { return e.longName; })[0] || '';
    return { label: bld, address: a.roadAddress || a.jibunAddress, lat: Number(a.y), lng: Number(a.x), src: 'address' };
  }).filter(function (p) { return p.address && p.lat > 33 && p.lat < 39.5 && p.lng > 124 && p.lng < 132; });
}

/** 카카오 로컬 API (type: address | keyword). 오류면 null */
function kakaoGet_(type, params, key) {
  const qs = Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
  const res = UrlFetchApp.fetch('https://dapi.kakao.com/v2/local/search/' + type + '.json?' + qs, {
    headers: { Authorization: 'KakaoAK ' + key }, muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  if (code !== 200) {
    warn_('카카오 검색 오류(HTTP ' + code + '). REST 키와 [카카오맵] 사용 설정을 확인하세요.');
    return null;
  }
  return JSON.parse(res.getContentText()).documents || [];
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
