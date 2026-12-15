const express = require('express');
const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, path: '/online' });
const rooms = new Map();
const onlineUsers = new Map();
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL?.includes('render.com') ? { rejectUnauthorized: false } : undefined });
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(48).toString('hex');
app.use((req, res, next) => { res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization'); res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS'); if (req.method === 'OPTIONS') return res.sendStatus(204); next(); });
app.use(express.json({ limit: '20kb' }));
app.use(express.static(__dirname, { extensions: ['html'] }));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'game.html')));
app.get('/health', (_req, res) => res.json({ ok: true, service: 'Aurion Online', rooms: rooms.size }));

async function initDb() {
  await pool.query(`CREATE TABLE IF NOT EXISTS players (
    id BIGSERIAL PRIMARY KEY,
    nickname VARCHAR(20) NOT NULL,
    nickname_key VARCHAR(20) NOT NULL UNIQUE,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS friendships (
    player_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    friend_id BIGINT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY(player_id, friend_id), CHECK (player_id <> friend_id)
  )`);
}
function tokenFor(player) {
  const payload = Buffer.from(JSON.stringify({ sub: String(player.id), nick: player.nickname, exp: Date.now() + 30 * 24 * 60 * 60 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, sig] = token.split('.'); if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', JWT_SECRET).update(payload).digest();
  let got; try { got = Buffer.from(sig, 'base64url'); } catch { return null; }
  if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) return null;
  try { const data = JSON.parse(Buffer.from(payload, 'base64url').toString()); return data.exp > Date.now() ? data : null; } catch { return null; }
}
function auth(req, res, next) {
  const raw = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const data = verifyToken(raw); if (!data) return res.status(401).json({ error: 'Sessão inválida. Entre novamente.' });
  req.player = data; next();
}
function hashPassword(password, salt) {
  return new Promise((resolve, reject) => crypto.scrypt(password, salt, 64, (err, key) => err ? reject(err) : resolve(key.toString('hex'))));
}
app.post('/api/register', async (req, res) => {
  try {
    const nickname = String(req.body.nickname || '').trim();
    const password = String(req.body.password || '');
    if (!/^[A-Za-z0-9_]{3,20}$/.test(nickname)) return res.status(400).json({ error: 'Nickname: use 3 a 20 letras, números ou _.' });
    if (password.length < 6 || password.length > 72) return res.status(400).json({ error: 'A senha precisa ter de 6 a 72 caracteres.' });
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = await hashPassword(password, salt);
    const result = await pool.query('INSERT INTO players(nickname,nickname_key,password_salt,password_hash) VALUES($1,$2,$3,$4) RETURNING id,nickname', [nickname, nickname.toLowerCase(), salt, passwordHash]);
    const player = result.rows[0]; res.json({ token: tokenFor(player), player: { nickname: player.nickname } });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Esse nickname já está em uso.' });
    console.error(e); res.status(500).json({ error: 'Não foi possível criar a conta.' });
  }
});
app.post('/api/login', async (req, res) => {
  try {
    const nickname = String(req.body.nickname || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const result = await pool.query('SELECT id,nickname,password_salt,password_hash FROM players WHERE nickname_key=$1', [nickname]);
    const player = result.rows[0];
    if (!player || !crypto.timingSafeEqual(Buffer.from(await hashPassword(password, player.password_salt), 'hex'), Buffer.from(player.password_hash, 'hex'))) return res.status(401).json({ error: 'Nickname ou senha incorretos.' });
    res.json({ token: tokenFor(player), player: { nickname: player.nickname } });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível entrar.' }); }
});
app.get('/api/friends', auth, async (req, res) => {
  try {
    const r = await pool.query(`SELECT p.nickname, p.id FROM friendships f JOIN players p ON p.id=f.friend_id WHERE f.player_id=$1 ORDER BY p.nickname`, [req.player.sub]);
    res.json({ friends: r.rows.map(p => ({ nickname: p.nickname, online: onlineUsers.has(String(p.id)) })) });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Erro ao carregar amigos.' }); }
});
app.post('/api/friends', auth, async (req, res) => {
  try {
    const nickname = String(req.body.nickname || '').trim().toLowerCase();
    const found = await pool.query('SELECT id,nickname FROM players WHERE nickname_key=$1', [nickname]);
    if (!found.rowCount) return res.status(404).json({ error: 'Jogador não encontrado.' });
    const friend = found.rows[0]; if (String(friend.id) === String(req.player.sub)) return res.status(400).json({ error: 'Você não pode adicionar a si mesmo.' });
    await pool.query('INSERT INTO friendships(player_id,friend_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [req.player.sub, friend.id]);
    await pool.query('INSERT INTO friendships(player_id,friend_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [friend.id, req.player.sub]);
    res.json({ ok: true, nickname: friend.nickname, online: onlineUsers.has(String(friend.id)) });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível adicionar o amigo.' }); }
});
app.delete('/api/friends/:nickname', auth, async (req, res) => {
  try {
    const r = await pool.query('SELECT id FROM players WHERE nickname_key=$1', [String(req.params.nickname).toLowerCase()]);
    if (r.rowCount) await pool.query('DELETE FROM friendships WHERE (player_id=$1 AND friend_id=$2) OR (player_id=$2 AND friend_id=$1)', [req.player.sub, r.rows[0].id]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Não foi possível remover o amigo.' }); }
});

function send(ws, data) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); }
function code() { return crypto.randomBytes(3).toString('hex').slice(0,5).toUpperCase(); }
function leaveRoom(ws) {
  if (ws.room) {
    const room = rooms.get(ws.room);
    if (room) { room.delete(ws.id); for (const peer of room.values()) send(peer, { type: 'peer-left', id: ws.id }); if (!room.size) rooms.delete(ws.room); }
    ws.room = null;
    if (ws.playerId) broadcastPresence();
  }
}
function onlinePlayerList() {
  const players = [];
  for (const [id, sockets] of onlineUsers) {
    const active = [...sockets].find(s => s.readyState === WebSocket.OPEN);
    if (active) players.push({ id, nickname: active.playerNick || 'Jogador', inRoom: [...sockets].some(s => !!s.room) });
  }
  return players.sort((a, b) => a.nickname.localeCompare(b.nickname));
}
function broadcastPresence() {
  const payload = { type: 'online-list', players: onlinePlayerList() };
  for (const sockets of onlineUsers.values()) for (const peer of sockets) send(peer, payload);
}
function disconnect(ws) {
  leaveRoom(ws);
  if (ws.playerId) {
    const sockets = onlineUsers.get(ws.playerId);
    if (sockets) { sockets.delete(ws); if (!sockets.size) onlineUsers.delete(ws.playerId); }
    broadcastPresence();
  }
}
wss.on('connection', (ws, player) => {
  ws.id = crypto.randomUUID(); ws.room = null; ws.playerId = String(player.sub); ws.playerNick = String(player.nick || 'Jogador').slice(0,20);
  if (!onlineUsers.has(ws.playerId)) onlineUsers.set(ws.playerId, new Set());
  onlineUsers.get(ws.playerId).add(ws);
  send(ws, { type: 'account-ready', nickname: player.nick });
  broadcastPresence();
  ws.on('message', raw => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'presence' || msg.type === 'get-online') { send(ws, { type: 'online-list', players: onlinePlayerList() }); return; }
    if (msg.type === 'create' || msg.type === 'join') {
      if (ws.room) leaveRoom(ws);
      let roomCode = String(msg.room || '').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6);
      if (msg.type === 'create') { do { roomCode = code(); } while (rooms.has(roomCode)); }
      if (!roomCode) { send(ws,{type:'error',message:'Código de sala inválido.'}); return; }
      let room = rooms.get(roomCode);
      if (!room && msg.type === 'join') { send(ws,{type:'error',message:'Sala não encontrada. Confira o código.'}); return; }
      if (!room) { room = new Map(); rooms.set(roomCode,room); }
      if (room.size >= 2) { send(ws,{type:'room-full'}); return; }
      ws.room = roomCode; room.set(ws.id,ws);
      broadcastPresence();
      send(ws,{type:'welcome',id:ws.id,room:roomCode});
      for (const [id,peer] of room) if (id !== ws.id) send(peer,{type:'peer-joined',id});
      return;
    }
    if (msg.type === 'state' && ws.room) {
      const clean = { type:'state', id:ws.id, x: clamp(msg.x,-500,500), y: clamp(msg.y,-10,100), z: clamp(msg.z,-500,500), yaw: clamp(msg.yaw,-100,100) };
      const room = rooms.get(ws.room); if (room) for (const [id,peer] of room) if (id !== ws.id) send(peer,clean);
    }
  });
  ws.on('close', () => disconnect(ws)); ws.on('error', () => disconnect(ws));
});
server.on('upgrade', (req, socket, head) => {
  if (req.url?.split('?')[0] !== '/online') return socket.destroy();
  const url = new URL(req.url, 'http://localhost');
  const player = verifyToken(url.searchParams.get('token'));
  if (!player) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, player));
});
function clamp(v,min,max){ v=Number(v); return Number.isFinite(v)?Math.max(min,Math.min(max,v)):0; }
const port = process.env.PORT || 3000;
initDb().then(() => server.listen(port, '0.0.0.0', () => console.log(`Aurion Online ouvindo na porta ${port}`))).catch(err => { console.error('Falha ao iniciar banco:', err); process.exit(1); });
