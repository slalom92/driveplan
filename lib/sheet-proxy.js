// Apps Script 중계 로직 — Vercel 서버 함수(api/sheet.js)와 로컬 개발 서버(vite.config.js)가 함께 사용
import { timingSafeEqual } from 'node:crypto';

const ACTIONS = new Set(['list', 'save', 'geocode', 'matrix', 'updateDest', 'addStudent', 'deleteStudent', 'search', 'renameStudent']);
/** 학생 정보를 바꾸는 요청: 이름·등하원지 주소 수정, 삭제, 학생 등록 → 관리자 비밀번호(APP_PASSWORD) 필요 */
export const EDIT_ACTIONS = new Set(['updateDest', 'addStudent', 'deleteStudent', 'renameStudent']);
const MAX_BODY = 100_000;

function sameText(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * 비밀번호
 *  - 앱 들어갈 때: VIEW_PASSWORD (없으면 APP_PASSWORD) — 처음 한 번 묻고 기기에 기억
 *  - 학생 정보를 바꿀 때: APP_PASSWORD를 한 번 더 (10분 기억, 기기에 저장 안 함)
 * @param {{ method: string, body: any, password?: string, editPassword?: string, env?: Record<string,string|undefined>, fetchImpl?: typeof fetch }} req
 * @returns {Promise<{ status: number, json: object }>}
 */
export async function handleSheet({ method, body, password, editPassword, env = process.env, fetchImpl = fetch }) {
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

  // 앱 전체 잠금: VIEW_PASSWORD, 따로 없으면 APP_PASSWORD
  const viewPw = (env.VIEW_PASSWORD || env.APP_PASSWORD || '').trim();
  if (viewPw && !sameText(password || '', viewPw)) {
    return { status: 401, json: { ok: false, needPassword: true, scope: 'view', error: '비밀번호가 필요해요.' } };
  }

  if (!body || typeof body !== 'object' || !ACTIONS.has(body.action)) {
    return { status: 400, json: { ok: false, error: '잘못된 요청이에요.' } };
  }

  // APP_PASSWORD: 학생 정보 수정·삭제·등록만 잠금
  const editPw = (env.APP_PASSWORD || '').trim();
  if (EDIT_ACTIONS.has(body.action) && editPw && !sameText(editPassword || '', editPw)) {
    return { status: 401, json: { ok: false, needPassword: true, scope: 'edit', error: editPassword ? '비밀번호가 틀렸어요.' : '학생 정보를 바꾸려면 비밀번호가 필요해요.' } };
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
