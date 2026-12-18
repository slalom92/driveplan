import {
  buildMatrix, solveOrder, pathCost, groupStops, chunkLegs, navUrl, androidIntent, APPS,
  haversine, maxLoad,
} from './route.js';

/* 네이버 지도 Client ID (Vercel 환경변수 VITE_NAVER_MAP_KEY_ID, 빌드할 때 들어감).
   이 값은 원래 브라우저에 공개되는 키이고, 네이버 클라우드에 등록한 사이트 주소에서만 동작함 */
const NAVER_MAP_KEY = (import.meta.env && import.meta.env.VITE_NAVER_MAP_KEY_ID) || '';

/* ───────── 저장소 ───────── */
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 환경 */ } },
};

const MODES = ['up', 'down'];                 // 시트에 저장되는 체크 종류
const LABEL = { up: '등원', down: '하원', mix: '등·하원' };
const THEME = { up: '#57d68d', down: '#ffc400', mix: '#7cb8ff' };
const DEFAULTS = { app: 'naver', via: 5, academy: null, returnToAcademy: false, sheet: '', sort: 'sheet', mode: 'down', capacity: 0 };
// 예전 버전에서 기기에 저장했던 URL·토큰은 지움 (이제 서버 환경변수에서만 사용)
const { apiUrl: _u, token: _t, ...savedSettings } = store.get('hawon.settings', {});

// 예전 버전(하원만 있던 때)의 체크·경로는 '하원'으로 옮김
const legacyChecked = store.get('hawon.checked', null);
const legacyTrip = store.get('hawon.trip', null);
const savedChecks = store.get('hawon.checks', null) || { up: [], down: legacyChecked || [] };
const savedTrips = store.get('hawon.trips', null) || { up: null, down: legacyTrip };

const S = {
  settings: { ...DEFAULTS, ...savedSettings },
  students: store.get('hawon.students', []),
  checks: { up: new Set(savedChecks.up || []), down: new Set(savedChecks.down || []) },
  dirty: { up: false, down: false, ...(store.get('hawon.dirtyBy', null) || {}) },
  trips: { up: savedTrips.up || null, down: savedTrips.down || null, mix: savedTrips.mix || null },
  sheets: store.get('hawon.sheets', []),
  cache: store.get('hawon.cache', {}),          // 지점별 마지막 학생 목록 (지점 전환 시 바로 표시)
  overrides: store.get('hawon.overrides', {}),  // { 지점: { up|down: { 학생키: {dest, lat, lng, date} } } } — 오늘만 쓰는 주소
  hasUpDest: false,
  search: '',
  // 지점별 오늘 저장 여부 { 지점: { date, up, down } } — 등원은 처음엔 전체, 하원은 오늘 등원한 아이를 기본 체크
  savedToday: store.get('hawon.savedToday', {}),
  day: store.get('hawon.day', ''),
};
const saveLocal = () => {
  store.set('hawon.settings', S.settings);
  store.set('hawon.students', S.students);
  store.set('hawon.checks', { up: [...S.checks.up], down: [...S.checks.down] });
  store.set('hawon.dirtyBy', S.dirty);
  store.set('hawon.trips', S.trips);
  store.set('hawon.sheets', S.sheets);
  store.set('hawon.cache', S.cache);
  store.set('hawon.overrides', S.overrides);
  store.set('hawon.savedToday', S.savedToday);
  store.set('hawon.day', S.day);
};

/* ───────── 모드(등원 / 함께 / 하원) ───────── */
// 함께 모드는 잠시 숨김: MIX_ENABLED를 true로 바꾸고 index.html의 '함께' 버튼에서 hidden을 지우면 다시 켜짐
const MIX_ENABLED = false;
const mode = () => (['up', 'down'].concat(MIX_ENABLED ? ['mix'] : []).includes(S.settings.mode) ? S.settings.mode : 'down');
const isUp = () => mode() === 'up';
const isMix = () => mode() === 'mix';
/** 주소·'오늘만' 주소를 볼 때의 기준 (함께 모드는 집 주소 기준) */
const addrM = () => (mode() === 'up' ? 'up' : 'down');
const L = () => LABEL[mode()];
/** 등원/하원 모드의 체크 (함께 모드에서는 S.checks.up/down을 직접 씀) */
const checked = () => S.checks[addrM()];
const trip = () => S.trips[mode()];
const setTrip = (t) => { S.trips[mode()] = t; };
/** 시트의 그 모드 체크값 */
const boardedOf = (s, m = mode()) => (m === 'up' ? !!s.boardedUp : !!s.boarded);

/* ───────── 도우미 ───────── */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** 전체 학생 보기: 모든 탭의 학생을 한 목록으로 (지점 선택의 '전체 학생') */
const ALL = '__all__';
const isAll = () => S.settings.sheet === ALL;
/** 학생이 들어 있는 실제 시트 탭 (전체 보기에서는 학생마다 다름) */
const sheetOf = (s) => (s && s.sheet) || (isAll() ? '' : S.settings.sheet);
/** 학생 키: 행|이름 (전체 보기에서는 탭이 달라도 겹치지 않게 |@탭 을 붙임) */
const keyOf = (s) => (s.sheet ? `${s.row}|${s.name}|@${s.sheet}` : `${s.row}|${s.name}`);

/* ───────── 주소: 시트 주소 + 오늘만 주소 ───────── */
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 시트에 적힌 그 모드의 주소. 등원인데 등원지가 비어 있으면 하원지(집)를 씀 */
function sheetAddr(s, m = addrM()) {
  if (m === 'up' && s.upDest) return { dest: s.upDest, lat: s.upLat ?? null, lng: s.upLng ?? null, addrKind: 'upDest' };
  return { dest: s.dest, lat: s.lat ?? null, lng: s.lng ?? null, addrKind: 'dest' };
}
const overrideOf = (s, m = addrM()) => ((S.overrides[S.settings.sheet] || {})[m] || {})[keyOf(s)] || null;
/** 경로·화면에 실제로 쓸 학생 정보 (오늘만 주소가 있으면 그걸로) */
function eff(s, m = addrM()) {
  const o = overrideOf(s, m);
  const b = sheetAddr(s, m);
  return o
    ? { ...s, dest: o.dest, lat: o.lat, lng: o.lng, override: true, addrKind: b.addrKind }
    : { ...s, dest: b.dest, lat: b.lat, lng: b.lng, override: false, addrKind: b.addrKind };
}
function setOverride(s, f, m = addrM()) {
  const bySheet = (S.overrides[S.settings.sheet] ||= {});
  (bySheet[m] ||= {})[keyOf(s)] = { dest: f.dest, lat: f.lat, lng: f.lng, date: todayStr() };
}
function clearOverride(s, m = addrM()) {
  const bySheet = S.overrides[S.settings.sheet];
  if (bySheet && bySheet[m]) delete bySheet[m][keyOf(s)];
}
/** 날짜가 지난 '오늘만' 주소는 지움 (예전 형식 {지점:{학생키:…}}은 하원으로 옮김) */
function purgeOverrides() {
  const t = todayStr();
  for (const sh of Object.keys(S.overrides)) {
    const v = S.overrides[sh];
    if (v && !v.up && !v.down && Object.values(v).some((x) => x && x.dest)) S.overrides[sh] = { down: v };
    for (const m of MODES) {
      const mm = S.overrides[sh][m];
      if (!mm) continue;
      for (const k of Object.keys(mm)) if (mm[k].date !== t) delete mm[k];
      if (!Object.keys(mm).length) delete S.overrides[sh][m];
    }
    if (!Object.keys(S.overrides[sh]).length) delete S.overrides[sh];
  }
}

const selKey = () => {
  const part = (m) => {
    const ov = (S.overrides[S.settings.sheet] || {})[m] || {};
    return [...S.checks[m]].sort().map((k) => (ov[k] ? `${k}@${ov[k].lat},${ov[k].lng}` : k)).join(',');
  };
  const body = isMix() ? `down=${part('down')};up=${part('up')}` : part(mode());
  return `${mode()}:${S.settings.sheet}:${body}`;
};

let toastTimer;
function toast(msg, { html = false, ms = 3500 } = {}) {
  const t = $('#toast');
  if (html) t.innerHTML = msg; else t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
function busy(text) {
  $('#busy').hidden = !text;
  $('#busyText').textContent = text || '';
}
const oldApi = (err) => /알 수 없는 요청|잘못된 요청/.test(err.message);

/**
 * 같은 사이트의 서버 함수(/api/sheet)를 호출합니다.
 * Apps Script URL과 토큰은 서버 환경변수에만 있고 브라우저로는 내려오지 않습니다.
 */
/* 관리자 비밀번호 (학생 이름·주소 수정, 삭제, 등록할 때). 기기에 저장하지 않고 입력 후 10분만 기억 */
const EDIT_ACTIONS = new Set(['updateDest', 'addStudent', 'deleteStudent', 'renameStudent']);
const EDIT_PW_MS = 10 * 60 * 1000;
let editPw = null;            // { value, at }
const currentEditPw = () => (editPw && Date.now() - editPw.at < EDIT_PW_MS ? editPw.value : '');

async function api(action, payload = {}, retried = false) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  const isEdit = EDIT_ACTIONS.has(action);
  try {
    const headers = { 'content-type': 'application/json' };
    const pw = store.get('hawon.pw', '');       // (선택) 앱 전체 비밀번호 VIEW_PASSWORD — 기기에 기억
    if (pw) headers['x-app-password'] = pw;
    const epw = isEdit ? currentEditPw() : '';
    if (epw) headers['x-edit-password'] = epw;
    // near: 주소를 찾을 때 이 근처(학원 → 현재 위치)를 먼저 찾도록 서버에 알려줌
    const res = await fetch('/api/sheet', { method: 'POST', headers, body: JSON.stringify({ action, near: nearPoint(), ...payload }), signal: ctrl.signal });
    let data;
    try { data = await res.json(); } catch {
      throw new Error(res.status === 404
        ? '서버 함수(/api/sheet)를 찾지 못했어요. npm run dev 또는 Vercel 배포 주소로 열어 주세요.'
        : `서버 응답을 읽지 못했어요 (HTTP ${res.status}).`);
    }
    if (res.status === 401 && data.needPassword && data.scope === 'edit') {
      editPw = null;
      if (!retried) {
        const input = await askPassword(!!epw, 'edit');
        if (input) { editPw = { value: input, at: Date.now() }; return api(action, payload, true); }
        throw new Error('비밀번호를 입력하지 않아 저장하지 않았어요.');
      }
      throw new Error('비밀번호가 틀려서 저장하지 않았어요.');
    }
    if (res.status === 401 && data.needPassword) {
      if (pw) store.set('hawon.pw', '');       // 틀린 비밀번호는 지워서 다음에 다시 묻게 함
      if (!retried) {
        const input = await askPassword(!!pw);
        if (input) { store.set('hawon.pw', input); return api(action, payload, true); }
      }
      throw new Error(pw ? '비밀번호가 틀렸어요. ↻를 눌러 다시 입력하세요.' : '비밀번호가 필요해요. ↻를 눌러 입력하세요.');
    }
    if (!data.ok) {
      // 시트 열 이름을 '하원지'로 바꿨는데 Apps Script는 아직 예전 버전일 때
      if (/"목적지" 열이 있어야/.test(data.error || '')) {
        throw new Error('시트 열 이름이 바뀌었는데 Apps Script가 예전 버전이에요. Apps Script에서 배포 › 배포 관리 › ✏️ › 새 버전으로 다시 배포하세요.');
      }
      throw new Error(data.error || '알 수 없는 오류');
    }
    if (isEdit && epw) editPw = { value: epw, at: Date.now() };   // 쓸 때마다 10분 연장
    if (data.warnings && data.warnings.length) toast(data.warnings.join('\n'), { ms: 6000 });
    return data;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('응답이 너무 늦어요. 잠시 후 다시 시도하세요.');
    if (e instanceof TypeError) throw new Error('서버에 연결하지 못했어요. 인터넷 연결을 확인하세요.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 비밀번호 입력 창 (브라우저 기본 prompt 창은 카톡 등 앱 안 브라우저·홈 화면 앱에서 막히는 경우가 있어 직접 만듦)
 * 여러 요청이 동시에 비밀번호를 물어도 창은 하나만 띄움
 */
let pwAsk = null;
function askPassword(wrong, scope = 'view') {
  if (pwAsk) return pwAsk;
  const dlg = $('#dlgPw');
  const form = $('#formPw');
  $('#pwTitle').textContent = scope === 'edit' ? '관리자 비밀번호' : '비밀번호';
  $('#pwHint').textContent = wrong
    ? '비밀번호가 틀렸어요. 다시 입력하세요.'
    : scope === 'edit'
      ? '학생 이름·주소 수정, 삭제, 등록은 비밀번호가 필요해요. 입력하면 10분 동안 다시 묻지 않아요.'
      : '이 앱은 비밀번호로 잠겨 있어요. 한 번 입력하면 이 기기에 기억돼요.';
  form.pw.value = '';
  busy();
  pwAsk = new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      pwAsk = null;
      resolve(dlg.returnValue === 'ok' ? form.pw.value.trim() : null);
    }, { once: true });
  });
  dlg.returnValue = '';
  dlg.showModal();
  form.pw.focus();
  return pwAsk;
}

