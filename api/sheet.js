// Vercel 서버 함수: POST /api/sheet
// 브라우저 → (여기서 토큰을 붙여서) → Apps Script 웹 앱
import { handleSheet } from '../lib/sheet-proxy.js';

export default async function handler(req, res) {
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  const r = await handleSheet({
    method: req.method,
    body,
    password: req.headers['x-app-password'],
    editPassword: req.headers['x-edit-password'],
    env: process.env,
  });
  res.setHeader('Cache-Control', 'no-store');
  res.status(r.status).json(r.json);
}
