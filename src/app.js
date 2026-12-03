import {
  buildMatrix, solveOrder, pathCost, groupStops, chunkLegs, navUrl, androidIntent, APPS,
  haversine,
} from './route.js';

/* ───────── 저장소 ───────── */
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 환경 */ } },
};

const DEFAULTS = { app: 'naver', via: 5, academy: null, returnToAcademy: false, sheet: '', sort: 'sheet' };
// 예전 버전에서 기기에 저장했던 URL·토큰은 지움 (이제 서버 환경변수에서만 사용)
const { apiUrl: _u, token: _t, ...savedSettings } = store.get('hawon.settings', {});
const S = {
  settings: { ...DEFAULTS, ...savedSettings },
  students: store.get('hawon.students', []),
  checked: new Set(store.get('hawon.checked', [])),
  dirty: store.get('hawon.dirty', false),
  trip: store.get('hawon.trip', null),
  sheets: store.get('hawon.sheets', []),
  cache: store.get('hawon.cache', {}),
  overrides: store.get('hawon.overrides', {}), // { 지점: { 학생키: {dest, lat, lng, date} } } — 오늘만 쓰는 주소   // 지점별 마지막 학생 목록 (지점 전환 시 바로 표시)
  search: '',
};
const saveLocal = () => {
  store.set('hawon.settings', S.settings);
  store.set('hawon.students', S.students);
  store.set('hawon.checked', [...S.checked]);
  store.set('hawon.dirty', S.dirty);
  store.set('hawon.trip', S.trip);
  store.set('hawon.sheets', S.sheets);
  store.set('hawon.cache', S.cache);
  store.set('hawon.overrides', S.overrides);
};

/* ───────── 도우미 ───────── */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const keyOf = (s) => `${s.row}|${s.name}`;

/* ───────── 오늘만 쓰는 주소 ───────── */
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const overrideOf = (s) => (S.overrides[S.settings.sheet] || {})[keyOf(s)] || null;
/** 경로·화면에 실제로 쓸 학생 정보 (오늘만 주소가 있으면 그걸로) */
function eff(s) {
  const o = overrideOf(s);
  return o ? { ...s, dest: o.dest, lat: o.lat, lng: o.lng, override: true } : s;
}
function setOverride(s, f) {
  (S.overrides[S.settings.sheet] ||= {})[keyOf(s)] = { dest: f.dest, lat: f.lat, lng: f.lng, date: todayStr() };
}
function clearOverride(s) {
  const m = S.overrides[S.settings.sheet];
  if (m) { delete m[keyOf(s)]; if (!Object.keys(m).length) delete S.overrides[S.settings.sheet]; }
}
/** 날짜가 지난 '오늘만' 주소는 자동으로 지움 */
function purgeOverrides() {
  const t = todayStr();
  for (const sh of Object.keys(S.overrides)) {
    for (const k of Object.keys(S.overrides[sh])) if (S.overrides[sh][k].date !== t) delete S.overrides[sh][k];
    if (!Object.keys(S.overrides[sh]).length) delete S.overrides[sh];
  }
}