/** 주소 검색 기준 위치: 학원 주소 → 최근 현재 위치 */
function nearPoint() {
  const a = S.settings.academy;
  if (a && a.lat) return { lat: a.lat, lng: a.lng, area: areaOf(a.addr) };
  if (here) return { lat: here.lat, lng: here.lng };
  return null;
}
/** 주소에서 시·군·구 이름 ("경기 화성시 동탄대로…" → "화성시") — 네이버 검색에 붙여서 근처를 먼저 찾음 */
function areaOf(addr) {
  const t = String(addr || '').split(/\s+/).find((w) => /^[가-힣]+(시|군|구)$/.test(w) && !/(특별|광역|자치)/.test(w));
  return t || '';
}

/** 지도에서 위치 보기 링크: 내비 앱이 네이버지도면 네이버지도(휴대폰은 앱), 아니면 카카오맵 웹 */
function mapLink(text, name, lat, lng, addr, cls = '') {
  let href;
  let app = false;
  if (S.settings.app === 'naver') {
    const q = `lat=${lat}&lng=${lng}&name=${encodeURIComponent(name)}&appname=${encodeURIComponent(location.hostname || 'hawon-route')}`;
    if (isAndroid()) { href = androidIntent(`nmap://place?${q}`, APPS.naver.androidPackage); app = true; }
    else if (isIOS()) { href = `nmap://place?${q}`; app = true; }
    else href = `https://map.naver.com/p/search/${encodeURIComponent(addr || name)}`;
  } else {
    href = `https://map.kakao.com/link/map/${encodeURIComponent(name)},${lat},${lng}`;
  }
  return `<a${cls ? ` class="${cls}"` : ''} href="${esc(href)}"${app ? '' : ' target="_blank" rel="noopener"'}>${text}</a>`;
}

/**
 * 주소·장소 이름으로 위치 찾기. 후보가 여러 곳이면 고르는 창을 띄움
 * → { dest(시트에 저장할 주소), lat, lng } | { none: true, hint } | null(취소)
 */
async function findPlace(q) {
  let data;
  try {
    data = await api('search', { q });
  } catch (err) {
    if (!oldApi(err)) throw err;
    // 예전 Apps Script: 후보 목록 없이 좌표 하나만
    const { point } = await api('geocode', { q });
    return point ? { dest: q, lat: point.lat, lng: point.lng } : { none: true };
  }
  const list = data.results || [];
  const hint = data.engine === 'google'
    ? 'Apps Script에 카카오나 네이버 검색 키가 없어서 아파트·건물 이름으로는 잘 못 찾아요. 도로명주소로 입력해 보세요.'
    : '도로명주소(시·구·도로명·건물번호)나 정확한 단지 이름으로 입력해 보세요. 예: 동탄 호반베르디움 6차';
  if (!list.length) return { none: true, hint };
  const pick = (r) => ({ dest: r.dest, lat: r.lat, lng: r.lng });
  if (list.length === 1 || list[0].src === 'address') return pick(list[0]);
  const i = await choosePlace(q, list, data.near);
  return i == null ? null : pick(list[i]);
}

function choosePlace(q, list, near) {
  const dlg = $('#dlgPick');
  $('#pickHint').textContent = `"${q}" 검색 결과예요.${near ? ' 학원(또는 현재 위치)에서 가까운 곳이 위에 있어요.' : ''}`;
  const km = (m) => (m == null ? '' : `<span class="km">${m < 1000 ? `${m}m` : `${(m / 1000).toFixed(1)}km`}</span>`);
  $('#pickList').innerHTML = list.map((r, i) => `<li><button value="${i}">
      <b>${esc(r.label || r.address)}${km(r.distance)}</b>
      ${r.label ? `<small>${esc(r.address)}</small>` : ''}
    </button></li>`).join('');
  dlg.returnValue = '';
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const v = dlg.returnValue;
      resolve(/^\d+$/.test(v) ? Number(v) : null);
    }, { once: true });
    dlg.showModal();
  });
}

/* ───────── 지도에서 위치 고르기 (네이버 지도) ───────── */
let naverLoading = null;
function loadNaverMaps() {
  if (window.naver && window.naver.maps && window.naver.maps.Map) return Promise.resolve();
  if (!NAVER_MAP_KEY) {
    return Promise.reject(new Error('네이버 지도 키(VITE_NAVER_MAP_KEY_ID)가 설정되지 않았어요. README의 "지도에서 위치 고르기"를 참고해 Vercel 환경변수에 넣어 주세요.'));
  }
  if (naverLoading) return naverLoading;
  naverLoading = new Promise((resolve, reject) => {
    // 키나 등록된 사이트 주소가 맞지 않으면 네이버가 이 함수를 부름
    window.navermap_authFailure = () => {
      naverLoading = null;
      const msg = '네이버 지도 인증에 실패했어요. 네이버 클라우드 Maps 애플리케이션에 이 사이트 주소가 등록돼 있는지 확인하세요.';
      const el = document.getElementById('mapAddr');
      if (el && document.getElementById('dlgMap').open) el.textContent = msg;   // 지도 창이 토스트를 가림
      toast(msg, { ms: 8000 });
    };
    const sc = document.createElement('script');
    sc.src = `https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=${encodeURIComponent(NAVER_MAP_KEY)}&submodules=geocoder`;
    sc.onload = () => (window.naver && window.naver.maps ? resolve() : reject(new Error('네이버 지도를 불러오지 못했어요.')));
    sc.onerror = () => { naverLoading = null; reject(new Error('네이버 지도를 불러오지 못했어요. 인터넷 연결을 확인하세요.')); };
    document.head.appendChild(sc);
  });
  return naverLoading;
}

/** 지도 중심의 주소 (네이버 지도 역지오코딩, 실패하면 빈 문자열) */
function reverseGeocode(latlng) {
  return new Promise((resolve) => {
    const svc = window.naver.maps.Service;
    if (!svc || !svc.reverseGeocode) return resolve('');
    try {
      svc.reverseGeocode({
        coords: latlng,
        orders: [svc.OrderType.ROAD_ADDR, svc.OrderType.ADDR].join(','),
      }, (status, res) => {
        if (status !== svc.Status.OK || !res || !res.v2 || !res.v2.address) return resolve('');
        const a = res.v2.address.roadAddress || res.v2.address.jibunAddress || '';
        resolve(a.replace(/\s+/g, ' ').trim());
      });
    } catch { resolve(''); }
  });
}

/**
 * 전체 화면 지도를 띄우고, 가운데 핀이 가리키는 곳을 고름
 * → { lat, lng, address } | null(닫기)
 */
let pickMap = null;
async function pickOnMap({ title = '지도에서 위치 고르기', center = null } = {}) {
  await loadNaverMaps();
  const nm = window.naver.maps;
  const dlg = $('#dlgMap');
  const addrEl = $('#mapAddr');
  $('#mapTitle').textContent = title;
  // 시작 위치: 지금 주소 → 학원/현재 위치 → 목록의 첫 학생 → 서울시청
  const anyStudent = S.students.find((s) => s.lat != null && s.lng != null);
  const start = center && center.lat ? center
    : (nearPoint() || (anyStudent && { lat: anyStudent.lat, lng: anyStudent.lng }) || { lat: 37.5665, lng: 126.978 });
  addrEl.textContent = '주소 확인 중…';
  dlg.showModal();
  if (pickMap) { pickMap.destroy(); pickMap = null; }
  pickMap = new nm.Map('mapBox', {
    center: new nm.LatLng(start.lat, start.lng),
    zoom: center && center.lat ? 18 : 16,
    zoomControl: true,
    zoomControlOptions: { position: nm.Position.TOP_RIGHT },
    mapDataControl: false,
    scaleControl: false,
  });
  let address = '';
  let seq = 0;
  const update = async () => {
    const my = ++seq;
    addrEl.textContent = '주소 확인 중…';
    const a = await reverseGeocode(pickMap.getCenter());
    if (my !== seq) return;
    address = a;
    addrEl.textContent = a || '주소를 알 수 없는 곳이에요 (위치는 그대로 저장돼요)';
  };
  nm.Event.addListener(pickMap, 'idle', update);
  update();

  return new Promise((resolve) => {
    const done = (v) => {
      $('#btnMapOk').onclick = null;
      $('#btnMapClose').onclick = null;
      $('#btnMapHere').onclick = null;
      dlg.removeEventListener('cancel', onCancel);
      if (dlg.open) dlg.close();
      resolve(v);
    };
    const onCancel = (e) => { e.preventDefault(); done(null); };
    dlg.addEventListener('cancel', onCancel);
    $('#btnMapClose').onclick = () => done(null);
    $('#btnMapOk').onclick = () => {
      const c = pickMap.getCenter();
      done({ lat: c.lat(), lng: c.lng(), address });
    };
    $('#btnMapHere').onclick = async () => {
      try {
        const p = await getPosition();
        pickMap.setCenter(new nm.LatLng(p.lat, p.lng));
      } catch (e) { toast(e.message); }
    };
  });
}

