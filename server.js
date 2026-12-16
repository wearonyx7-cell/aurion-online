const { WebSocketServer } = require('ws');
const wss = new WebSocketServer({ port: process.env.PORT || 8080, maxPayload: 512 });
const salas = new Map(); let seq = 0;
const envia = (ws, m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
function sair(ws) {
  const s = salas.get(ws.sala); if (!s) return;
  s.delete(ws); s.forEach(o => { envia(o, { t: 'left', id: ws.id }); envia(o, { t: 'n', n: s.size }); });
  if (!s.size) salas.delete(ws.sala); ws.sala = null;
}
wss.on('connection', ws => {
  ws.id = ++seq; ws.vivo = true; ws.on('pong', () => ws.vivo = true); ws.on('error', () => {}); ws.on('close', () => sair(ws));
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m) return;
    if (m.t === 's') {
      const d = m.d;
      if (!Array.isArray(d) || d.length !== 7 || !d.slice(0, 5).every(Number.isFinite)) return;
      salas.get(ws.sala)?.forEach(o => o !== ws && envia(o, { t: 's', id: ws.id, d }));
    } else if (m.t === 'create' || m.t === 'join') {
      sair(ws);
      let r = String(m.r || '').toUpperCase();
      if (m.t === 'create') {
        do r = Array.from({ length: 5 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.random() * 32 | 0]).join(''); while (salas.has(r));
        salas.set(r, new Set());
      }
      const s = salas.get(r);
      if (!s) return envia(ws, { t: 'err', m: 'Sala não encontrada. Confira o código.' });
      if (s.size >= 8) return envia(ws, { t: 'err', m: 'Sala cheia (8/8).' });
      s.add(ws); ws.sala = r; envia(ws, { t: 'ok', r, n: s.size });
      s.forEach(o => o !== ws && envia(o, { t: 'n', n: s.size }));
    }
  });
});
setInterval(() => wss.clients.forEach(ws => { if (!ws.vivo) return ws.terminate(); ws.vivo = false; ws.ping(); }), 30000);
