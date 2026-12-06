import assert from 'node:assert/strict';
import { buildMatrix, solveOrder, pathCost, chunkLegs, groupStops, naverNavUrl, androidIntent, haversine } from '../src/route.js';

let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pts = (n) => Array.from({ length: n }, () => ({ lat: 37.5 + rnd() * 0.05, lng: 127.0 + rnd() * 0.06 }));
function brute(M, S, start, end) {
  let best = Infinity, bo = null;
  const perm = (a, l) => { if (l === a.length) { const c = pathCost(M, [start, ...a, ...(end != null ? [end] : [])]); if (c < best) { best = c; bo = a.slice(); } return; }
    for (let i = l; i < a.length; i++) { [a[l], a[i]] = [a[i], a[l]]; perm(a, l + 1); [a[l], a[i]] = [a[i], a[l]]; } };
  perm(S.slice(), 0); return best;
}
// 1) 정확해 검증 (비대칭 행렬 포함)
for (let t = 0; t < 30; t++) {
  const n = 2 + (t % 7); const P = pts(n + 2);
  const M = buildMatrix(P, null).map((r) => r.map((v) => v * (0.8 + rnd() * 0.4)));
  const S = Array.from({ length: n }, (_, i) => i + 1);
  const end = t % 2 ? n + 1 : null;
  const ord = solveOrder(M, S, 0, end);
  assert.equal(new Set(ord).size, n);
  const c = pathCost(M, [0, ...ord, ...(end != null ? [end] : [])]);
  assert.ok(Math.abs(c - brute(M, S, 0, end)) < 1e-6, 'not optimal t=' + t);
}
console.log('정확해 검증 30건 통과');
// 2) 휴리스틱 품질 & 속도
{ const P = pts(14); const M = buildMatrix(P, null); const S = Array.from({ length: 13 }, (_, i) => i + 1);
  const exact = pathCost(M, [0, ...solveOrder(M, S)]);
  // 휴리스틱 직접 품질 비교: 14곳으로 강제
  const P2 = pts(15); const M2 = buildMatrix(P2, null); const S2 = Array.from({ length: 14 }, (_, i) => i + 1);
  let t0 = performance.now(); const h = solveOrder(M2, S2); const th = performance.now() - t0;
  console.log('13곳 정확해 비용', exact.toFixed(0), '/ 14곳 휴리스틱', th.toFixed(0) + 'ms', 'len', h.length); }
{ const P = pts(31); const M = buildMatrix(P, null); const S = Array.from({ length: 30 }, (_, i) => i + 1);
  const t0 = performance.now(); const o = solveOrder(M, S); console.log('30곳 휴리스틱', (performance.now() - t0).toFixed(0) + 'ms', new Set(o).size); }
{ const P = pts(14); const M = buildMatrix(P, null); const S = Array.from({ length: 13 }, (_, i) => i + 1);
  const t0 = performance.now(); solveOrder(M, S); console.log('13곳 정확해', (performance.now() - t0).toFixed(0) + 'ms'); }
// 휴리스틱 vs 정확해
{ const { _heuristic } = await import('../src/route.js'); let worst = 0;
  for (let t = 0; t < 40; t++) { const P = pts(13); const M = buildMatrix(P, null); const S = Array.from({ length: 12 }, (_, i) => i + 1);
    const end = t % 2 ? null : 12; const S2 = end ? S.slice(0, 11) : S; const tail = end ? [end] : [];
    const ex = pathCost(M, [0, ...solveOrder(M, S2, 0, end), ...tail]); const he = pathCost(M, [0, ..._heuristic(M, S2, 0, end), ...tail]);
    worst = Math.max(worst, he / ex - 1); }
  console.log('휴리스틱 최대 오차 ' + (worst * 100).toFixed(2) + '%'); }