/**
 * 주소 등록용 현재 위치: 캐시 없이 GPS를 새로 받고, 정확도가 좋아질 때까지 최대 maxWait 동안 기다림
 * → { lat, lng, accuracy(m) }
 */
function getAccuratePosition({ want = 20, maxWait = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('이 브라우저는 위치를 지원하지 않아요.'));
    let best = null;
    let id = null;
    const finish = () => {
      if (id != null) navigator.geolocation.clearWatch(id);
      clearTimeout(timer);
      if (best) resolve(best);
      else reject(new Error('현재 위치를 가져오지 못했어요. 하늘이 보이는 곳에서 다시 해 보세요.'));
    };
    const timer = setTimeout(finish, maxWait);
    id = navigator.geolocation.watchPosition(
      (p) => {
        const cur = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy || 9999) };
        if (!best || cur.accuracy < best.accuracy) best = cur;
        if (best.accuracy <= want) finish();
      },
      (e) => {
        if (e.code === 1) {
          if (id != null) navigator.geolocation.clearWatch(id);
          clearTimeout(timer);
          reject(new Error('위치 권한이 꺼져 있어요. 브라우저(또는 폰) 설정에서 이 사이트의 위치 권한을 허용하세요.'));
        }
      },
      { enableHighAccuracy: true, timeout: maxWait, maximumAge: 0 }
    );
  });
}

/** 좌표 → 도로명주소 (네이버 지도 키가 없거나 실패하면 '') */
async function addressAt(lat, lng) {
  try {
    await loadNaverMaps();
    return await reverseGeocode(new window.naver.maps.LatLng(lat, lng));
  } catch { return ''; }
}

/**
 * "현재 위치로": GPS 위치를 받아 주소까지 붙여 줌 → { lat, lng, address, accuracy } | null(취소)
 * 정확도가 나쁘면(50m 초과) 그 위치를 가운데 둔 지도를 띄워 핀을 직접 맞추게 함
 */
async function pinFromHere(say, title) {
  say('현재 위치 확인 중… (몇 초 걸릴 수 있어요)');
  const pos = await getAccuratePosition();
  if (pos.accuracy > 50 && NAVER_MAP_KEY) {
    say('');
    toast(`위치 오차가 커요(약 ±${pos.accuracy}m). 지도에서 핀을 정확히 맞춰 주세요.`, { ms: 5000 });
    const pin = await pickOnMap({ title: `${title} · 현재 위치 근처`, center: pos });
    return pin && { ...pin, accuracy: pos.accuracy };
  }
  say('주소 확인 중…');
  const address = await addressAt(pos.lat, pos.lng);
  say('');
  return { lat: pos.lat, lng: pos.lng, address, accuracy: pos.accuracy };
}

/** 지도에서 고른 곳을 시트에 적을 주소 글자로: 도로명주소 + 입력한 이름(있으면) */
function pinnedText(pin, typed) {
  typed = String(typed || '').trim();
  if (pin.address && typed && !pin.address.includes(typed) && !typed.includes(pin.address)) return `${pin.address} ${typed}`;
  return pin.address || typed || `지도 위치 (${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)})`;
}

function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('이 브라우저는 위치를 지원하지 않아요.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, label: '현재 위치' }),
      (e) => reject(new Error(e.code === 1 ? '위치 권한이 꺼져 있어요.' : '현재 위치를 가져오지 못했어요.')),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 }
    );
  });
}

const isAndroid = () => /Android/i.test(navigator.userAgent);
const isIOS = () => /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function stopLabel(s) {
  if (s.isReturn) return '학원';
  const extra = s.names.length > 1 ? ` 외 ${s.names.length - 1}` : '';
  return `${s.no}번 ${s.names[0]}${extra}`;
}

function launchNav(stops) {
  const app = S.settings.app;
  const cfg = APPS[app];
  const url = navUrl(app, stops.map((s) => ({ lat: s.lat, lng: s.lng, label: stopLabel(s) })), location.hostname || 'hawon-route');
  if (isAndroid()) {
    location.href = androidIntent(url, cfg.androidPackage);
  } else if (isIOS()) {
    location.href = url;
    setTimeout(() => toast(`${cfg.label}이(가) 열리지 않으면 <a href="${cfg.iosStore}" target="_blank" rel="noopener">App Store에서 설치</a>하세요.`, { html: true, ms: 7000 }), 800);
  } else {
    toast('휴대폰에서 열어야 내비 앱으로 연결돼요.');
    console.info('내비 URL:', url);
  }
}

const legSize = () => (S.settings.app === 'naver' ? Number(S.settings.via) + 1 : 1);