const selKey = () => {
  const ov = S.overrides[S.settings.sheet] || {};
  const keys = [...S.checked].sort().map((k) => (ov[k] ? `${k}@${ov[k].lat},${ov[k].lng}` : k));
  return `${S.settings.sheet}:${keys.join(',')}`;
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

/**
 * 같은 사이트의 서버 함수(/api/sheet)를 호출합니다.
 * Apps Script URL과 토큰은 서버 환경변수에만 있고 브라우저로는 내려오지 않습니다.
 */
async function api(action, payload = {}, retried = false) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const headers = { 'content-type': 'application/json' };
    const pw = store.get('hawon.pw', '');
    if (pw) headers['x-app-password'] = pw;
    const res = await fetch('/api/sheet', { method: 'POST', headers, body: JSON.stringify({ action, ...payload }), signal: ctrl.signal });
    let data;
    try { data = await res.json(); } catch {
      throw new Error(res.status === 404
        ? '서버 함수(/api/sheet)를 찾지 못했어요. npm run dev 또는 Vercel 배포 주소로 열어 주세요.'
        : `서버 응답을 읽지 못했어요 (HTTP ${res.status}).`);
    }
    if (res.status === 401 && data.needPassword && !retried) {
      const input = window.prompt(pw ? '비밀번호가 틀렸어요. 다시 입력하세요.' : '비밀번호를 입력하세요.');
      if (input) { store.set('hawon.pw', input.trim()); return api(action, payload, true); }
    }
    if (!data.ok) throw new Error(data.error || '알 수 없는 오류');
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
    // 예전 Apps Script는 sheet/sheets를 돌려주지 않음 → 화면에 안내
    S.oldScript = !Array.isArray(data.sheets);
    const switched = (data.sheet || '') !== requested;
    S.settings.sheet = data.sheet || '';
    S.sheets = data.sheets || [];
    S.students = data.students;
    if (S.settings.sheet) S.cache[S.settings.sheet] = data.students;
    for (const k of Object.keys(S.cache)) if (!S.sheets.includes(k)) delete S.cache[k];
    renderBranches();
    const exists = new Set(S.students.map(keyOf));
    if (S.dirty && !switched) {
      S.checked = new Set([...S.checked].filter((k) => exists.has(k)));
    } else {
      S.checked = new Set(S.students.filter((s) => s.boarded).map(keyOf));
    }
    saveLocal();
    renderStudents();
  } catch (e) {
    if (seq !== loadSeq) return;
    // 저장해 둔 지점 탭이 시트에서 없어졌으면 기본 탭으로 다시 시도
    if (requested && e.message.includes('탭을 찾지 못했')) {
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
  sel.innerHTML = S.sheets.map((n) => `<option${n === S.settings.sheet ? ' selected' : ''}>${esc(n)}</option>`).join('');
}

/** 지점을 바꾸면: 기억해 둔 목록을 바로 보여주고, 시트에서 최신 목록을 자동으로 다시 불러옴 */
function changeBranch(name) {
  if (name === S.settings.sheet) return;
  if (S.dirty && !confirm('저장하지 않은 체크가 있어요. 지점을 바꿀까요?')) { renderBranches(); return; }
  const cached = S.cache[name];
  S.settings.sheet = name;
  S.students = cached || [];
  S.checked = new Set(S.students.filter((s) => s.boarded).map(keyOf));
  S.dirty = false;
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

function renderStudents() {
  const q = S.search.trim();
  const list = sortStudents(S.students.filter((s) => !q || s.name.includes(q)));
  renderSortBar();
  const bad = S.students.map(eff).filter((s) => s.lat == null);
  if (S.oldScript) showListMsg('Apps Script가 예전 버전이라 지점 목록을 받지 못했어요.\nApps Script 편집기에 최신 Code.gs를 붙여넣고 [배포 › 배포 관리 › ✏️ › 버전: 새 버전 › 배포]를 해 주세요. (새 배포를 만들면 URL이 바뀌어요)', true);
  else if (!S.students.length && !S.sheets.length) showListMsg('학생 목록을 불러오는 중이에요…');
  else if (!S.students.length) showListMsg('시트에 학생이 없어요. "학원생 이름"과 "목적지" 열을 확인하세요.');
  else if (bad.length) showListMsg(`주소를 찾지 못한 학생: ${bad.map((s) => s.name).join(', ')}\n각 학생의 [수정] 버튼으로 바로 고칠 수 있어요.`, true);
  else showListMsg('');

  $('#studentList').innerHTML = list.map((orig) => {
    const s = eff(orig);
    const k = keyOf(s);
    const on = S.checked.has(k);
    const map = s.lat != null
      ? `<a class="pin" href="https://map.kakao.com/link/map/${encodeURIComponent(s.name)},${s.lat},${s.lng}" target="_blank" rel="noopener">위치</a>`
      : '';
    return `<li class="stu${on ? ' on' : ''}">
      <label><input type="checkbox" data-key="${esc(k)}"${on ? ' checked' : ''}>
        <span class="name">${esc(s.name)}${distText(s)}</span>
        <span class="dest${s.lat == null ? ' bad' : ''}">${s.override ? '<span class="badge-today">오늘만</span>' : ''}${esc(s.dest || '목적지 없음')}${s.lat == null ? ' · 위치 못 찾음' : ''}</span>
      </label><button type="button" class="edit" data-edit="${esc(k)}" aria-label="${esc(s.name)} 수정">수정</button>${map}</li>`;
  }).join('') + (S.sheets.length || S.students.length
    ? '<li class="add-row"><button type="button" class="add-btn" data-add>＋ 학생 추가</button></li>'
    : '');
  updateCounts();
}

function updateCounts() {
  const n = S.checked.size;
  $('#pickCount').textContent = n;
  $('#btnMake').textContent = n ? `저장하고 경로 만들기 (${n}명)` : '저장하고 경로 만들기';
  $('#btnMake').disabled = !n;
  if (S.trip) $('#staleMsg').hidden = S.trip.selKey === selKey();
}

async function saveBoarding() {
  const checked = S.students.filter((s) => S.checked.has(keyOf(s))).map((s) => ({ row: s.row, name: s.name }));
  await api('save', { checked, sheet: S.settings.sheet });
  S.dirty = false;
  S.students.forEach((s) => { s.boarded = S.checked.has(keyOf(s)); });
  saveLocal();
}

/* ───────── 경로 만들기 ───────── */
async function makeRoute({ remainingOnly = false } = {}) {
  const { academy, returnToAcademy } = S.settings;
  let doneStops = [];
  let stops;

  if (remainingOnly && S.trip) {
    doneStops = S.trip.stops.filter((s) => s.done && !s.isReturn);
    stops = S.trip.stops.filter((s) => !s.done && !s.isReturn);
  } else {
    busy('승차여부 저장 중…');
    try { await saveBoarding(); } catch (e) { toast(`시트 저장 실패: ${e.message}\n경로는 계속 만들어요.`, { ms: 6000 }); }
    const sel = S.students.filter((s) => S.checked.has(keyOf(s))).map(eff);
    const missing = sel.filter((s) => s.lat == null);
    if (missing.length) toast(`위치를 모르는 ${missing.map((s) => s.name).join(', ')}은(는) 경로에서 빠졌어요.`, { ms: 6000 });
    stops = groupStops(sel.filter((s) => s.lat != null));
  }
  if (!stops.length) { busy(); toast('경로에 넣을 곳이 없어요.'); return; }

  busy('현재 위치 확인 중…');
  let origin;
  try {
    origin = await getPosition();
  } catch (e) {
    if (!academy) { busy(); toast(`${e.message}\n위치 권한을 허용하거나 설정에 학원 주소를 넣어 주세요.`, { ms: 6000 }); return; }
    origin = { lat: academy.lat, lng: academy.lng };
    toast(`${e.message} 학원을 출발지로 계산해요.`);
  }

  const end = returnToAcademy && academy ? { lat: academy.lat, lng: academy.lng } : null;
  const points = [origin, ...stops, ...(end ? [end] : [])];

  busy('가장 빠른 순서 계산 중…');
  let road = null;
  let mode = 'straight';
  if (points.length <= 40) {
    try {
      const r = await api('matrix', { points: points.map((p) => ({ lat: p.lat, lng: p.lng })) });
      if (r.mode === 'road') { road = r.durations; mode = 'road'; }
    } catch { /* 직선거리로 계산 */ }
  }
  const M = buildMatrix(points, road);
  const idx = stops.map((_, i) => i + 1);
  const endIdx = end ? points.length - 1 : null;
  const order = solveOrder(M, idx, 0, endIdx);
  const totalSec = pathCost(M, [0, ...order, ...(endIdx != null ? [endIdx] : [])]);

  const base = doneStops.length;
  const ordered = order.map((i, k) => ({
    id: points[i].id, lat: points[i].lat, lng: points[i].lng, dest: points[i].dest, names: points[i].names,
    no: base + k + 1, done: false,
  }));
  if (end) ordered.push({ id: '__academy', lat: end.lat, lng: end.lng, dest: academy.addr, names: ['학원 복귀'], no: null, isReturn: true, done: false });

  S.trip = {
    createdAt: Date.now(),
    sheet: remainingOnly && S.trip ? S.trip.sheet : S.settings.sheet,
    selKey: remainingOnly && S.trip ? S.trip.selKey : selKey(),
    mode,
    totalSec,
    stops: [...doneStops, ...ordered],
    active: null,
  };
  saveLocal();
  busy();
  renderRoute();
  switchTab('route');
}

/* ───────── 경로 화면 ───────── */
function remaining() { return S.trip ? S.trip.stops.filter((s) => !s.done) : []; }

function renderRoute() {
  const t = S.trip;
  $('#routeEmpty').hidden = !!t;
  $('#routeBody').hidden = !t;
  $('#routeCount').textContent = t ? remaining().filter((s) => !s.isReturn).length : '';
  if (!t) return;

  const left = remaining();
  const kids = t.stops.filter((s) => !s.isReturn);
  const kidCount = kids.reduce((n, s) => n + s.names.length, 0);
  const mins = Math.round(t.totalSec / 60);
  $('#routeSummary').innerHTML = `
    ${t.sheet ? `<span class="tag">${esc(t.sheet)}</span>` : ''}
    <span><b>${kids.length}</b>곳 · ${kidCount}명</span>
    <span>주행 약 <b>${mins}</b>분</span>
    <span class="tag ${t.mode === 'road' ? 'road' : ''}">${t.mode === 'road' ? '실제 도로 기준' : '직선거리 추정'}</span>`;
  $('#staleMsg').hidden = t.selKey === selKey();

  // 안내 중인 구간
  const active = (t.active || []).map((id) => t.stops.find((s) => s.id === id)).filter((s) => s && !s.done);
  if (t.active && !active.length) t.active = null;
  const act = $('#activeLeg');
  act.hidden = !active.length;
  if (active.length) {
    act.innerHTML = `<p>🧭 <b>${rangeText(active)}</b> 안내 중 (${APPS[S.settings.app].label})</p>
      <button data-act="legDone">✓ 이 구간 하차 끝 — 다음 구간으로</button>`;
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
    html.push(`<li class="stop${s.done ? ' done' : ''}${!s.done && nextIds.has(s.id) ? ' next' : ''}${s.isReturn ? ' ret' : ''}">
      <span class="no">${s.isReturn ? '⌂' : s.no}</span>
      <div class="info"><b>${esc(s.names.join(', '))}</b><small>${esc(s.dest || '')}</small></div>
      ${s.done ? '' : `<button class="mini" data-act="one" data-id="${esc(s.id)}">여기만</button>`}
      <button class="mini done-btn" data-act="done" data-id="${esc(s.id)}">${s.done ? '완료' : '하차'}</button>
    </li>`);
  }
  $('#stopList').innerHTML = html.join('');

  // 메인 버튼
  const go = $('#btnGo');
  if (!left.length) {
    go.textContent = '🎉 운행 완료';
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
  if (!nums.length) return '학원 복귀';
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
  $('#branch').addEventListener('change', (e) => changeBranch(e.target.value));

  $('#studentList').addEventListener('change', (e) => {
    const k = e.target.dataset.key;
    if (!k) return;
    e.target.checked ? S.checked.add(k) : S.checked.delete(k);
    e.target.closest('.stu').classList.toggle('on', e.target.checked);
    S.dirty = true;
    saveLocal();
    updateCounts();
  });
  $('#search').addEventListener('input', (e) => { S.search = e.target.value; renderStudents(); });
  bindAddressEditor();
  bindNewStudent();
  document.querySelectorAll('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close('cancel')));
  $('#btnAll').addEventListener('click', () => {
    S.students.filter((s) => !S.search || s.name.includes(S.search)).forEach((s) => S.checked.add(keyOf(s)));
    S.dirty = true; saveLocal(); renderStudents();
  });
  $('#btnNone').addEventListener('click', () => { S.checked.clear(); S.dirty = true; saveLocal(); renderStudents(); });
  $('#btnReload').addEventListener('click', () => {
    if (S.settings.sort === 'near') refreshHere(true).then(renderStudents);
    loadStudents();
  });
  document.querySelectorAll('.sortbar [data-sort]').forEach((b) => b.addEventListener('click', () => setSort(b.dataset.sort)));

  $('#btnSave').addEventListener('click', async () => {
    busy('저장 중…');
    try { await saveBoarding(); toast(`승차여부를 저장했어요 (${S.checked.size}명).`); } catch (e) { toast(e.message, { ms: 6000 }); } finally { busy(); }
  });
  $('#btnMake').addEventListener('click', () => makeRoute().catch((e) => { busy(); toast(e.message, { ms: 6000 }); }));
  $('#btnRemake').addEventListener('click', () => makeRoute().catch((e) => { busy(); toast(e.message, { ms: 6000 }); }));
  $('#btnReopt').addEventListener('click', () => makeRoute({ remainingOnly: true }).catch((e) => { busy(); toast(e.message, { ms: 6000 }); }));
  $('#btnEnd').addEventListener('click', () => {
    if (!confirm('운행을 종료하고 경로를 지울까요?')) return;
    S.trip = null; saveLocal(); renderRoute(); switchTab('pick');
  });

  $('#btnGo').addEventListener('click', (e) => {
    const ids = (e.currentTarget.dataset.ids || '').split('|').filter(Boolean);
    const stops = ids.map((id) => S.trip.stops.find((s) => s.id === id)).filter(Boolean);
    if (!stops.length) return;
    S.trip.active = ids;
    renderRoute();
    launchNav(stops);
  });

  $('#tab-route').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b || !S.trip) return;
    const s = S.trip.stops.find((x) => x.id === b.dataset.id);
    if (b.dataset.act === 'done' && s) { s.done = !s.done; renderRoute(); }
    if (b.dataset.act === 'one' && s) launchNav([s]);
    if (b.dataset.act === 'legDone') {
      (S.trip.active || []).forEach((id) => { const x = S.trip.stops.find((y) => y.id === id); if (x) x.done = true; });
      S.trip.active = null;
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
      const { point } = await api('geocode', { q });
      if (!point) { toast('주소를 찾지 못했어요. 도로명주소로 입력해 보세요.'); return; }
      academyDraft = { addr: q, lat: point.lat, lng: point.lng };
      showAcademy();
    } catch (e) { toast(e.message, { ms: 6000 }); }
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
    };
    if (f.returnToAcademy.checked && !S.settings.academy) toast('학원 복귀를 쓰려면 학원 주소를 [찾기]로 확인해 주세요.');
    saveLocal();
    renderStudents();
    renderRoute();
  });
}

