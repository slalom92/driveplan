// route.js — 경로 계산 (화면과 무관한 순수 함수)

const R = 6371000;
const toRad = (d) => (d * Math.PI) / 180;

/** 두 좌표 사이 직선거리(m) */
export function haversine(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** 직선거리로 주행시간(초) 추정: 도로 굴곡 1.35배, 동네 평균 22km/h */
export function estimateSeconds(a, b) {
  return (haversine(a, b) * 1.35) / (22 / 3.6);
}

/** 도로 기준 표(road)가 있으면 쓰고, 빈 칸은 직선거리 추정으로 채움 */
export function buildMatrix(points, road) {
  return points.map((p, i) =>
    points.map((q, j) => {
      if (i === j) return 0;
      const v = road && road[i] ? road[i][j] : null;
      return typeof v === 'number' && Number.isFinite(v) ? v : estimateSeconds(p, q);
    })
  );
}

export function pathCost(M, path) {
  let c = 0;
  for (let i = 1; i < path.length; i++) c += M[path[i - 1]][path[i]];
  return c;
}

/**
 * start에서 출발해 stops를 모두 들르는 가장 짧은 순서.
 * end가 있으면 마지막에 end로 이동(예: 학원 복귀)하는 비용까지 포함해 계산.
 * 13곳 이하는 정확한 해(Held-Karp), 그 이상은 휴리스틱(최근접 + 2-opt + Or-opt).
 *
 * cap(선택): 차량 정원 제약 { load0: 출발 때 타고 있는 인원, delta: {지점번호: 인원 변화(+태움 −내림)}, max: 정원 }
 *   → 어느 시점에도 탑승 인원이 정원을 넘지 않는 순서만 고름. 그런 순서가 없으면 null.
 */
export function solveOrder(M, stops, start = 0, end = null, cap = null) {
  if (cap && !(cap.max > 0)) cap = null;
  if (stops.length <= 1) {
    if (cap && maxLoad(stops, cap) > cap.max) return null;
    return stops.slice();
  }
  if (stops.length <= 13) return heldKarp(M, stops, start, end, cap);
  return heuristic(M, stops, start, end, cap);
}

/** 이 순서로 돌 때 가장 많이 타고 있는 인원 */
export function maxLoad(order, cap) {
  let load = cap.load0;
  let peak = load;
  for (const i of order) { load += cap.delta[i] || 0; peak = Math.max(peak, load); }
  return peak;
}

function heldKarp(M, S, start, end, cap) {
  const k = S.length;
  const FULL = (1 << k) - 1;
  const dp = new Float64Array((FULL + 1) * k).fill(Infinity);
  const par = new Int8Array((FULL + 1) * k).fill(-1);

  // 방문한 집합(mask)만 알면 그때의 탑승 인원이 정해짐 → 정원을 넘는 집합은 막음
  let ok = null;
  if (cap) {
    if (cap.load0 > cap.max) return null;
    const load = new Int16Array(FULL + 1);
    ok = new Uint8Array(FULL + 1);
    load[0] = cap.load0;
    ok[0] = 1;
    for (let mask = 1; mask <= FULL; mask++) {
      const low = mask & -mask;
      const j = 31 - Math.clz32(low);
      load[mask] = load[mask ^ low] + (cap.delta[S[j]] || 0);
      ok[mask] = load[mask] <= cap.max ? 1 : 0;
    }
  }

  for (let j = 0; j < k; j++) if (!ok || ok[1 << j]) dp[(1 << j) * k + j] = M[start][S[j]];

  for (let mask = 1; mask <= FULL; mask++) {
    for (let j = 0; j < k; j++) {
      if (!(mask & (1 << j))) continue;
      const cur = dp[mask * k + j];
      if (cur === Infinity) continue;
      for (let n = 0; n < k; n++) {
        if (mask & (1 << n)) continue;
        const nm = mask | (1 << n);
        if (ok && !ok[nm]) continue;
        const v = cur + M[S[j]][S[n]];
        if (v < dp[nm * k + n]) {
          dp[nm * k + n] = v;
          par[nm * k + n] = j;
        }
      }
    }
  }

  let best = Infinity;
  let last = -1;
  for (let j = 0; j < k; j++) {
    const v = dp[FULL * k + j] + (end != null ? M[S[j]][end] : 0);
    if (v < best) { best = v; last = j; }
  }
  if (last < 0) return null;
  const order = [];
  let mask = FULL;
  let j = last;
  while (j !== -1) {
    order.push(S[j]);
    const pj = par[mask * k + j];
    mask &= ~(1 << j);
    j = pj;
  }
  return order.reverse();
}

function heuristic(M, S, start, end, cap) {
  const tail = end != null ? [end] : [];
  // 정원을 넘는 순서는 큰 벌점을 줘서 피함
  const over = (ord) => (cap ? Math.max(0, maxLoad(ord, cap) - cap.max) : 0);
  const cost = (ord) => pathCost(M, [start, ...ord, ...tail]) + over(ord) * 1e7;
  const firsts = S.slice().sort((a, b) => M[start][a] - M[start][b]).slice(0, Math.min(S.length, 8));
  let best = null;
  let bestC = Infinity;
  for (const f of firsts) {
    const ord = improve(nearestNeighbor(M, S, f), cost);
    const c = cost(ord);
    if (c < bestC) { bestC = c; best = ord; }
  }
  return cap && over(best) > 0 ? null : best;
}

function nearestNeighbor(M, S, first) {
  const left = new Set(S);
  left.delete(first);
  const ord = [first];
  let cur = first;
  while (left.size) {
    let nb = null;
    let nd = Infinity;
    for (const s of left) if (M[cur][s] < nd) { nd = M[cur][s]; nb = s; }
    ord.push(nb);
    left.delete(nb);
    cur = nb;
  }
  return ord;
}

function improve(start, cost) {
  let cur = start.slice();
  let cc = cost(cur);
  let improved = true;
  let guard = 0;
  while (improved && guard++ < 50) {
    improved = false;
    // 2-opt: 구간 뒤집기 (일방통행 등 비대칭이라 전체 비용을 다시 계산)
    for (let i = 0; i < cur.length - 1; i++) {
      for (let j = i + 1; j < cur.length; j++) {
        const cand = cur.slice(0, i).concat(cur.slice(i, j + 1).reverse(), cur.slice(j + 1));
        const c = cost(cand);
        if (c < cc - 1e-9) { cur = cand; cc = c; improved = true; }
      }
    }
    // Or-opt: 1~3곳 묶음을 다른 자리로 옮기기
    for (let len = 1; len <= 3; len++) {
      for (let i = 0; i + len <= cur.length; i++) {
        const seg = cur.slice(i, i + len);
        const rest = cur.slice(0, i).concat(cur.slice(i + len));
        for (let p = 0; p <= rest.length; p++) {
          if (p === i) continue;
          const cand = rest.slice(0, p).concat(seg, rest.slice(p));
          const c = cost(cand);
          if (c < cc - 1e-9) { cur = cand; cc = c; improved = true; break; }
        }
      }
    }
  }
  return cur;
}

/**
 * 같은 위치(형제, 같은 건물)는 한 정차지로 합침
 * 학생에 kind('up' 태움 / 'down' 내림)가 있으면 정차지마다 people과 delta(인원 변화)도 만듦
 */
export function groupStops(students) {
  const map = new Map();
  for (const s of students) {
    const key = `${s.lat.toFixed(5)},${s.lng.toFixed(5)}`;
    if (!map.has(key)) map.set(key, { id: key, lat: s.lat, lng: s.lng, dest: s.dest, names: [], people: [], delta: 0 });
    const g = map.get(key);
    g.names.push(s.name);
    if (s.kind) {
      g.people.push({ name: s.name, kind: s.kind });
      g.delta += s.kind === 'up' ? 1 : -1;
    }
  }
  return [...map.values()];
}

/** 순서대로 legSize곳씩 자르기 (네이버지도: 경유지 5 + 목적지 1 = 6) */
export function chunkLegs(seq, legSize) {
  const size = Math.max(1, legSize);
  const legs = [];
  for (let i = 0; i < seq.length; i += size) legs.push(seq.slice(i, i + size));
  return legs;
}

const enc = encodeURIComponent;
const qs = (o) => Object.entries(o).map(([k, v]) => `${k}=${enc(v)}`).join('&');
const fix = (n) => Number(n).toFixed(7);

/** 네이버지도 길안내 URL. stops의 마지막이 목적지, 앞의 최대 5곳이 경유지. 출발지 생략 = 현재 위치 */
export function naverNavUrl(stops, appname) {
  if (!stops.length || stops.length > 6) throw new Error('네이버지도는 경유지 5곳 + 목적지 1곳까지입니다.');
  const dest = stops[stops.length - 1];
  const params = { dlat: fix(dest.lat), dlng: fix(dest.lng), dname: dest.label };
  stops.slice(0, -1).forEach((s, i) => {
    params[`v${i + 1}lat`] = fix(s.lat);
    params[`v${i + 1}lng`] = fix(s.lng);
    params[`v${i + 1}name`] = s.label;
  });
  params.appname = appname;
  return `nmap://navigation?${qs(params)}`;
}

/** 티맵: 목적지 1곳 */
export function tmapUrl(stop) {
  return `tmap://route?${qs({ goalname: stop.label, goalx: fix(stop.lng), goaly: fix(stop.lat) })}`;
}

/** 카카오맵: 목적지 1곳, 자동차 길찾기 */
export function kakaoMapUrl(stop) {
  return `kakaomap://route?ep=${fix(stop.lat)},${fix(stop.lng)}&by=CAR`;
}

export const APPS = {
  naver: {
    label: '네이버지도',
    maxStops: 6,
    androidPackage: 'com.nhn.android.nmap',
    iosStore: 'https://apps.apple.com/kr/app/id311867728',
  },
  tmap: {
    label: '티맵',
    maxStops: 1,
    androidPackage: 'com.skt.tmap.ku',
    iosStore: 'https://apps.apple.com/kr/app/id431589174',
  },
  kakaomap: {
    label: '카카오맵',
    maxStops: 1,
    androidPackage: 'net.daum.android.map',
    iosStore: 'https://apps.apple.com/kr/app/id304608425',
  },
};

export function navUrl(app, stops, appname) {
  if (app === 'naver') return naverNavUrl(stops, appname);
  if (app === 'tmap') return tmapUrl(stops[stops.length - 1]);
  return kakaoMapUrl(stops[stops.length - 1]);
}

/** 안드로이드 크롬용 intent 주소 (앱이 없으면 플레이스토어로 이동) */
export function androidIntent(schemeUrl, pkg) {
  const i = schemeUrl.indexOf('://');
  const scheme = schemeUrl.slice(0, i);
  const rest = schemeUrl.slice(i + 3);
  return `intent://${rest}#Intent;scheme=${scheme};action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;package=${pkg};end`;
}

export { heuristic as _heuristic }; // 테스트용