/* ───────── 등원 / 하원 전환 ───────── */
function applyModeUI() {
  const m = mode();
  document.body.dataset.mode = m;
  document.title = `${L()} 경로`;
  document.querySelector('meta[name="theme-color"]').setAttribute('content', THEME[m]);
  $('#btnAll').hidden = m === 'mix';
  document.querySelectorAll('.mode-switch [data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === m)));
  document.querySelectorAll('[data-l]').forEach((el) => { el.textContent = L(); });
}

function setMode(m) {
  if (m === mode()) return;
  S.settings.mode = m;
  resolveMixDefaults();
  saveLocal();
  applyModeUI();
  renderStudents();
  renderRoute();
  // 이 모드에 안내 중인 경로가 있으면 경로 탭, 없으면 학생 선택 탭
  switchTab(trip() && remaining().length ? 'route' : 'pick');
  const how = {
    up: '태울 곳을 돌고 학원에 도착하는 경로를 만들어요.',
    down: '학원에서 출발해 아이들 집에 내려주는 경로를 만들어요.',
    mix: '내릴 아이와 태울 아이를 함께 골라, 한 번에 돌고 학원으로 돌아오는 경로를 만들어요.',
  }[m];
  toast(`${L()} 모드예요. ${how}`);
}

/* ───────── 기본 체크 ─────────
 * 등원: 오늘 등원을 아직 저장 안 했으면 전체 체크, 저장했으면 저장한 대로
 * 하원: 오늘 하원을 저장했으면 저장한 대로, 아니면 오늘 등원한(등원 저장한) 아이들
 * 손으로 바꾼 체크(dirty)는 그날 안에서는 그대로 둠. 날짜가 바뀌면 다시 기본값
 */
const localDay = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
function todayOf(sheet = S.settings.sheet) {
  const t = S.savedToday[sheet];
  return t && t.date === localDay() ? t : { date: localDay(), up: false, down: false };
}
function markSaved(m, sheet = S.settings.sheet) {
  S.savedToday[sheet] = { ...todayOf(sheet), [m]: true, [`${m}At`]: Date.now() };
}
/** 하원 기본 체크를 '저장한 하원'으로 할지: 오늘 하원을 저장했고, 그 뒤에 등원을 새로 저장하지 않았을 때만 */
const downIsLatest = (t) => t.down && (!t.up || (t.downAt || 0) >= (t.upAt || 0));
/** 날짜가 바뀌었으면 어제 손으로 고친 체크는 버림 */
function rollDay() {
  if (S.day === localDay()) return false;
  S.day = localDay();
  S.dirty = { up: false, down: false };
  for (const k of Object.keys(S.savedToday)) if (S.savedToday[k].date !== S.day) delete S.savedToday[k];
  return true;
}
/** 학생 한 명의 기본 체크 (그 학생이 속한 탭의 오늘 저장 여부로 판단) */
function defaultOn(s, m) {
  const t = todayOf(sheetOf(s));
  if (m === 'up') return t.up ? !!s.boardedUp : true;
  if (downIsLatest(t)) return !!s.boarded;              // 마지막 저장이 하원 → 저장한 하원 체크
  return t.up ? !!s.boardedUp : false;                  // 마지막 저장이 등원 → 등원한 아이들
}
function defaultChecks(m) {
  return new Set(S.students.filter((s) => defaultOn(s, m)).map(keyOf));
}
/** 함께 모드: 기본 체크끼리 겹치면(하원할 아이가 등원에도 체크) 하원을 남김 */
function resolveMixDefaults() {
  if (!isMix() || S.dirty.up) return;
  for (const k of S.checks.down) S.checks.up.delete(k);
}
function applyDefaults(keepDirty = true) {
  const exists = new Set(S.students.map(keyOf));
  for (const m of MODES) {
    if (keepDirty && S.dirty[m]) S.checks[m] = new Set([...S.checks[m]].filter((k) => exists.has(k)));
    else { S.checks[m] = defaultChecks(m); S.dirty[m] = false; }
  }
  resolveMixDefaults();
}
/** 목록 위 안내: 왜 이렇게 체크돼 있는지 */
function checkHintText() {
  if (isMix() || !S.students.length) return '';
  const m = mode();
  if (S.dirty[m]) return '';
  if (isAll()) {
    const ts = [...new Set(S.students.map(sheetOf))].map((n) => todayOf(n));
    if (m === 'up') return ts.some((x) => x.up) ? '등원을 저장한 반은 저장한 대로, 아직 안 한 반은 전체를 체크해 두었어요.' : '오늘 첫 등원이라 전체를 체크해 두었어요. 안 타는 아이만 해제하세요.';
    const n = S.checks.down.size;
    return n ? `오늘 등원한 아이(등원 뒤에 하원을 저장한 반은 저장한 대로) ${n}명을 체크해 두었어요.` : '오늘 등원 기록이 없어 체크된 아이가 없어요. 탈 아이를 골라 주세요.';
  }
  const t = todayOf();
  if (m === 'up') return t.up ? '오늘 저장한 등원 체크예요.' : '오늘 첫 등원이라 전체를 체크해 두었어요. 안 타는 아이만 해제하세요.';
  if (downIsLatest(t)) return '오늘 저장한 하원 체크예요.';
  return t.up
    ? `오늘 등원한 ${S.students.filter((s) => s.boardedUp).length}명을 체크해 두었어요.`
    : '오늘 등원 기록이 없어 체크된 아이가 없어요. 탈 아이를 골라 주세요.';
}

/* ───────── 학생 목록 ───────── */
let loadSeq = 0;
async function loadStudents({ quiet = false } = {}) {
  const seq = ++loadSeq;                       // 지점을 빠르게 바꿀 때 늦게 온 이전 응답은 버림
  const requested = S.settings.sheet;
  if (!quiet) busy('학생 목록 불러오는 중…');
  $('#btnReload').classList.add('spin');
  try {
    const data = await api('list', { sheet: requested });
    if (seq !== loadSeq) return;
    // 예전 Apps Script는 sheet/sheets(지점), boardedUp(등원)을 돌려주지 않음 → 화면에 안내
    S.oldScript = !Array.isArray(data.sheets) ? 'branch' : (data.students.length && !('boardedUp' in data.students[0]) ? 'mode' : false);
    const switched = (data.sheet || '') !== requested;
    S.settings.sheet = data.sheet || '';
    S.sheets = data.sheets || [];
    S.hasUpDest = !!data.hasUpDest;
    S.students = data.students;
    rollDay();
    // 서버(운행기록)가 알려 준 오늘 저장 여부. 이 기기에서 저장한 기록과 합침
    if (data.date === localDay()) {
      const by = data.todayBy || (data.today && S.settings.sheet && !isAll() ? { [S.settings.sheet]: data.today } : {});
      for (const [n, x] of Object.entries(by)) {
        const t = todayOf(n);
        S.savedToday[n] = {
          date: localDay(), up: t.up || !!x.up, down: t.down || !!x.down,
          upAt: Math.max(t.upAt || 0, x.upAt || 0), downAt: Math.max(t.downAt || 0, x.downAt || 0),
        };
      }
    }
    if (S.settings.sheet) S.cache[S.settings.sheet] = data.students;
    for (const k of Object.keys(S.cache)) if (k !== ALL && !S.sheets.includes(k)) delete S.cache[k];
    renderBranches();
    applyDefaults(!switched);
    saveLocal();
    renderStudents();
  } catch (e) {
    if (seq !== loadSeq) return;
    // 저장해 둔 지점 탭이 시트에서 없어졌으면 기본 탭으로 다시 시도
    if (requested && e.message.includes('탭을 찾지 못했')) {
      if (requested === ALL) toast(`Apps Script가 예전 버전이라 전체 학생을 볼 수 없어요.\n${REDEPLOY}`, { ms: 8000 });
      S.settings.sheet = '';
      saveLocal();
      busy();
      return loadStudents({ quiet });
    }
    showListMsg(e.message, true);
  } finally {
    if (seq === loadSeq) {
      busy();
      $('#btnReload').classList.remove('spin');
    }
  }
}

function renderBranches() {
  const sel = $('#branch');
  sel.hidden = !S.sheets.length;
  const opt = (v, label) => `<option value="${esc(v)}"${v === S.settings.sheet ? ' selected' : ''}>${esc(label)}</option>`;
  sel.innerHTML = (S.sheets.length > 1 ? opt(ALL, '전체 학생') : '') + S.sheets.map((n) => opt(n, n)).join('');
}

/** 지점을 바꾸면: 기억해 둔 목록을 바로 보여주고, 시트에서 최신 목록을 자동으로 다시 불러옴 */
function changeBranch(name) {
  if (name === S.settings.sheet) return;
  if ((S.dirty.up || S.dirty.down) && !confirm('저장하지 않은 체크가 있어요. 지점을 바꿀까요?')) { renderBranches(); return; }
  const cached = S.cache[name];
  S.settings.sheet = name;
  S.students = cached || [];
  rollDay();
  applyDefaults(false);
  S.search = '';
  $('#search').value = '';
  saveLocal();
  renderStudents();
  if (!cached) showListMsg(`${name} 학생 목록을 불러오는 중이에요…`);
  loadStudents({ quiet: true });
}

function showListMsg(text, warn = false) {
  const m = $('#listMsg');
  m.hidden = !text;
  m.textContent = text || '';
  m.classList.toggle('warn', warn);
}

const REDEPLOY = 'Apps Script 편집기에 최신 Code.gs를 붙여넣고 [배포 › 배포 관리 › ✏️ › 버전: 새 버전 › 배포]를 해 주세요.';

function renderStudents() {
  const q = S.search.trim();
  const list = sortStudents(S.students.filter((s) => !q || s.name.includes(q)));
  renderSortBar();
  const bad = isMix()
    ? S.students.filter((s) => (S.checks.down.has(keyOf(s)) && eff(s, 'down').lat == null) || (S.checks.up.has(keyOf(s)) && eff(s, 'up').lat == null))
    : S.students.map((s) => eff(s)).filter((s) => s.lat == null);
  if (S.oldScript === 'branch') showListMsg(`Apps Script가 예전 버전이라 지점 목록을 받지 못했어요.\n${REDEPLOY}`, true);
  else if (S.oldScript === 'mode' && isUp()) showListMsg(`Apps Script가 예전 버전이라 등원 체크를 시트에 저장할 수 없어요.\n${REDEPLOY}`, true);
  else if (!S.students.length && !S.sheets.length) showListMsg('학생 목록을 불러오는 중이에요…');
  else if (!S.students.length) showListMsg('시트에 학생이 없어요. "학원생 이름"과 "하원지" 열을 확인하세요.');
  else if (bad.length) showListMsg(`${L()} 주소를 찾지 못한 학생: ${bad.map((s) => s.name).join(', ')}\n각 학생의 [수정] 버튼으로 바로 고칠 수 있어요.`, true);
  else showListMsg('');
  const hint = checkHintText();
  $('#checkHint').hidden = !hint;
  $('#checkHint').textContent = hint;

  const set = checked();
  $('#studentList').innerHTML = list.map((orig) => {
    if (isMix()) return mixRow(orig);
    const s = eff(orig);
    const k = keyOf(s);
    const on = set.has(k);
    const map = s.lat != null
      ? mapLink('위치', s.name, s.lat, s.lng, s.dest, 'pin')
      : '';
    const badge = s.override
      ? '<span class="badge-today">오늘만</span>'
      : (isUp() && s.addrKind === 'upDest' ? '<span class="badge-up">등원지</span>' : '');
    const sep = !isUp() && orig.upDest ? '<span class="badge-sep" title="등원 위치가 따로 있어요">등원 따로</span>' : '';
    return `<li class="stu${on ? ' on' : ''}">
      <label><input type="checkbox" data-key="${esc(k)}"${on ? ' checked' : ''}>
        <span class="name">${esc(s.name)}${sep}${tabBadge(orig)}${distText(s)}</span>
        <span class="dest${s.lat == null ? ' bad' : ''}">${badge}${esc(s.dest || '주소 없음')}${s.lat == null ? ' · 위치 못 찾음' : ''}</span>
      </label><button type="button" class="edit" data-edit="${esc(k)}" aria-label="${esc(s.name)} 수정">수정</button>${map}</li>`;
  }).join('') + (S.sheets.length || S.students.length
    ? '<li class="add-row"><button type="button" class="add-btn" data-add>＋ 학생 추가</button></li>'
    : '');
  updateCounts();
}

/** 학생이 속한 시트 탭 이름 (전체 학생 보기에서 표시) */
const tabBadge = (s) => (s.sheet ? `<span class="badge-tab" title="시트 탭">${esc(s.sheet)}</span>` : '');

/** 함께 모드의 학생 줄: [하원] [등원] 버튼으로 내릴 아이·태울 아이를 고름 */
function mixRow(orig) {
  const k = keyOf(orig);
  const down = S.checks.down.has(k);
  const up = S.checks.up.has(k);
  const home = eff(orig, 'down');
  const pick = eff(orig, 'up');
  const lines = [];
  if (up && !down) {
    lines.push(`${pick.override ? '<span class="badge-today">오늘만</span>' : (pick.addrKind === 'upDest' ? '<span class="badge-up">등원지</span>' : '')}${esc(pick.dest || '주소 없음')}${pick.lat == null ? ' · 위치 못 찾음' : ''}`);
  } else {
    lines.push(`${home.override ? '<span class="badge-today">오늘만</span>' : ''}${esc(home.dest || '주소 없음')}${home.lat == null ? ' · 위치 못 찾음' : ''}`);
  }
  const bad = (down && home.lat == null) || (up && pick.lat == null);
  return `<li class="stu mixrow${down ? ' on-down' : ''}${up ? ' on-up' : ''}">
    <div class="who"><span class="name">${esc(orig.name)}${tabBadge(orig)}${distText(orig)}</span>
      <span class="dest${bad ? ' bad' : ''}">${lines.join('')}</span></div>
    <div class="mix-btns">
      <button type="button" data-mix="down" data-key="${esc(k)}" aria-pressed="${down}">하원</button>
      <button type="button" data-mix="up" data-key="${esc(k)}" aria-pressed="${up}">등원</button>
    </div>
    <button type="button" class="edit" data-edit="${esc(k)}" aria-label="${esc(orig.name)} 수정">수정</button></li>`;
}

function updateCounts() {
  if (isMix()) {
    const d = S.checks.down.size;
    const u = S.checks.up.size;
    $('#pickCount').textContent = d + u;
    $('#btnMake').textContent = d + u ? `경로 만들기 · 하원 ${d} · 등원 ${u}` : '등·하원 경로 만들기';
    $('#btnMake').disabled = !(d + u);
    if (trip()) $('#staleMsg').hidden = trip().selKey === selKey();
    return;
  }
  const n = checked().size;
  $('#pickCount').textContent = n;
  $('#btnMake').textContent = n ? `저장하고 ${L()} 경로 만들기 (${n}명)` : `저장하고 ${L()} 경로 만들기`;
  $('#btnMake').disabled = !n;
  if (trip()) $('#staleMsg').hidden = trip().selKey === selKey();
}

async function saveBoarding(m = mode()) {
  if (m === 'mix') {                         // 함께 모드: 하원 체크와 등원 체크를 둘 다 저장
    return [...await saveBoarding('down'), ...await saveBoarding('up')];
  }
  const set = S.checks[m];
  if (S.oldScript === 'mode' && m === 'up') throw new Error(`Apps Script가 예전 버전이라 등원 체크를 저장하지 못했어요.`);
  // 전체 보기면 탭마다 따로 저장 (탭마다 체크 안 된 학생은 X)
  const tabs = isAll() ? [...new Set(S.students.map(sheetOf))] : [S.settings.sheet];
  const done = [];
  for (const tab of tabs) {
    const mine = isAll() ? S.students.filter((s) => sheetOf(s) === tab) : S.students;
    const list = mine.filter((s) => set.has(keyOf(s))).map((s) => ({ row: s.row, name: s.name }));
    const res = await api('save', { checked: list, sheet: tab, mode: m });
    mine.forEach((s) => { if (m === 'up') s.boardedUp = set.has(keyOf(s)); else s.boarded = set.has(keyOf(s)); });
    markSaved(m, res.sheet || tab);
    done.push({ m, n: list.length, sheet: res.sheet, column: res.column });
  }
  S.dirty[m] = false;
  // 등원을 저장하면 하원 체크를 '방금 등원한 아이'로 바로 맞춤 (전에 하원을 저장했거나 손댔어도 새 등원이 기준)
  if (m === 'up') { S.checks.down = defaultChecks('down'); S.dirty.down = false; }
  saveLocal();
  return done;
}

/* ───────── 경로 만들기 ───────── */
/**
 * 하원: 현재 위치 → 아이들 집 (설정 시 마지막에 학원 복귀)
 * 등원: 현재 위치 → 아이들 태울 곳 → 학원 도착 (학원 주소가 있으면 항상 마지막)
 */
async function makeRoute({ remainingOnly = false } = {}) {
  const { academy, returnToAcademy } = S.settings;
  const m = mode();
  const prev = trip();
  let doneStops = [];
  let stops;

  let load0 = 0;                               // 출발할 때 차에 타고 있는 아이 수 (함께 모드)
  if (remainingOnly && prev) {
    doneStops = prev.stops.filter((s) => s.done && !s.isReturn);
    stops = prev.stops.filter((s) => !s.done && !s.isReturn);
    load0 = (prev.load0 || 0) + doneStops.reduce((n, s) => n + (s.delta || 0), 0);
  } else {
    // 함께 모드: 등원·하원 모드에서 따로 체크해 둔 탓에 둘 다 선택된 학생이 있으면 먼저 고르게 함 (시트 저장 전)
    if (m === 'mix') {
      const both = S.students.filter((s) => S.checks.down.has(keyOf(s)) && S.checks.up.has(keyOf(s)));
      if (both.length) {
        switchTab('pick');
        toast(`하원과 등원이 둘 다 선택된 학생이 있어요: ${both.map((s) => s.name).join(', ')}\n한 가지만 골라 주세요.`, { ms: 7000 });
        return;
      }
    }
    busy(`${L()} 체크 저장 중…`);
    try { await saveBoarding(); } catch (e) { toast(`시트 저장 실패: ${e.message}\n경로는 계속 만들어요.`, { ms: 6000 }); }
    let sel;
    if (m === 'mix') {
      const drops = S.students.filter((s) => S.checks.down.has(keyOf(s))).map((s) => ({ ...eff(s, 'down'), kind: 'down' }));
      const picks = S.students.filter((s) => S.checks.up.has(keyOf(s))).map((s) => ({ ...eff(s, 'up'), kind: 'up' }));
      load0 = drops.length;
      sel = [...drops, ...picks];
    } else {
      sel = S.students.filter((s) => checked().has(keyOf(s))).map((s) => eff(s));
    }
    const missing = sel.filter((s) => s.lat == null);
    if (missing.length) toast(`위치를 모르는 ${missing.map((s) => s.name).join(', ')}은(는) 경로에서 빠졌어요.`, { ms: 6000 });
    stops = groupStops(sel.filter((s) => s.lat != null));
  }
  if (!stops.length) { busy(); toast('경로에 넣을 곳이 없어요.'); return; }
  const hasPick = m === 'up' || (m === 'mix' && stops.some((s) => s.delta > 0 || (s.people || []).some((p) => p.kind === 'up')));
  if (hasPick && !academy) toast('태운 아이를 학원에 내려주는 경로가 되려면 ⚙ 설정에서 학원 주소를 넣어 주세요.', { ms: 6000 });
  const capacity = Number(S.settings.capacity) || 0;
  if (m === 'mix' && capacity && load0 > capacity) {
    busy();
    toast(`하원할 아이(${load0}명)가 정원(${capacity}명)보다 많아요. 체크나 ⚙ 설정의 정원을 확인하세요.`, { ms: 7000 });
    return;
  }

  busy('현재 위치 확인 중…');
  let origin;
  try {
    origin = await getPosition();
  } catch (e) {
    if (!academy) { busy(); toast(`${e.message}\n위치 권한을 허용하거나 설정에 학원 주소를 넣어 주세요.`, { ms: 6000 }); return; }
    origin = { lat: academy.lat, lng: academy.lng };
    toast(`${e.message} 학원을 출발지로 계산해요.`);
  }

  const wantEnd = hasPick ? !!academy : (returnToAcademy && !!academy);
  const end = wantEnd ? { lat: academy.lat, lng: academy.lng } : null;
  const points = [origin, ...stops, ...(end ? [end] : [])];

  busy('가장 빠른 순서 계산 중…');
  let road = null;
  let basis = 'straight';
  if (points.length <= 40) {
    try {
      const r = await api('matrix', { points: points.map((p) => ({ lat: p.lat, lng: p.lng })) });
      if (r.mode === 'road') { road = r.durations; basis = 'road'; }
    } catch { /* 직선거리로 계산 */ }
  }
  const M = buildMatrix(points, road);
  const idx = stops.map((_, i) => i + 1);
  const endIdx = end ? points.length - 1 : null;
  let order;
  let capNote = '';
  if (m === 'mix' && capacity) {
    const delta = {};
    stops.forEach((s, i) => { delta[i + 1] = s.delta || 0; });
    const cap = { load0, delta, max: capacity };
    order = solveOrder(M, idx, 0, endIdx, cap);
    if (!order) {
      capNote = 'over';
      const picks = stops.reduce((n, s) => n + (s.people || []).filter((p) => p.kind === 'up').length, 0);
      toast(picks > capacity
        ? `등원할 아이(${picks}명)가 정원(${capacity}명)보다 많아 한 번에 다 태울 수 없어요. 정원 제한 없이 계산했어요.`
        : `정원 ${capacity}명 안에서 도는 순서를 찾지 못했어요. 정원 제한 없이 계산했으니 순서를 확인하세요.`, { ms: 8000 });
    }
  }
  if (!order) order = solveOrder(M, idx, 0, endIdx);
  const totalSec = pathCost(M, [0, ...order, ...(endIdx != null ? [endIdx] : [])]);

  const base = doneStops.length;
  const ordered = order.map((i, k) => ({
    id: points[i].id, lat: points[i].lat, lng: points[i].lng, dest: points[i].dest, names: points[i].names,
    people: points[i].people || [], delta: points[i].delta || 0,
    no: base + k + 1, done: false,
  }));
  if (end) {
    ordered.push({
      id: '__academy', lat: end.lat, lng: end.lng, dest: academy.addr,
      names: [hasPick ? '학원 도착' : '학원 복귀'], no: null, isReturn: true, done: false,
    });
  }

  setTrip({
    kind: m,
    createdAt: Date.now(),
    sheet: remainingOnly && prev ? prev.sheet : S.settings.sheet,
    selKey: remainingOnly && prev ? prev.selKey : selKey(),
    mode: basis,
    totalSec,
    load0,
    capacity: m === 'mix' ? capacity : 0,
    peak: m === 'mix' ? maxLoad(order, { load0, delta: Object.fromEntries(order.map((i) => [i, points[i].delta || 0])) }) : 0,
    capNote,
    stops: [...doneStops, ...ordered],
    active: null,
  });
  saveLocal();
  busy();
  renderRoute();
  switchTab('route');
}

/* ───────── 경로 화면 ───────── */
function remaining() { const t = trip(); return t ? t.stops.filter((s) => !s.done) : []; }

/** 정차지에서 할 일: 함께 모드는 내리는 아이/태우는 아이에 따라 */
function stopAct(s) {
  if (s.isReturn) return '도착';
  const kinds = new Set((s.people || []).map((p) => p.kind));
  if (kinds.size === 2) return '완료';
  if (kinds.has('up')) return '승차';
  if (kinds.has('down')) return '하차';
  return isUp() ? '승차' : '하차';
}
function peopleHtml(s) {
  if (!s.people || !s.people.length) return esc(s.names.join(', '));
  return s.people.map((p) => `${esc(p.name)}<i class="k ${p.kind}">${p.kind === 'up' ? '승차' : '하차'}</i>`).join(' ');
}

function renderRoute() {
  const t = trip();
  const act = isMix() ? '' : (isUp() ? '승차' : '하차');
  $('#routeEmpty').hidden = !!t;
  $('#routeBody').hidden = !t;
  $('#routeCount').textContent = t ? remaining().filter((s) => !s.isReturn).length : '';
  if (!t) return;

  const left = remaining();
  const kids = t.stops.filter((s) => !s.isReturn);
  const kidCount = kids.reduce((n, s) => n + s.names.length, 0);
  const mins = Math.round(t.totalSec / 60);
  const ppl = kids.flatMap((s) => s.people || []);
  const nDown = ppl.filter((p) => p.kind === 'down').length;
  const nUp = ppl.filter((p) => p.kind === 'up').length;
  const mixInfo = t.kind === 'mix'
    ? `<span>하원 <b>${nDown}</b> · 등원 <b>${nUp}</b>명</span>${t.capacity ? `<span class="tag ${t.capNote ? 'warn-tag' : ''}">최대 ${t.peak}명 탑승 / 정원 ${t.capacity}</span>` : ''}`
    : `<span><b>${kids.length}</b>곳 · ${kidCount}명</span>`;
  $('#routeSummary').innerHTML = `
    <span class="tag mode-tag">${L()}</span>
    ${t.sheet ? `<span class="tag">${esc(t.sheet)}</span>` : ''}
    ${mixInfo}
    <span>주행 약 <b>${mins}</b>분</span>
    <span class="tag ${t.mode === 'road' ? 'road' : ''}">${t.mode === 'road' ? '실제 도로 기준' : '직선거리 추정'}</span>`;
  $('#staleMsg').hidden = t.selKey === selKey();

  // 안내 중인 구간
  const active = (t.active || []).map((id) => t.stops.find((s) => s.id === id)).filter((s) => s && !s.done);
  if (t.active && !active.length) t.active = null;
  const box = $('#activeLeg');
  box.hidden = !active.length;
  if (active.length) {
    box.innerHTML = `<p>🧭 <b>${rangeText(active)}</b> 안내 중 (${APPS[S.settings.app].label})</p>
      <button data-act="legDone">✓ 이 구간 ${act ? `${act} ` : ''}끝 — 다음 구간으로</button>`;
  }

  // 남은 곳을 구간별로 묶어서 표시
  const legs = chunkLegs(left, legSize());
  const legOf = new Map();
  legs.forEach((leg, i) => leg.forEach((s) => legOf.set(s.id, i)));
  const nextIds = new Set((active.length ? active : legs[0] || []).map((s) => s.id));
  let lastLeg = -1;
  const html = [];
  for (const s of t.stops) {
    const li = legOf.get(s.id);
    if (!s.done && li !== lastLeg && legSize() > 1) {
      html.push(`<li class="leg-head">${li === 0 ? '다음 안내' : `${li + 1}번째 구간`} · ${legs[li].length}곳</li>`);
      lastLeg = li;
    }
    const doneLabel = s.done && !s.isReturn ? '완료' : stopAct(s);
    html.push(`<li class="stop${s.done ? ' done' : ''}${!s.done && nextIds.has(s.id) ? ' next' : ''}${s.isReturn ? ' ret' : ''}">
      <span class="no">${s.isReturn ? '⌂' : s.no}</span>
      <div class="info"><b>${peopleHtml(s)}</b><small>${esc(s.dest || '')}</small></div>
      ${s.done ? '' : `<button class="mini" data-act="one" data-id="${esc(s.id)}">여기만</button>`}
      <button class="mini done-btn" data-act="done" data-id="${esc(s.id)}">${doneLabel}</button>
    </li>`);
  }
  $('#stopList').innerHTML = html.join('');

  // 메인 버튼
  const go = $('#btnGo');
  if (!left.length) {
    go.textContent = `🎉 ${L()} 운행 완료`;
    go.disabled = true;
  } else {
    const target = active.length ? active : legs[0];
    go.disabled = false;
    go.dataset.ids = target.map((s) => s.id).join('|');
    go.textContent = `${active.length ? '↻ 다시 열기' : '▶ 안내 시작'} · ${rangeText(target)} · ${APPS[S.settings.app].label}`;
  }
  saveLocal();
}

function rangeText(stops) {
  const nums = stops.filter((s) => !s.isReturn).map((s) => s.no);
  const ret = stops.some((s) => s.isReturn) ? ' + 학원' : '';
  if (!nums.length) return stops.some((s) => s.isReturn) && stops.find((s) => s.isReturn).names[0] === '학원 도착' ? '학원 도착' : '학원 복귀';
  return (nums.length === 1 ? `${nums[0]}번` : `${nums[0]}~${nums[nums.length - 1]}번`) + ret;
}

/* ───────── 탭 · 이벤트 ───────── */
function switchTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $('#tab-pick').hidden = name !== 'pick';
  $('#tab-route').hidden = name !== 'route';
  window.scrollTo(0, 0);
}