// 3) 구간 나누기 / 그룹 / URL
assert.deepEqual(chunkLegs([1,2,3,4,5,6,7,8,9,10,11,12,13], 6).map((l) => l.length), [6, 6, 1]);
const g = groupStops([{ name: '민수', dest: 'A', lat: 37.1, lng: 127.1 }, { name: '민지', dest: 'A', lat: 37.100001, lng: 127.100001 }, { name: '지아', dest: 'B', lat: 37.2, lng: 127.2 }]);
assert.equal(g.length, 2); assert.deepEqual(g[0].names, ['민수', '민지']);
const u = naverNavUrl([{ lat: 37.1, lng: 127.1, label: '1. 민수 외 1' }, { lat: 37.2, lng: 127.2, label: '2. 지아' }], 'example.github.io');
console.log(u); console.log(androidIntent(u, 'com.nhn.android.nmap'));
assert.throws(() => naverNavUrl(Array(7).fill({ lat: 1, lng: 1, label: 'x' }), 'a'));
console.log('haversine 서울시청-강남역 km', (haversine({ lat: 37.5665, lng: 126.978 }, { lat: 37.4979, lng: 127.0276 }) / 1000).toFixed(2));
console.log('모든 테스트 통과');

// ───── 승차·하차가 섞인 경로 + 차량 정원 ─────
{
  const { solveOrder: solve, maxLoad, _heuristic } = await import('../src/route.js');
  function bruteCap(M, S, start, end, cap) {
    let best = Infinity;
    const perm = (a, l) => {
      if (l === a.length) {
        if (maxLoad(a, cap) > cap.max) return;
        const c = pathCost(M, [start, ...a, ...(end != null ? [end] : [])]);
        if (c < best) best = c;
        return;
      }
      for (let i = l; i < a.length; i++) { [a[l], a[i]] = [a[i], a[l]]; perm(a, l + 1); [a[l], a[i]] = [a[i], a[l]]; }
    };
    perm(S.slice(), 0);
    return best;
  }
  let feasibleCases = 0;
  for (let t = 0; t < 60; t++) {
    const n = 3 + (t % 5);
    const P = pts(n + 2);
    const M = buildMatrix(P, null);
    const S = Array.from({ length: n }, (_, i) => i + 1);
    const delta = {};
    let drops = 0;
    S.forEach((i) => { const d = rnd() < 0.5 ? -1 : 1; delta[i] = d; if (d < 0) drops++; });
    const cap = { load0: drops, delta, max: drops + (t % 3) };   // 여유 좌석 0~2
    const ord = solve(M, S, 0, n + 1, cap);
    const best = bruteCap(M, S, 0, n + 1, cap);
    if (best === Infinity) { assert.equal(ord, null); continue; }
    feasibleCases++;
    assert.ok(maxLoad(ord, cap) <= cap.max, '정원 초과');
    assert.ok(Math.abs(pathCost(M, [0, ...ord, n + 1]) - best) < 1e-6, '정원 포함 최적 아님 t=' + t);
  }
  // 정원이 넉넉하면 제약 없는 해와 같아야 함
  { const P = pts(8); const M = buildMatrix(P, null); const S = [1, 2, 3, 4, 5, 6];
    const a = solve(M, S, 0, 7); const b = solve(M, S, 0, 7, { load0: 3, delta: { 1: -1, 2: -1, 3: -1, 4: 1, 5: 1, 6: 1 }, max: 99 });
    assert.equal(pathCost(M, [0, ...a, 7]), pathCost(M, [0, ...b, 7])); }
  // 출발할 때부터 정원 초과 → null
  assert.equal(solve(buildMatrix(pts(3), null), [1], 0, 2, { load0: 5, delta: { 1: -1 }, max: 4 }), null);
  // 14곳 이상(휴리스틱)에서도 정원을 지킴: 내릴 7명 태우고 출발, 정원 8 → 태울 7명을 먼저 태우면 안 됨
  { const P = pts(16); const M = buildMatrix(P, null); const S = Array.from({ length: 14 }, (_, i) => i + 1);
    const delta = {}; S.forEach((i) => { delta[i] = i <= 7 ? -1 : 1; });
    const cap = { load0: 7, delta, max: 8 };
    const ord = solve(M, S, 0, 15, cap);
    assert.ok(ord && maxLoad(ord, cap) <= 8, '휴리스틱 정원 위반');
    console.log('14곳 휴리스틱 최대 탑승', maxLoad(ord, cap), '/ 정원 8'); }
  console.log(`정원 제약 검증 통과 (가능한 경우 ${feasibleCases}건 최적, 불가능한 경우 null)`);
}
