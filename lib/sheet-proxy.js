// Apps Script 중계 로직 — Vercel 서버 함수(api/sheet.js)와 로컬 개발 서버(vite.config.js)가 함께 사용
import { timingSafeEqual } from 'node:crypto';

const ACTIONS = new Set(['list', 'save', 'geocode', 'matrix', 'updateDest', 'addStudent', 'deleteStudent', 'search', 'renameStudent']);
const MAX_BODY = 100_000;

function sameText(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * @param {{ method: string, body: any, password?: string, env?: Record<string,string|undefined>, fetchImpl?: typeof fetch }} req
 * @returns {Promise<{ status: number, json: object }>}
 */
export async function handleSheet({ method, body, password, env = process.env, fetchImpl = fetch }) {
  if (method !== 'POST') return { status: 405, json: { ok: false, error: 'POST 요청만 받습니다.' } };

  const url = (env.APPS_SCRIPT_URL || '').trim();
  const token = (env.API_TOKEN || '').trim();
  if (!url || !token) {
    const missing = [!url && 'APPS_SCRIPT_URL', !token && 'API_TOKEN'].filter(Boolean).join(', ');
    const where = env.VERCEL
      ? `Vercel › Settings › Environment Variables에 추가하고 Redeploy 하세요. (현재 환경: ${env.VERCEL_ENV || '알 수 없음'})`
      : '프로젝트 폴더의 .env.local에 넣고 npm run dev를 다시 시작하세요.';
    // 진단용: 값은 절대 보여주지 않고, 비슷한 '이름'만 알려줌 (오타·공백 확인)
    const similar = Object.keys(env)
      .filter((k) => /apps|script|token|password|url/i.test(k) && !/^(VERCEL|NEXT|NODE|npm_|AWS|LAMBDA)/i.test(k))
      .map((k) => JSON.stringify(k));
    const hint = similar.length ? ` 서버에 있는 비슷한 이름: ${similar.join(', ')}` : ' 서버에 관련 변수가 하나도 없어요.';
    const host = env.VERCEL_PROJECT_PRODUCTION_URL ? ` (프로젝트: ${env.VERCEL_PROJECT_PRODUCTION_URL})` : '';
    return { status: 500, json: { ok: false, error: `서버 환경변수 ${missing}이(가) 없어요. ${where}${host}${hint}` } };
  }

  // (선택) APP_PASSWORD를 설정하면 비밀번호가 맞아야만 통과
  if (env.APP_PASSWORD && !sameText(password || '', env.APP_PASSWORD)) {
    return { status: 401, json: { ok: false, needPassword: true, error: '비밀번호가 필요해요.' } };
  }

  if (!body || typeof body !== 'object' || !ACTIONS.has(body.action)) {
    return { status: 400, json: { ok: false, error: '잘못된 요청이에요.' } };
  }

  const payload = JSON.stringify({ ...body, token });
  if (payload.length > MAX_BODY) return { status: 413, json: { ok: false, error: '요청이 너무 커요.' } };

  let res;
  try {
    // Apps Script는 302로 결과 주소를 돌려주므로 리디렉션을 따라감
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=utf-8' },
      body: payload,
      redirect: 'follow',
      signal: AbortSignal.timeout(55_000),
    });
  } catch (e) {
    return { status: 504, json: { ok: false, error: `Apps Script에 연결하지 못했어요: ${e.message}` } };
  }

  const text = await res.text();
  try {
    return { status: 200, json: JSON.parse(text) };
  } catch {
    return {
      status: 502,
      json: { ok: false, error: `Apps Script 응답을 읽지 못했어요 (HTTP ${res.status}). 웹 앱 URL과 배포 설정(액세스: 모든 사용자)을 확인하세요.` },
    };
  }
}