function bind() {
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  document.querySelectorAll('.mode-switch [data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $('#branch').addEventListener('change', (e) => changeBranch(e.target.value));

  $('#studentList').addEventListener('change', (e) => {
    const k = e.target.dataset.key;
    if (!k) return;
    e.target.checked ? checked().add(k) : checked().delete(k);
    e.target.closest('.stu').classList.toggle('on', e.target.checked);
    S.dirty[mode()] = true;
    saveLocal();
    updateCounts();
  });
  $('#studentList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mix]');
    if (!b) return;
    const m = b.dataset.mix;
    const other = m === 'up' ? 'down' : 'up';
    const k = b.dataset.key;
    if (S.checks[m].has(k)) {
      S.checks[m].delete(k);                    // 다시 누르면 선택 해제
    } else {
      S.checks[m].add(k);
      if (S.checks[other].delete(k)) S.dirty[other] = true;   // 하원·등원 중 하나만
    }
    S.dirty[m] = true;
    saveLocal();
    renderStudents();
  });
  $('#search').addEventListener('input', (e) => { S.search = e.target.value; renderStudents(); });
  bindAddressEditor();
  bindNewStudent();
  document.querySelectorAll('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close('cancel')));
  $('#btnAll').addEventListener('click', () => {
    S.students.filter((s) => !S.search || s.name.includes(S.search)).forEach((s) => checked().add(keyOf(s)));
    S.dirty[mode()] = true; saveLocal(); renderStudents();
  });
  $('#btnNone').addEventListener('click', () => {
    const ms = isMix() ? MODES : [mode()];
    ms.forEach((m) => { S.checks[m].clear(); S.dirty[m] = true; });
    saveLocal(); renderStudents();
  });
  $('#btnReload').addEventListener('click', () => {
    if (S.settings.sort === 'near') refreshHere(true).then(renderStudents);
    loadStudents();
  });
  document.querySelectorAll('.sortbar [data-sort]').forEach((b) => b.addEventListener('click', () => setSort(b.dataset.sort)));

  $('#btnSave').addEventListener('click', async () => {
    busy('저장 중…');
    try {
      const done = await saveBoarding();
      // 어느 탭·어느 열에 저장했는지 보여 줌 (column이 없으면 예전 Apps Script)
      const where = done.map((d) => (d.column
        ? `${d.sheet} 탭 '${d.column}' 열 ${d.n}명 O`
        : `${LABEL[d.m]} ${d.n}명`)).join('\n');
      const old = done.some((d) => !d.column);
      toast(`시트에 저장했어요.\n${where}${old ? '\n(Apps Script가 예전 버전이에요. 새 버전으로 다시 배포하세요.)' : ''}`, { ms: 5000 });
    } catch (e) { toast(e.message, { ms: 6000 }); } finally { busy(); }
  });
  $('#btnMake').addEventListener('click', () => makeRoute().catch((e) => { busy(); toast(e.message, { ms: 6000 }); }));
  $('#btnRemake').addEventListener('click', () => makeRoute().catch((e) => { busy(); toast(e.message, { ms: 6000 }); }));
  $('#btnReopt').addEventListener('click', () => makeRoute({ remainingOnly: true }).catch((e) => { busy(); toast(e.message, { ms: 6000 }); }));
  $('#btnEnd').addEventListener('click', () => {
    if (!confirm(`${L()} 운행을 종료하고 경로를 지울까요?`)) return;
    setTrip(null); saveLocal(); renderRoute(); switchTab('pick');
  });

  $('#btnGo').addEventListener('click', (e) => {
    const t = trip();
    const ids = (e.currentTarget.dataset.ids || '').split('|').filter(Boolean);
    const stops = ids.map((id) => t.stops.find((s) => s.id === id)).filter(Boolean);
    if (!stops.length) return;
    t.active = ids;
    renderRoute();
    launchNav(stops);
  });

  $('#tab-route').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    const t = trip();
    if (!b || !t) return;
    const s = t.stops.find((x) => x.id === b.dataset.id);
    if (b.dataset.act === 'done' && s) { s.done = !s.done; renderRoute(); }
    if (b.dataset.act === 'one' && s) launchNav([s]);
    if (b.dataset.act === 'legDone') {
      (t.active || []).forEach((id) => { const x = t.stops.find((y) => y.id === id); if (x) x.done = true; });
      t.active = null;
      renderRoute();
      window.scrollTo(0, 0);
    }
  });

  // 설정
  const dlg = $('#dlgSettings');
  const f = $('#formSettings');
  let academyDraft = null;
  const syncNaver = () => { f.querySelector('[data-for="naver"]').hidden = f.app.value !== 'naver'; };
  const showAcademy = () => {
    $('#academyInfo').textContent = academyDraft ? `✓ 위치 확인됨 (${academyDraft.lat.toFixed(5)}, ${academyDraft.lng.toFixed(5)})` : '주소를 넣고 [찾기]를 누르세요.';
  };
  const open = () => {
    const st = S.settings;
    f.app.value = st.app; f.via.value = String(st.via);
    f.academyAddr.value = st.academy ? st.academy.addr : ''; f.returnToAcademy.checked = !!st.returnToAcademy;
    f.capacity.value = st.capacity ? String(st.capacity) : '';
    academyDraft = st.academy; showAcademy(); syncNaver();
    dlg.showModal();
  };
  $('#btnSettings').addEventListener('click', open);
  f.app.addEventListener('change', syncNaver);
  f.academyAddr.addEventListener('input', () => { academyDraft = null; showAcademy(); });
  $('#btnFindAcademy').addEventListener('click', async () => {
    const q = f.academyAddr.value.trim();
    if (!q) return;
    try {
      const p = await findPlace(q);
      if (!p) return;
      if (p.none) { toast(`주소를 찾지 못했어요. ${p.hint || ''}`, { ms: 7000 }); return; }
      academyDraft = { addr: p.dest, lat: p.lat, lng: p.lng };
      f.academyAddr.value = p.dest;
      showAcademy();
    } catch (e) { toast(e.message, { ms: 6000 }); }
  });
  $('#btnAcademyMap').addEventListener('click', async () => {
    try {
      const pin = await pickOnMap({ title: '학원 위치', center: academyDraft });
      if (!pin) return;
      academyDraft = { addr: pinnedText(pin, f.academyAddr.value), lat: pin.lat, lng: pin.lng };
      f.academyAddr.value = academyDraft.addr;
      showAcademy();
    } catch (e) { toast(e.message, { ms: 7000 }); }
  });
  $('#btnTest').addEventListener('click', async () => {
    try { const d = await api('list'); toast(`✓ 연결 성공 — 학생 ${d.students.length}명`); } catch (e) { toast(e.message, { ms: 6000 }); }
  });
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') return;
    S.settings = {
      ...S.settings,
      app: f.app.value, via: Number(f.via.value),
      academy: f.academyAddr.value.trim() ? academyDraft : null,
      returnToAcademy: f.returnToAcademy.checked,
      capacity: Math.max(0, Math.floor(Number(f.capacity.value) || 0)),
    };
    if (f.returnToAcademy.checked && !S.settings.academy) toast('학원 복귀를 쓰려면 학원 주소를 [찾기]로 확인해 주세요.');
    saveLocal();
    renderStudents();
    renderRoute();
  });
}