/* ───────── 주소 직접 입력 ───────── */
function bindAddressEditor() {
  const dlg = $('#dlgAddr');
  const form = $('#formAddr');
  const confirmDlg = $('#dlgConfirm');
  const result = $('#addrResult');
  const applyBtn = $('#btnAddrApply');
  let editing = null;
  let found = null;
  const say = (t) => { result.hidden = !t; result.textContent = t || ''; };

  $('#studentList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-edit]');
    if (!b) return;
    editing = S.students.find((x) => keyOf(x) === b.dataset.edit);
    if (!editing) return;
    found = null;
    const o = overrideOf(editing);
    $('#addrTitle').textContent = editing.name;
    $('#addrOrig').textContent = `시트 주소: ${editing.dest || '(없음)'}${o ? `\n오늘만 주소: ${o.dest}` : ''}`;
    form.addr.value = o ? o.dest : '';
    $('#btnAddrReset').hidden = !o;
    say('');
    dlg.showModal();
    form.addr.focus();
  });

  // [주소 확인] 또는 키보드 Enter → 주소 검색 → 확인창
  form.addEventListener('submit', async (e) => {
    if (e.submitter && e.submitter.value === 'cancel') return;
    e.preventDefault();
    const q = form.addr.value.trim();
    if (!q) { say('주소를 입력하세요.'); return; }
    applyBtn.disabled = true;
    applyBtn.textContent = '찾는 중…';
    try {
      const { point } = await api('geocode', { q });
      if (!point) { say('주소를 찾지 못했어요. 시·구·도로명·건물번호로 입력해 보세요.'); return; }
      found = { dest: q, lat: point.lat, lng: point.lng };
      dlg.close();
      $('#confirmText').innerHTML = `
        <b>${esc(editing.name)}</b>
        <span class="hint">시트</span><span>${esc(editing.dest || '(없음)')}</span>
        <span class="hint">새 주소</span><span class="new">${esc(found.dest)}</span>
        <a href="https://map.kakao.com/link/map/${encodeURIComponent(editing.name)},${found.lat},${found.lng}" target="_blank" rel="noopener">📍 지도에서 위치 확인</a>`;
      confirmDlg.returnValue = '';
      confirmDlg.showModal();
    } catch (err) {
      say(err.message);
    } finally {
      applyBtn.disabled = false;
      applyBtn.textContent = '주소 확인';
    }
  });

  // 학생 삭제: 확인창 → 시트에서 삭제('삭제된 학생' 탭에 보관)
  const delDlg = $('#dlgDelete');
  $('#btnStuDelete').addEventListener('click', () => {
    if (!editing) return;
    dlg.close();
    $('#delTitle').textContent = `${editing.name} 학생을 삭제할까요?`;
    $('#delText').textContent = `${S.settings.sheet || '시트'}에서 이 학생 줄이 지워져요.\n목적지: ${editing.dest || '(없음)'}\n\n지운 내용은 시트의 '삭제된 학생' 탭에 보관돼요.`;
    delDlg.returnValue = '';
    delDlg.showModal();
  });
  delDlg.addEventListener('close', async () => {
    if (delDlg.returnValue !== 'delete' || !editing) return;
    const s = editing;
    busy('삭제 중…');
    try {
      await api('deleteStudent', { sheet: S.settings.sheet, row: s.row, name: s.name });
      removeStudentLocally(s);
      toast(`${s.name} 학생을 삭제했어요.`);
    } catch (err) {
      const old = /알 수 없는 요청|잘못된 요청/.test(err.message);
      toast(old ? 'Apps Script를 새 버전으로 배포하고 웹앱도 다시 올려야 삭제할 수 있어요.' : err.message, { ms: 7000 });
      if (/시트 내용이 바뀌었/.test(err.message)) loadStudents();
    } finally {
      busy();
    }
  });

  $('#btnAddrReset').addEventListener('click', () => {
    if (!editing) return;
    clearOverride(editing);
    saveLocal();
    dlg.close();
    renderStudents();
    toast('시트 주소로 되돌렸어요.');
  });

  confirmDlg.addEventListener('close', async () => {
    const choice = confirmDlg.returnValue;
    const s = editing;
    const f = found;
    if (!s || !f || (choice !== 'sheet' && choice !== 'today')) return;
    if (choice === 'today') {
      setOverride(s, f);
      toast('오늘 경로에만 새 주소를 써요. 시트는 그대로예요.');
    } else {
      busy('시트에 저장 중…');
      try {
        const { student } = await api('updateDest', {
          sheet: S.settings.sheet, row: s.row, name: s.name, dest: f.dest, lat: f.lat, lng: f.lng,
        });
        Object.assign(s, { dest: student.dest, lat: student.lat, lng: student.lng });
        clearOverride(s);
        if (S.settings.sheet) S.cache[S.settings.sheet] = S.students;
        toast('스프레드시트의 목적지를 바꿨어요.');
      } catch (err) {
        setOverride(s, f);
        const old = /알 수 없는 요청|잘못된 요청/.test(err.message);
        toast(`${old ? 'Apps Script(또는 Vercel)를 새 버전으로 배포해야 시트에 저장할 수 있어요.' : `시트 저장 실패: ${err.message}`}\n오늘 경로에는 새 주소를 써요.`, { ms: 7000 });
      } finally {
        busy();
      }
    }
    saveLocal();
    renderStudents();
  });
}

