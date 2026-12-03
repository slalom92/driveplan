import {
  buildMatrix, solveOrder, pathCost, groupStops, chunkLegs, navUrl, androidIntent, APPS,
} from './route.js?v=3';

/* ───────── 저장소 ───────── */
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 환경 */ } },
};

const DEFAULTS = { apiUrl: '', token: '', app: 'naver', via: 5, academy: null, returnToAcademy: false };
const S = {
  settings: { ...DEFAULTS, ...store.get('hawon.settings', {}) },
  students: store.get('hawon.students', []),
  checked: new Set(store.get('hawon.checked', [])),
  dirty: store.get('hawon.dirty', false),
  trip: store.get('hawon.trip', null),
  search: '',
};
const saveLocal = () => {
  store.set('hawon.settings', S.settings);
  store.set('hawon.students', S.students);
  store.set('hawon.checked', [...S.checked]);
  store.set('hawon.dirty', S.dirty);
  store.set('hawon.trip', S.trip);
};

/* ───────── 도우미 ───────── */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const keyOf = (s) => `${s.row}|${s.name}`;
const selKey = () => [...S.checked].sort().join(',');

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

async function api(action, payload = {}) {
  const { apiUrl, token } = S.settings;
  if (!apiUrl) throw new Error('설정에서 웹 앱 URL과 토큰을 먼저 입력하세요.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    // 헤더 없이 문자열 본문 → 브라우저 사전요청(CORS preflight) 없이 Apps Script로 전송
    const res = await fetch(apiUrl, { method: 'POST', body: JSON.stringify({ action, token, ...payload }), signal: ctrl.signal });
    let data;
    try { data = await res.json(); } catch { throw new Error('응답을 읽지 못했어요. 웹 앱 URL과 배포 설정(액세스: 모든 사용자)을 확인하세요.'); }
    if (!data.ok) throw new Error(data.error || '알 수 없는 오류');
    if (data.warnings && data.warnings.length) toast(data.warnings.join('\n'), { ms: 6000 });
    return data;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('응답이 너무 늦어요. 잠시 후 다시 시도하세요.');
    if (e instanceof TypeError) throw new Error('서버에 연결하지 못했어요. 인터넷 연결과 웹 앱 URL을 확인하세요.');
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
async function loadStudents({ quiet = false } = {}) {
  if (!S.settings.apiUrl) return;
  if (!quiet) busy('학생 목록 불러오는 중…');
  try {
    const data = await api('list');
    S.students = data.students;
    const exists = new Set(S.students.map(keyOf));
    if (S.dirty) {
      S.checked = new Set([...S.checked].filter((k) => exists.has(k)));
    } else {
      S.checked = new Set(S.students.filter((s) => s.boarded).map(keyOf));
    }
    saveLocal();
    renderStudents();
  } catch (e) {
    showListMsg(e.message, true);
  } finally {
    busy();
  }
}

function showListMsg(text, warn = false) {
  const m = $('#listMsg');
  m.hidden = !text;
  m.textContent = text || '';
  m.classList.toggle('warn', warn);
}

function renderStudents() {
  const q = S.search.trim();
  const list = S.students.filter((s) => !q || s.name.includes(q));
  const bad = S.students.filter((s) => s.lat == null);
  if (!S.settings.apiUrl) showListMsg('⚙︎ 설정에서 웹 앱 URL과 토큰을 입력하세요.', true);
  else if (!S.students.length) showListMsg('시트에 학생이 없어요. "학원생 이름"과 "목적지" 열을 확인하세요.');
  else if (bad.length) showListMsg(`주소를 찾지 못한 학생: ${bad.map((s) => s.name).join(', ')}\n시트의 목적지를 도로명주소로 고치거나 위도·경도를 직접 넣어 주세요.`, true);
  else showListMsg('');

  $('#studentList').innerHTML = list.map((s) => {
    const k = keyOf(s);
    const on = S.checked.has(k);
    const map = s.lat != null
      ? `<a class="pin" href="https://map.kakao.com/link/map/${encodeURIComponent(s.name)},${s.lat},${s.lng}" target="_blank" rel="noopener">위치</a>`
      : '';
    return `<li class="stu${on ? ' on' : ''}">
      <label><input type="checkbox" data-key="${esc(k)}"${on ? ' checked' : ''}>
        <span class="name">${esc(s.name)}</span>
        <span class="dest${s.lat == null ? ' bad' : ''}">${esc(s.dest || '목적지 없음')}${s.lat == null ? ' · 위치 못 찾음' : ''}</span>
      </label>${map}</li>`;
  }).join('');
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
  await api('save', { checked });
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
    const sel = S.students.filter((s) => S.checked.has(keyOf(s)));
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
  $('#btnAll').addEventListener('click', () => {
    S.students.filter((s) => !S.search || s.name.includes(S.search)).forEach((s) => S.checked.add(keyOf(s)));
    S.dirty = true; saveLocal(); renderStudents();
  });
  $('#btnNone').addEventListener('click', () => { S.checked.clear(); S.dirty = true; saveLocal(); renderStudents(); });
  $('#btnReload').addEventListener('click', () => loadStudents());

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
    f.apiUrl.value = st.apiUrl; f.token.value = st.token; f.app.value = st.app; f.via.value = String(st.via);
    f.academyAddr.value = st.academy ? st.academy.addr : ''; f.returnToAcademy.checked = !!st.returnToAcademy;
    academyDraft = st.academy; showAcademy(); syncNaver();
    dlg.showModal();
  };
  $('#btnSettings').addEventListener('click', open);
  f.app.addEventListener('change', syncNaver);
  f.apiUrl.addEventListener('input', () => {
    const cfg = parseSetupLink(f.apiUrl.value);
    if (!cfg) return;
    f.apiUrl.value = cfg.apiUrl;
    f.token.value = cfg.token;
    toast('설정 링크에서 URL과 토큰을 채웠어요. [저장]을 누르세요.');
  });
  f.academyAddr.addEventListener('input', () => { academyDraft = null; showAcademy(); });
  const draftApi = () => ({ apiUrl: f.apiUrl.value.trim(), token: f.token.value.trim() });
  $('#btnFindAcademy').addEventListener('click', async () => {
    const q = f.academyAddr.value.trim();
    if (!q) return;
    const prev = { ...S.settings };
    Object.assign(S.settings, draftApi());
    try {
      const { point } = await api('geocode', { q });
      if (!point) { toast('주소를 찾지 못했어요. 도로명주소로 입력해 보세요.'); return; }
      academyDraft = { addr: q, lat: point.lat, lng: point.lng };
      showAcademy();
    } catch (e) { toast(e.message, { ms: 6000 }); } finally { S.settings = prev; }
  });
  $('#btnTest').addEventListener('click', async () => {
    const prev = { ...S.settings };
    Object.assign(S.settings, draftApi());
    try { const d = await api('list'); toast(`✓ 연결 성공 — 학생 ${d.students.length}명`); } catch (e) { toast(e.message, { ms: 6000 }); } finally { S.settings = prev; }
  });
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') return;
    const changedApi = draftApi().apiUrl !== S.settings.apiUrl || draftApi().token !== S.settings.token;
    S.settings = {
      ...S.settings, ...draftApi(),
      app: f.app.value, via: Number(f.via.value),
      academy: f.academyAddr.value.trim() ? academyDraft : null,
      returnToAcademy: f.returnToAcademy.checked,
    };
    if (f.returnToAcademy.checked && !S.settings.academy) toast('학원 복귀를 쓰려면 학원 주소를 [찾기]로 확인해 주세요.');
    saveLocal();
    renderStudents();
    renderRoute();
    if (changedApi) loadStudents();
  });
}