/* ───────── 주소 직접 입력 (지금 모드의 주소: 등원이면 등원지, 하원이면 하원지) ───────── */
function bindAddressEditor() {
  const dlg = $('#dlgAddr');
  const form = $('#formAddr');
  const confirmDlg = $('#dlgConfirm');
  const result = $('#addrResult');
  const applyBtn = $('#btnAddrApply');
  let editing = null;
  let found = null;
  let editMode = 'down';
  const say = (t) => { result.hidden = !t; result.textContent = t || ''; };
  const fieldName = (m) => (m === 'up' ? '등원지' : '하원지');

  // 함께 모드에서는 바꿀 주소(하원지 / 등원지)를 창 안에서 고름
  const which = $('#addrWhich');
  which.addEventListener('click', (e) => {
    const b = e.target.closest('[data-which]');
    if (!b || !editing) return;
    editMode = b.dataset.which;
    fill();
  });

  $('#studentList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-edit]');
    if (!b) return;
    editing = S.students.find((x) => keyOf(x) === b.dataset.edit);
    if (!editing) return;
    found = null;
    if (isMix()) {
      const k = keyOf(editing);
      editMode = S.checks.up.has(k) && !S.checks.down.has(k) ? 'up' : 'down';
    } else {
      editMode = mode();
    }
    fill();
    dlg.showModal();
    form.addr.focus();
  });

  function fill() {
    which.querySelectorAll('[data-which]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.which === editMode)));
    const o = overrideOf(editing, editMode);
    // 두 주소를 항상 같이 보여줌 (등원 위치와 하원 위치가 다른 학생 확인용)
    const lines = [
      ...(sheetOf(editing) ? [`반(시트 탭): ${sheetOf(editing)}`] : []),
      `하원지(집): ${editing.dest || '(없음)'}`,
      `등원지: ${editing.upDest || '(없음 — 등원도 집에서 태워요)'}`,
    ];
    const oDown = overrideOf(editing, 'down');
    const oUp = overrideOf(editing, 'up');
    if (oDown) lines.push(`오늘만 하원 주소: ${oDown.dest}`);
    if (oUp) lines.push(`오늘만 등원 주소: ${oUp.dest}`);
    $('#addrTitle').textContent = editing.name;
    form.stuName.value = editing.name;
    $('#addrOrig').textContent = lines.join('\n');
    $('#addrLabel').textContent = editMode === 'up' ? '등원 때 태울 곳 바꾸기' : '하원지 주소 바꾸기';
    form.addr.value = o ? o.dest : '';
    form.addr.placeholder = editMode === 'up' ? '등원 때 태울 곳 (예: OO초등학교 정문)' : '도로명주소 또는 아파트 이름';
    $('#btnAddrReset').hidden = !o;
    $('#btnUpClear').hidden = !(editMode === 'up' && editing.upDest);
    say('');
  }

  // 등원지 지우기: 시트의 등원지를 비워서 등원 때도 집에서 태움
  $('#btnUpClear').addEventListener('click', async () => {
    if (!editing || !editing.upDest) return;
    if (!confirm(`${editing.name} 학생의 등원지(${editing.upDest})를 지울까요?\n등원 때도 집(${editing.dest || '하원지'})에서 태워요.`)) return;
    busy('등원지 지우는 중…');
    try {
      const { student } = await api('updateDest', { sheet: sheetOf(editing), mode: 'up', clear: true, row: editing.row, name: editing.name });
      Object.assign(editing, student);
      clearOverride(editing, 'up');
      if (S.settings.sheet) S.cache[S.settings.sheet] = S.students;
      saveLocal();
      renderStudents();
      fill();
      toast('등원지를 지웠어요. 등원 때도 집에서 태워요.');
    } catch (err) {
      say(oldApi(err) || /비어 있습니다/.test(err.message) ? 'Apps Script를 새 버전으로 배포해야 등원지를 지울 수 있어요.' : err.message);
    } finally {
      busy();
    }
  });

  // [주소 확인] 또는 키보드 Enter → 주소 검색 → 확인창
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = form.addr.value.trim();
    if (!q) { say('주소를 입력하세요.'); return; }
    applyBtn.disabled = true;
    applyBtn.textContent = '찾는 중…';
    try {
      const p = await findPlace(q);
      if (!p) return;                            // 후보 고르기를 취소 → 다시 입력
      if (p.none) { say(`"${q}"(으)로 찾지 못했어요. ${p.hint || ''}\n아래 [지도에서 위치 직접 고르기]로 정확한 곳을 찍을 수도 있어요.`); return; }
      found = p;
      dlg.close();
      showConfirm();
    } catch (err) {
      say(err.message);
    } finally {
      applyBtn.disabled = false;
      applyBtn.textContent = '주소 확인';
    }
  });

  function showConfirm() {
    const fn = fieldName(editMode);
    const now = editMode === 'up' ? (editing.upDest || '(없음)') : (editing.dest || '(없음)');
    $('#confirmTitle').textContent = `스프레드시트의 ${fn}도 바꿀까요?`;
    $('#confirmSheet').textContent = `네, 시트 ${fn}도 바꿀게요`;
    $('#confirmToday').textContent = `아니요, 오늘 ${LABEL[editMode]}에만 쓸게요`;
    $('#confirmText').innerHTML = `
      <b>${esc(editing.name)}</b>
      <span class="hint">시트 ${fn}</span><span>${esc(now)}</span>
      <span class="hint">새 주소</span><span class="new">${esc(found.dest)}</span>
      ${editMode === 'up' ? '<span class="hint full">하원지(집)는 그대로예요.</span>' : ''}
      ${mapLink('📍 지도에서 위치 확인', editing.name, found.lat, found.lng, found.dest)}`;
    confirmDlg.returnValue = '';
    confirmDlg.showModal();
  }

  // 입력칸에 적은 덧붙일 이름(예: '정문'). 오늘만 주소가 미리 채워진 그대로면 무시
  const typedExtra = () => {
    const v = form.addr.value.trim();
    const o = overrideOf(editing, editMode);
    return o && v === o.dest ? '' : v;
  };

  // 현재 위치로 → GPS 위치(+주소) 그대로 확인창으로
  $('#btnAddrHere').addEventListener('click', async (e) => {
    if (!editing) return;
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const pin = await pinFromHere(say, `${editing.name} · ${editMode === 'up' ? '등원 때 태울 곳' : '하원지'}`);
      if (!pin) return;
      found = { dest: pinnedText(pin, typedExtra()), lat: pin.lat, lng: pin.lng };
      dlg.close();
      showConfirm();
      if (pin.accuracy) toast(`현재 위치 오차 약 ±${pin.accuracy}m · [📍 지도에서 위치 확인]으로 확인할 수 있어요.`, { ms: 5000 });
    } catch (err) {
      say(err.message);
    } finally {
      b.disabled = false;
    }
  });

  // 지도에서 직접 고르기 → 핀 위치 그대로 확인창으로
  $('#btnAddrMap').addEventListener('click', async () => {
    if (!editing) return;
    const now = eff(editing, editMode);
    const typed = typedExtra();
    try {
      const pin = await pickOnMap({
        title: `${editing.name} · ${editMode === 'up' ? '등원 때 태울 곳' : '하원지'}`,
        center: now.lat != null ? now : null,
      });
      if (!pin) return;
      found = { dest: pinnedText(pin, typed), lat: pin.lat, lng: pin.lng };
      dlg.close();
      showConfirm();
    } catch (err) {
      say(err.message);
    }
  });

  // 이름 바꾸기 → 시트의 '학원생 이름' 칸에 바로 저장
  const nameBtn = $('#btnNameSave');
  form.stuName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); nameBtn.click(); }
  });
  nameBtn.addEventListener('click', async () => {
    if (!editing) return;
    const newName = form.stuName.value.trim();
    if (!newName) { say('이름을 입력하세요.'); form.stuName.focus(); return; }
    if (newName === editing.name) { say('이름이 그대로예요.'); return; }
    nameBtn.disabled = true;
    nameBtn.textContent = '저장 중…';
    say('');
    try {
      const payload = { sheet: sheetOf(editing), row: editing.row, name: editing.name, newName };
      let res = await api('renameStudent', payload);
      if (res.duplicate) {
        if (!confirm(`'${newName}' 학생이 이미 있어요.\n(${res.existing.join(' / ')})\n그래도 이 이름으로 바꿀까요?`)) { say('같은 이름이 있어서 바꾸지 않았어요.'); return; }
        res = await api('renameStudent', { ...payload, allowDuplicate: true });
      }
      const old = editing.name;
      renameStudentLocally(editing, res.student.name);
      $('#addrTitle').textContent = editing.name;
      form.stuName.value = editing.name;
      toast(`'${old}' → '${editing.name}' 이름을 시트에 저장했어요.`);
    } catch (err) {
      say(oldApi(err) ? 'Apps Script를 새 버전으로 배포하고 웹앱도 다시 올려야 이름을 바꿀 수 있어요.' : err.message);
      if (/시트 내용이 바뀌었/.test(err.message)) loadStudents();
    } finally {
      nameBtn.disabled = false;
      nameBtn.textContent = '이름 저장';
    }
  });

  // 학생 삭제: 확인창 → 시트에서 삭제('삭제된 학생' 탭에 보관)
  const delDlg = $('#dlgDelete');
  $('#btnStuDelete').addEventListener('click', () => {
    if (!editing) return;
    dlg.close();
    $('#delTitle').textContent = `${editing.name} 학생을 삭제할까요?`;
    $('#delText').textContent = `${sheetOf(editing) || '시트'}에서 이 학생 줄이 지워져요. 등원·하원 정보가 함께 지워져요.\n하원지: ${editing.dest || '(없음)'}${editing.upDest ? `\n등원지: ${editing.upDest}` : ''}\n\n지운 내용은 시트의 '삭제된 학생' 탭에 보관돼요.`;
    delDlg.returnValue = '';
    delDlg.showModal();
  });
  delDlg.addEventListener('close', async () => {
    if (delDlg.returnValue !== 'delete' || !editing) return;
    const s = editing;
    busy('삭제 중…');
    try {
      await api('deleteStudent', { sheet: sheetOf(s), row: s.row, name: s.name });
      removeStudentLocally(s);
      toast(`${s.name} 학생을 삭제했어요.`);
    } catch (err) {
      toast(oldApi(err) ? 'Apps Script를 새 버전으로 배포하고 웹앱도 다시 올려야 삭제할 수 있어요.' : err.message, { ms: 7000 });
      if (/시트 내용이 바뀌었/.test(err.message)) loadStudents();
    } finally {
      busy();
    }
  });

  $('#btnAddrReset').addEventListener('click', () => {
    if (!editing) return;
    clearOverride(editing, editMode);
    saveLocal();
    dlg.close();
    renderStudents();
    toast(`시트 주소로 되돌렸어요.`);
  });

  confirmDlg.addEventListener('close', async () => {
    const choice = confirmDlg.returnValue;
    const s = editing;
    const f = found;
    const m = editMode;
    if (!s || !f || (choice !== 'sheet' && choice !== 'today')) return;
    if (choice === 'today') {
      setOverride(s, f, m);
      toast(`오늘 ${LABEL[m]}에만 새 주소를 써요. 시트는 그대로예요.`);
    } else {
      busy('시트에 저장 중…');
      try {
        if (m === 'up' && S.oldScript) throw new Error('알 수 없는 요청');
        const { student } = await api('updateDest', {
          sheet: sheetOf(s), mode: m, row: s.row, name: s.name, dest: f.dest, lat: f.lat, lng: f.lng,
        });
        Object.assign(s, student);
        clearOverride(s, m);
        if (m === 'up') S.hasUpDest = true;
        if (S.settings.sheet) S.cache[S.settings.sheet] = S.students;
        toast(`스프레드시트의 ${fieldName(m)}를 바꿨어요.`);
      } catch (err) {
        setOverride(s, f, m);
        toast(`${oldApi(err) ? 'Apps Script를 새 버전으로 배포해야 시트에 저장할 수 있어요.' : `시트 저장 실패: ${err.message}`}\n오늘 ${LABEL[m]}에는 새 주소를 써요.`, { ms: 7000 });
      } finally {
        busy();
      }
    }
    saveLocal();
    renderStudents();
  });
}