/**
 * 시트에서 한 줄이 지워지면 아래 학생들의 행 번호가 하나씩 당겨짐
 * → 체크 상태와 '오늘만' 주소의 키(행|이름)도 같이 옮겨서 목록을 다시 불러오지 않아도 맞게 유지
 */
function removeStudentLocally(s) {
  const sheet = S.settings.sheet;
  const gone = s.row;
  const shift = (k) => {
    const i = k.indexOf('|');
    const row = Number(k.slice(0, i));
    if (row === gone) return null;
    return row > gone ? `${row - 1}${k.slice(i)}` : k;
  };
  S.checked = new Set([...S.checked].map(shift).filter(Boolean));
  if (S.overrides[sheet]) {
    const moved = {};
    for (const [k, v] of Object.entries(S.overrides[sheet])) { const nk = shift(k); if (nk) moved[nk] = v; }
    S.overrides[sheet] = moved;
  }
  S.students = S.students.filter((x) => x !== s).map((x) => (x.row > gone ? { ...x, row: x.row - 1 } : x));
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

function sortStudents(list) {
  const by = S.settings.sort;
  const arr = list.slice();
  if (by === 'name') arr.sort((a, b) => a.name.localeCompare(b.name, 'ko') || a.row - b.row);
  else if (by === 'near' && here) arr.sort((a, b) => distanceOf(a) - distanceOf(b) || a.row - b.row);
  else arr.sort((a, b) => a.row - b.row);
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
    form.boarded.checked = true;
    $('#newTitle').textContent = S.settings.sheet ? `${S.settings.sheet} 학생 추가` : '학생 추가';
    say('');
    dlg.showModal();
    form.name.focus();
  });

  // 이름 칸에서 Enter → 주소 칸으로
  form.name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); form.dest.focus(); }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = form.name.value.trim();
    const dest = form.dest.value.trim();
    if (!name) { say('이름을 입력하세요.'); form.name.focus(); return; }
    if (!dest) { say('목적지 주소를 입력하세요.'); form.dest.focus(); return; }
    btn.disabled = true;
    btn.textContent = '주소 찾는 중…';
    say('');
    try {
      const { point } = await api('geocode', { q: dest });
      if (!point) { say('주소를 찾지 못했어요. 시·구·도로명·건물번호로 입력해 보세요.'); return; }
      btn.textContent = '저장 중…';
      const payload = { sheet: S.settings.sheet, name, dest, lat: point.lat, lng: point.lng, boarded: form.boarded.checked };
      let res = await api('addStudent', payload);
      if (res.duplicate) {
        const ok = confirm(`'${name}' 학생이 이미 있어요.\n(${res.existing.join(' / ')})\n그래도 추가할까요?`);
        if (!ok) { say('같은 이름이 있어서 추가하지 않았어요.'); return; }
        res = await api('addStudent', { ...payload, allowDuplicate: true });
      }
      const st = res.student;
      S.students.push(st);
      if (S.settings.sheet) S.cache[S.settings.sheet] = S.students;
      if (st.boarded) S.checked.add(keyOf(st));
      S.search = '';
      $('#search').value = '';
      saveLocal();
      dlg.close();
      renderStudents();
      const li = document.querySelector(`[data-key="${CSS.escape(keyOf(st))}"]`);
      if (li) li.closest('.stu').scrollIntoView({ block: 'center', behavior: 'smooth' });
      toast(`${esc(st.name)} 학생을 ${esc(S.settings.sheet || '시트')}에 추가했어요. <a href="https://map.kakao.com/link/map/${encodeURIComponent(st.name)},${st.lat},${st.lng}" target="_blank" rel="noopener">위치 확인</a>`, { html: true, ms: 6000 });
    } catch (err) {
      const old = /알 수 없는 요청|잘못된 요청/.test(err.message);
      say(old ? 'Apps Script를 새 버전으로 배포하고 웹앱도 다시 올려야 학생을 추가할 수 있어요.' : err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '시트에 저장';
    }
  });
}

/* ───────── 시작 ───────── */
function init() {
  purgeOverrides();
  if (S.settings.sort === 'near') refreshHere().then(renderStudents);
  const d = new Date();
  $('#today').textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 (${'일월화수목금토'[d.getDay()]})`;
  bind();
  renderBranches();
  renderStudents();
  renderRoute();
  if (S.trip && remaining().length) switchTab('route');
  loadStudents({ quiet: S.students.length > 0 });
}
init();