/* ───────── 시작 ───────── */
/**
 * 설정 링크: …/driveplan/#api=<웹앱 URL>&token=<토큰>
 * '#' 뒤의 값은 서버로 전송되지 않으며, 한 번 열면 이 기기에 저장한 뒤 주소창에서 지웁니다.
 */
function parseSetupLink(text) {
  const i = String(text || '').indexOf('#');
  if (i < 0 || !text.includes('token=')) return null;
  const p = new URLSearchParams(text.slice(i + 1));
  const apiUrl = (p.get('api') || '').trim();
  const token = (p.get('token') || '').trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(apiUrl) || !token) return null;
  return { apiUrl, token };
}

function applySetupLink() {
  if (!location.hash.includes('token=')) return;
  const cfg = parseSetupLink(location.href);
  history.replaceState(null, '', location.pathname + location.search);
  if (!cfg) { toast('설정 링크 형식이 올바르지 않아요.'); return; }
  Object.assign(S.settings, cfg);
  saveLocal();
  toast('✓ 이 기기에 연결 설정을 저장했어요.');
}

/** PC에서 localhost로 열 때만: docs/config.local.js(깃에 안 올라감)가 있으면 그 값을 사용 */
async function loadLocalConfig() {
  if (!/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return;
  try {
    const cfg = (await import('./config.local.js')).default;
    if (cfg && cfg.apiUrl && cfg.token) { Object.assign(S.settings, cfg); saveLocal(); }
  } catch { /* 파일이 없으면 설정 창으로 입력 */ }
}

async function init() {
  applySetupLink();
  await loadLocalConfig();
  const d = new Date();
  $('#today').textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 (${'일월화수목금토'[d.getDay()]})`;
  bind();
  renderStudents();
  renderRoute();
  if (S.trip && remaining().length) switchTab('route');
  if (!S.settings.apiUrl) $('#btnSettings').click();
  else loadStudents({ quiet: S.students.length > 0 });
}
init();