/**
 * 이름이 바뀌면 학생 키(행|이름)도 바뀜 → 체크 상태와 '오늘만' 주소를 새 키로 옮기고,
 * 같은 지점의 경로 화면에 보이는 이름도 바꿈
 */
function renameStudentLocally(s, newName) {
  const sheet = S.settings.sheet;
  const oldName = s.name;
  const oldKey = keyOf(s);
  s.name = newName;
  const newKey = keyOf(s);
  for (const m of MODES) {
    if (S.checks[m].delete(oldKey)) S.checks[m].add(newKey);
    const ov = (S.overrides[sheet] || {})[m];
    if (ov && ov[oldKey]) { ov[newKey] = ov[oldKey]; delete ov[oldKey]; }
  }
  for (const t of Object.values(S.trips)) {
    if (!t || t.sheet !== sheet) continue;
    if (t.selKey) t.selKey = t.selKey.split(oldKey).join(newKey);   // '선택이 바뀌었어요' 안내가 잘못 뜨지 않게
    for (const st of t.stops) {
      st.names = st.names.map((n) => (n === oldName ? newName : n));
      (st.people || []).forEach((p) => { if (p.name === oldName) p.name = newName; });
    }
  }
  if (sheet) S.cache[sheet] = S.students;
  saveLocal();
  renderStudents();
  renderRoute();
}

