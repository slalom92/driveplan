import { defineConfig, loadEnv } from 'vite';
import { handleSheet } from './lib/sheet-proxy.js';

// npm run dev / npm run preview 에서도 /api/sheet 가 동작하도록 같은 중계 로직을 붙임
function localApi(env) {
  const middleware = async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = null;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* 잘못된 본문 */ }
    const r = await handleSheet({ method: req.method, body, password: req.headers['x-app-password'], editPassword: req.headers['x-edit-password'], env });
    res.statusCode = r.status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(r.json));
  };
  return {
    name: 'local-api-sheet',
    configureServer(server) { server.middlewares.use('/api/sheet', middleware); },
    configurePreviewServer(server) { server.middlewares.use('/api/sheet', middleware); },
  };
}

export default defineConfig(({ mode }) => {
  // 세 번째 인자 '' = VITE_ 접두사가 없는 변수도 읽음 (서버 쪽에서만 사용, 화면 코드에는 들어가지 않음)
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [localApi(env)],
    build: { outDir: 'dist' },
  };
});
