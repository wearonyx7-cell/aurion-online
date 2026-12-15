const express = require('express');
const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/online' });
const rooms = new Map();
app.get('/health', (_req, res) => res.json({ ok: true, service: 'Aurion Online', rooms: rooms.size }));
app.use(express.static(__dirname, { extensions: ['html'] }));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'game.html')));

function send(ws, data) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); }
function code() { return crypto.randomBytes(3).toString('hex').slice(0,5).toUpperCase(); }
function leave(ws) {
  if (!ws.room) return;
  const room = rooms.get(ws.room);
  if (room) {
    room.delete(ws.id);
    for (const peer of room.values()) send(peer, { type: 'peer-left', id: ws.id });
    if (!room.size) rooms.delete(ws.room);
  }
  ws.room = null;
}
wss.on('connection', ws => {
  ws.id = crypto.randomUUID(); ws.room = null;
  ws.on('message', raw => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'create' || msg.type === 'join') {
      if (ws.room) leave(ws);
      let roomCode = String(msg.room || '').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6);
      if (msg.type === 'create') { do { roomCode = code(); } while (rooms.has(roomCode)); }
      if (!roomCode) { send(ws,{type:'error',message:'Código de sala inválido.'}); return; }
      let room = rooms.get(roomCode);
      if (!room && msg.type === 'join') { send(ws,{type:'error',message:'Sala não encontrada. Confira o código.'}); return; }
      if (!room) { room = new Map(); rooms.set(roomCode,room); }
      if (room.size >= 2) { send(ws,{type:'room-full'}); return; }
      ws.room = roomCode; room.set(ws.id,ws);
      send(ws,{type:'welcome',id:ws.id,room:roomCode});
      for (const [id,peer] of room) if (id !== ws.id) send(ws,{type:'peer-joined',id});
      return;
    }
    if (msg.type === 'state' && ws.room) {
      const clean = { type:'state', id:ws.id,
        x: clamp(msg.x,-500,500), y: clamp(msg.y,-10,100), z: clamp(msg.z,-500,500), yaw: clamp(msg.yaw,-100,100) };
      const room = rooms.get(ws.room); if (room) for (const [id,peer] of room) if (id !== ws.id) send(peer,clean);
    }
  });
  ws.on('close', () => leave(ws));
  ws.on('error', () => leave(ws));
});
function clamp(v,min,max){ v=Number(v); return Number.isFinite(v)?Math.max(min,Math.min(max,v)):0; }
const port = process.env.PORT || 3000;
server.listen(port, '0.0.0.0', () => console.log(`Aurion Online ouvindo na porta ${port}`));