/**
 * 시트에서 한 줄이 지워지면 아래 학생들의 행 번호가 하나씩 당겨짐
 * → 체크 상태와 '오늘만' 주소의 키(행|이름)도 같이 옮겨서 목록을 다시 불러오지 않아도 맞게 유지
 */
function removeStudentLocally(s) {
  const sheet = S.settings.sheet;
  const gone = s.row;
  const tag = s.sheet ? `|@${s.sheet}` : null;      // 전체 보기: 같은 탭의 키만 당김
  const shift = (k) => {
    if (tag && !k.endsWith(tag)) return k;
    const i = k.indexOf('|');
    const row = Number(k.slice(0, i));
    if (row === gone) return null;
    return row > gone ? `${row - 1}${k.slice(i)}` : k;
  };
  for (const m of MODES) {
    S.checks[m] = new Set([...S.checks[m]].map(shift).filter(Boolean));
    const ov = (S.overrides[sheet] || {})[m];
    if (ov) {
      const moved = {};
      for (const [k, v] of Object.entries(ov)) { const nk = shift(k); if (nk) moved[nk] = v; }
      S.overrides[sheet][m] = moved;
    }
  }
  S.students = S.students.filter((x) => x !== s).map((x) => (x.row > gone && sheetOf(x) === sheetOf(s) ? { ...x, row: x.row - 1 } : x));
  if (sheet) S.cache[sheet] = S.students;
  saveLocal();
  renderStudents();
}

/* ───────── 정렬: 시트순 · 이름순 · 가까운순 ───────── */
let here = null;              // { lat, lng, at, src: 'gps' | 'academy' }
let hereLoading = null;

/** 가까운순 기준 위치: 현재 위치(2분간 재사용) → 안 되면 학원 */
function refreshHere(force = false) {
  if (!force && here && Date.now() - here.at < 120000) return Promise.resolve();
  if (hereLoading) return hereLoading;
  hereLoading = getPosition()
    .then((p) => { here = { lat: p.lat, lng: p.lng, at: Date.now(), src: 'gps' }; })
    .catch((e) => {
      const a = S.settings.academy;
      if (a) {
        here = { lat: a.lat, lng: a.lng, at: Date.now(), src: 'academy' };
        toast(`${e.message} 학원 위치 기준으로 정렬해요.`);
      } else {
        here = null;
        toast(`${e.message}\n가까운순으로 보려면 위치 권한을 허용하거나 설정에 학원 주소를 넣어 주세요.`, { ms: 6000 });
      }
    })
    .finally(() => { hereLoading = null; });
  return hereLoading;
}

function distanceOf(s) {
  const e = eff(s);
  return here && e.lat != null ? haversine(here, e) : Infinity;
}

function distText(s) {
  if (S.settings.sort !== 'near' || !here) return '';
  const d = distanceOf(s);
  if (!Number.isFinite(d)) return '';
  return `<span class="dist">${d < 1000 ? `${Math.round(d / 10) * 10}m` : `${(d / 1000).toFixed(1)}km`}</span>`;
}

const tabIndex = (s) => (s.sheet ? S.sheets.indexOf(s.sheet) : 0);
function sortStudents(list) {
  const by = S.settings.sort;
  const arr = list.slice();
  if (by === 'name') arr.sort((a, b) => a.name.localeCompare(b.name, 'ko') || a.row - b.row);
  else if (by === 'near' && here) arr.sort((a, b) => distanceOf(a) - distanceOf(b) || a.row - b.row);
  else arr.sort((a, b) => tabIndex(a) - tabIndex(b) || a.row - b.row);
  return arr;
}

function renderSortBar() {
  document.querySelectorAll('.sortbar [data-sort]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.sort === S.settings.sort)));
  const hint = $('#sortHint');
  if (S.settings.sort !== 'near') hint.textContent = '';
  else if (hereLoading) hint.textContent = '위치 확인 중…';
  else if (!here) hint.textContent = '위치 없음';
  else hint.textContent = here.src === 'gps' ? '현재 위치 기준 · 직선거리' : '학원 기준 · 직선거리';
}

function setSort(by) {
  S.settings.sort = by;
  saveLocal();
  renderStudents();
  if (by === 'near') {
    const p = refreshHere();
    renderSortBar();
    p.then(renderStudents);
  }
}

/* ───────── 새 학생 추가 ───────── */
function bindNewStudent() {
  const dlg = $('#dlgNew');
  const form = $('#formNew');
  const result = $('#newResult');
  const btn = $('#btnNewSave');
  const say = (t) => { result.hidden = !t; result.textContent = t || ''; };

  $('#studentList').addEventListener('click', (e) => {
    if (!e.target.closest('[data-add]')) return;
    form.reset();
    for (const k of Object.keys(pinned)) delete pinned[k];
    form.boarded.checked = true;
    $('#newTitle').textContent = S.settings.sheet && !isAll() ? `${S.settings.sheet} 학생 추가` : '학생 추가';
    // 전체 보기: 넣을 탭을 고름
    $('#newSheetRow').hidden = !isAll();
    form.newSheet.innerHTML = S.sheets.map((n) => `<option>${esc(n)}</option>`).join('');
    $('#newBoardLabel').textContent = LABEL[addrM()];
    say('');
    dlg.showModal();
    form.name.focus();
  });

  // 🗺 지도: 고른 위치를 기억해 두고, 저장할 때 그 칸 글자가 그대로면 주소 검색 없이 그 좌표를 씀
  const pinned = {};
  form.querySelectorAll('[data-map-for]').forEach((b) => b.addEventListener('click', async () => {
    const field = b.dataset.mapFor;
    try {
      const pin = await pickOnMap({ title: field === 'dest' ? '하원지 (집)' : '등원지', center: pinned[field] || null });
      if (!pin) return;
      const text = pinnedText(pin, form[field].value);
      form[field].value = text;
      pinned[field] = { text, lat: pin.lat, lng: pin.lng };
    } catch (err) {
      say(err.message);
    }
  }));
  // 📍 현재: 지금 서 있는 곳을 그 칸의 주소로 (좌표도 기억해 두었다가 저장할 때 그대로 씀)
  form.querySelectorAll('[data-here-for]').forEach((b) => b.addEventListener('click', async () => {
    const field = b.dataset.hereFor;
    b.disabled = true;
    try {
      const pin = await pinFromHere(say, field === 'dest' ? '하원지 (집)' : '등원지');
      if (!pin) return;
      const text = pinnedText(pin, form[field].value);
      form[field].value = text;
      pinned[field] = { text, lat: pin.lat, lng: pin.lng };
      say(`현재 위치를 넣었어요 (오차 약 ±${pin.accuracy}m).`);
    } catch (err) {
      say(err.message);
    } finally {
      b.disabled = false;
    }
  }));
  const usePinned = (field, value) => (pinned[field] && pinned[field].text === value
    ? { dest: value, lat: pinned[field].lat, lng: pinned[field].lng } : null);

  // Enter → 다음 칸으로
  form.name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); form.dest.focus(); }
  });
  form.dest.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); form.upDest.focus(); }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = form.name.value.trim();
    const dest = form.dest.value.trim();
    const upDest = form.upDest.value.trim();
    if (!name) { say('이름을 입력하세요.'); form.name.focus(); return; }
    if (!dest) { say('하원지(집) 주소를 입력하세요.'); form.dest.focus(); return; }
    const m = addrM();
    btn.disabled = true;
    btn.textContent = '주소 찾는 중…';
    say('');
    try {
      const point = usePinned('dest', dest) || await findPlace(dest);
      if (!point) return;
      if (point.none) { say(`하원지 "${dest}"(을)를 찾지 못했어요. ${point.hint || ''}`); form.dest.focus(); return; }
      let up = null;
      if (upDest) {
        up = usePinned('upDest', upDest) || await findPlace(upDest);
        if (!up) return;
        if (up.none) { say(`등원지 "${upDest}"(을)를 찾지 못했어요. 비워 두면 하원지(집)에서 태워요. ${up.hint || ''}`); form.upDest.focus(); return; }
      }
      btn.textContent = '저장 중…';
      const payload = {
        sheet: isAll() ? form.newSheet.value : S.settings.sheet, mode: m, name, dest: point.dest, lat: point.lat, lng: point.lng,
        upDest: up ? up.dest : '', upLat: up && up.lat, upLng: up && up.lng, boarded: form.boarded.checked,
      };
      let res = await api('addStudent', payload);
      if (res.duplicate) {
        const ok = confirm(`'${name}' 학생이 이미 있어요.\n(${res.existing.join(' / ')})\n그래도 추가할까요?`);
        if (!ok) { say('같은 이름이 있어서 추가하지 않았어요.'); return; }
        res = await api('addStudent', { ...payload, allowDuplicate: true });
      }
      const st = res.student;
      if (isAll()) st.sheet = payload.sheet;
      S.students.push(st);
      if (st.upDest) S.hasUpDest = true;
      if (S.settings.sheet) S.cache[S.settings.sheet] = S.students;
      if (form.boarded.checked) { S.checks[m].add(keyOf(st)); S.dirty[m] = true; }   // 새로고침해도 체크 유지
      S.search = '';
      $('#search').value = '';
      saveLocal();
      dlg.close();
      renderStudents();
      const li = document.querySelector(`[data-key="${CSS.escape(keyOf(st))}"]`);
      if (li) li.closest('.stu').scrollIntoView({ block: 'center', behavior: 'smooth' });
      const e2 = eff(st);
      toast(`${esc(st.name)} 학생을 ${esc(sheetOf(st) || '시트')}에 추가했어요. ${mapLink('위치 확인', st.name, e2.lat, e2.lng, e2.dest)}`, { html: true, ms: 6000 });
    } catch (err) {
      say(oldApi(err) ? 'Apps Script를 새 버전으로 배포하고 웹앱도 다시 올려야 학생을 추가할 수 있어요.' : err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '시트에 저장';
    }
  });
}

/* ───────── 시작 ───────── */
function init() {
  purgeOverrides();
  S.settings.mode = mode();                                // 숨긴 '함께' 모드로 저장돼 있었으면 하원으로
  if (rollDay()) { applyDefaults(false); saveLocal(); }   // 새 날: 어제 체크 대신 오늘 기본 체크
  if (S.settings.sort === 'near') refreshHere().then(renderStudents);
  const d = new Date();
  $('#today').textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 (${'일월화수목금토'[d.getDay()]})`;
  bind();
  applyModeUI();
  renderBranches();
  renderStudents();
  renderRoute();
  if (trip() && remaining().length) switchTab('route');
  loadStudents({ quiet: S.students.length > 0 });
}
init();
