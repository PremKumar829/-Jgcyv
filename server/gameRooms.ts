import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  GameId,
  LeaderboardEntry,
  LobbySnapshot,
  RoomActionEvent,
  RoomChatMessage,
  RoomPlayer,
  RoomSummary,
  VoiceParticipant,
} from '../src/gameTypes.ts';
import { rewardMatchCompletion } from './featuresStore.ts';

interface InternalRoom extends RoomSummary {
  seq: number;
  history: RoomActionEvent[];
  chat: RoomChatMessage[];
  voicePeers: Map<string, VoiceParticipant>;
  spectators: Set<string>;
  locked: boolean;
  recordedWinner: boolean;
}

interface ClientSession {
  ws: WebSocket;
  playerId: string;
  playerName: string;
  telegramId?: string;
  username?: string;
  photoUrl?: string;
  roomId: string | null;
}

export interface PlayerRecord {
  playerId: string;
  name: string;
  telegramId?: string;
  username?: string;
  photoUrl?: string;
  wins: number;
  games: number;
  points: number;
  favoriteGame?: GameId;
  lastSeenAt: number;
  banned?: boolean;
  banReason?: string;
}

export interface AuditLogEntry {
  id: string;
  at: string;
  actor: string;
  action: string;
  details: string;
}

export interface GameStateSnapshot {
  leaderboard: LeaderboardEntry[];
  players: PlayerRecord[];
  bannedIds: Array<{ id: string; reason: string; at: string }>;
  config: {
    disabledGames: GameId[];
    announcement: string | null;
    chatEnabled: boolean;
  };
  auditLog: AuditLogEntry[];
  rooms: RoomSummary[];
}

const VALID_GAMES = new Set<GameId>(['ludo', 'carrom', 'snakes', 'connect4', 'tictactoe', 'reaction', 'quiz']);
const PARTY_VOICE_ROOM_ID = 'VOICE-PARTY-LOBBY';
const partyVoicePeers = new Map<string, VoiceParticipant>();
const ALLOWED_REACTIONS = new Set(['😂', '🔥', '👏', '😎', 'GG', '❤️', '😮', '🏆']);
const MAX_ROOMS = 80;
const MAX_HISTORY_PER_ROOM = 200;
const MAX_CHAT_PER_ROOM = 40;
const MAX_LEADERBOARD = 50;
const MAX_PLAYERS = 500;
const MAX_AUDIT = 120;

const rooms = new Map<string, InternalRoom>();
const clients = new Map<WebSocket, ClientSession>();
const leaderboard = new Map<string, LeaderboardEntry>();
const playerRegistry = new Map<string, PlayerRecord>();
const bannedIds = new Map<string, { reason: string; at: string }>();
const disabledGames = new Set<GameId>();
const auditLog: AuditLogEntry[] = [];
let announcement: string | null = null;
let chatEnabled = true;

export function appendAuditLog(actor: string, action: string, details: string) {
  auditLog.unshift({
    id: `AUD-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    at: new Date().toISOString(),
    actor: actor.slice(0, 64),
    action: action.slice(0, 48),
    details: details.slice(0, 220),
  });
  if (auditLog.length > MAX_AUDIT) {
    auditLog.pop();
  }
}

function isBannedSession(playerId: string, telegramId?: string): { banned: boolean; reason?: string } {
  const byId = bannedIds.get(playerId);
  if (byId) return { banned: true, reason: byId.reason };
  if (telegramId) {
    const byTg = bannedIds.get(telegramId) || bannedIds.get(`TG-${telegramId}`);
    if (byTg) return { banned: true, reason: byTg.reason };
  }
  return { banned: false };
}

function touchPlayerRecord(session: ClientSession) {
  if (!session.playerId || session.playerId.startsWith('BOT-')) return;
  const existing = playerRegistry.get(session.playerId);
  if (!existing && playerRegistry.size >= MAX_PLAYERS) {
    const oldest = playerRegistry.keys().next().value;
    if (oldest) playerRegistry.delete(oldest);
  }
  const lb = leaderboard.get(session.playerId);
  const banInfo = isBannedSession(session.playerId, session.telegramId);
  playerRegistry.set(session.playerId, {
    playerId: session.playerId,
    name: session.playerName,
    telegramId: session.telegramId ?? existing?.telegramId,
    username: session.username ?? existing?.username,
    photoUrl: session.photoUrl ?? existing?.photoUrl,
    wins: lb?.wins ?? existing?.wins ?? 0,
    games: lb?.games ?? existing?.games ?? 0,
    points: lb?.points ?? existing?.points ?? 0,
    favoriteGame: lb?.favoriteGame ?? existing?.favoriteGame,
    lastSeenAt: Date.now(),
    banned: banInfo.banned,
    banReason: banInfo.reason,
  });
}

function cleanName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.replace(/[^\w\s-]/g, '').trim().slice(0, 22);
  return trimmed.length >= 2 ? trimmed : fallback;
}

function cleanId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, 48);
  return /^[a-zA-Z0-9_-]+$/.test(trimmed) ? trimmed : '';
}

function cleanTelegramId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 24);
  return /^\d+$/.test(trimmed) ? trimmed : undefined;
}

function cleanUsername(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.replace(/^@/, '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 32);
  return trimmed.length >= 2 ? trimmed : undefined;
}

function cleanPhotoUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 512);
  if (/^\/api\/telegram\/avatar\/\d+$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return trimmed;
  } catch {
    return undefined;
  }
  return undefined;
}

function applyIdentityPatch(session: ClientSession, data: Record<string, unknown>) {
  const nextId = cleanId(data.playerId);
  if (nextId) session.playerId = nextId;
  if (data.playerName !== undefined) {
    session.playerName = cleanName(data.playerName, session.playerName);
  }
  if (data.telegramId !== undefined) {
    session.telegramId = cleanTelegramId(data.telegramId) ?? session.telegramId;
  }
  if (data.username !== undefined) {
    session.username = cleanUsername(data.username) ?? session.username;
  }
  if (data.photoUrl !== undefined) {
    session.photoUrl = cleanPhotoUrl(data.photoUrl) ?? session.photoUrl;
  }
}

function randomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[crypto.randomInt(0, chars.length)];
  }
  return out;
}

function toRoomSummary(room: InternalRoom): RoomSummary {
  return {
    id: room.id,
    code: room.code,
    game: room.game,
    hostId: room.hostId,
    hostName: room.hostName,
    isPrivate: room.isPrivate,
    locked: Boolean(room.locked),
    spectatorCount: room.spectators.size,
    maxPlayers: room.maxPlayers,
    status: room.status,
    players: room.players.map((p) => ({ ...p })),
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
  };
}

export function getLeaderboardSnapshot(): LeaderboardEntry[] {
  return Array.from(leaderboard.values())
    .sort((a, b) => b.points - a.points || b.wins - a.wins)
    .slice(0, MAX_LEADERBOARD);
}

export function getLobbySnapshot(): LobbySnapshot {
  pruneStaleRooms();
  const list = Array.from(rooms.values())
    .filter((r) => !r.isPrivate || r.status === 'playing')
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 30)
    .map(toRoomSummary);

  return {
    onlineCount: Math.max(clients.size, 0),
    rooms: list,
    leaderboard: getLeaderboardSnapshot(),
    announcement,
    disabledGames: Array.from(disabledGames),
    chatEnabled,
    updatedAt: Date.now(),
  };
}

function pruneStaleRooms() {
  const now = Date.now();
  for (const [id, room] of rooms.entries()) {
    const anyConnected = room.players.some((p) => !p.isBot && p.connected);
    if (!anyConnected && now - room.updatedAt > 5 * 60 * 1000) {
      rooms.delete(id);
    } else if (room.status === 'finished' && now - room.updatedAt > 20 * 60 * 1000) {
      rooms.delete(id);
    }
  }
}

function sendJson(ws: WebSocket, type: string, data: unknown) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type, data }));
  }
}

function broadcastLobby() {
  const snapshot = getLobbySnapshot();
  const msg = JSON.stringify({ type: 'lobby:update', data: snapshot });
  for (const session of clients.values()) {
    if (session.ws.readyState === WebSocket.OPEN) {
      session.ws.send(msg);
    }
  }
}

function broadcastRoom(roomId: string, type: string, data: unknown) {
  const msg = JSON.stringify({ type, data });
  for (const session of clients.values()) {
    if (session.roomId === roomId && session.ws.readyState === WebSocket.OPEN) {
      session.ws.send(msg);
    }
  }
}

function getVoicePeersList(room: InternalRoom): VoiceParticipant[] {
  return Array.from(room.voicePeers.values()).map((p) => ({ ...p }));
}

function broadcastVoicePeers(room: InternalRoom) {
  broadcastRoom(room.id, 'voice:peers', { peers: getVoicePeersList(room) });
}

function sendToPlayerInRoom(roomId: string, targetPlayerId: string, type: string, data: unknown) {
  for (const session of clients.values()) {
    if (
      session.roomId === roomId &&
      session.playerId === targetPlayerId &&
      session.ws.readyState === WebSocket.OPEN
    ) {
      sendJson(session.ws, type, data);
      return;
    }
  }
}

function createRoomRecord(
  session: ClientSession,
  game: GameId,
  maxPlayers: number,
  isPrivate: boolean,
): InternalRoom {
  if (rooms.size >= MAX_ROOMS) {
    pruneStaleRooms();
    if (rooms.size >= MAX_ROOMS) {
      const oldest = rooms.keys().next().value;
      if (oldest) rooms.delete(oldest);
    }
  }

  const maxSeats = game === 'carrom' || game === 'connect4' || game === 'tictactoe' || game === 'reaction' || game === 'quiz'
    ? 2
    : Math.min(4, Math.max(2, Math.round(maxPlayers || 4)));

  const now = Date.now();
  const room: InternalRoom = {
    id: `RM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    code: randomCode(),
    game,
    hostId: session.playerId,
    hostName: session.playerName,
    isPrivate,
    locked: false,
    spectators: new Set(),
    maxPlayers: maxSeats,
    status: 'waiting',
    players: [
      {
        id: session.playerId,
        name: session.playerName,
        seat: 0,
        connected: true,
        ...(session.telegramId ? { telegramId: session.telegramId } : {}),
        ...(session.username ? { username: session.username } : {}),
        ...(session.photoUrl ? { photoUrl: session.photoUrl } : {}),
      },
    ],
    createdAt: now,
    updatedAt: now,
    seq: 0,
    history: [],
    chat: [],
    voicePeers: new Map(),
    recordedWinner: false,
  };
  rooms.set(room.id, room);
  return room;
}

function detachPlayerFromRoom(session: ClientSession) {
  if (partyVoicePeers.delete(session.playerId)) {
    const partyMsg = JSON.stringify({ type: 'party_voice:peers', data: { peers: Array.from(partyVoicePeers.values()) } });
    for (const s of clients.values()) {
      if (s.ws.readyState === WebSocket.OPEN) s.ws.send(partyMsg);
    }
  }
  if (!session.roomId) return;
  const room = rooms.get(session.roomId);
  session.roomId = null;
  if (!room) return;

  room.spectators.delete(session.playerId);
  const removedFromVoice = room.voicePeers.delete(session.playerId);

  const player = room.players.find((p) => p.id === session.playerId);
  if (!player) {
    if (removedFromVoice) broadcastVoicePeers(room);
    return;
  }

  if (room.status === 'waiting') {
    room.players = room.players.filter((p) => p.id !== session.playerId);
    if (room.players.length === 0) {
      rooms.delete(room.id);
    } else if (room.hostId === session.playerId) {
      const nextHost = room.players.find((p) => !p.isBot) || room.players[0];
      room.hostId = nextHost.id;
      room.hostName = nextHost.name;
      room.updatedAt = Date.now();
      broadcastRoom(room.id, 'room:state', {
        room: toRoomSummary(room),
        history: room.history,
        chat: room.chat,
      });
    } else {
      room.updatedAt = Date.now();
      broadcastRoom(room.id, 'room:state', {
        room: toRoomSummary(room),
        history: room.history,
        chat: room.chat,
      });
    }
  } else {
    player.connected = false;
    room.updatedAt = Date.now();
    broadcastRoom(room.id, 'room:state', {
      room: toRoomSummary(room),
      history: room.history,
      chat: room.chat,
      voicePeers: getVoicePeersList(room),
    });
  }
  if (removedFromVoice && rooms.has(room.id)) {
    broadcastVoicePeers(room);
  }
}

function joinRoomInternal(session: ClientSession, room: InternalRoom): { ok: true } | { ok: false; error: string } {
  const existing = room.players.find((p) => p.id === session.playerId);
  if (existing) {
    existing.connected = true;
    existing.name = session.playerName;
    if (session.telegramId) existing.telegramId = session.telegramId;
    if (session.username) existing.username = session.username;
    if (session.photoUrl) existing.photoUrl = session.photoUrl;
    session.roomId = room.id;
    room.updatedAt = Date.now();
    return { ok: true };
  }
  if (room.locked) {
    return { ok: false, error: 'This room is locked by an admin.' };
  }
  if (room.status !== 'waiting') {
    return { ok: false, error: 'This match is already in progress.' };
  }
  if (room.players.length >= room.maxPlayers) {
    return { ok: false, error: 'This room is full.' };
  }

  const usedSeats = new Set(room.players.map((p) => p.seat));
  let seat = 0;
  while (usedSeats.has(seat)) seat++;

  room.players.push({
    id: session.playerId,
    name: session.playerName,
    seat,
    connected: true,
    ...(session.telegramId ? { telegramId: session.telegramId } : {}),
    ...(session.username ? { username: session.username } : {}),
    ...(session.photoUrl ? { photoUrl: session.photoUrl } : {}),
  });
  room.players.sort((a, b) => a.seat - b.seat);
  session.roomId = room.id;
  room.updatedAt = Date.now();
  return { ok: true };
}

function upsertLeaderboard(player: RoomPlayer, game: GameId, didWin: boolean) {
  if (player.id.startsWith('BOT-')) return;
  const existing = leaderboard.get(player.id);
  const entry: LeaderboardEntry = existing || {
    playerId: player.id,
    name: player.name,
    wins: 0,
    games: 0,
    points: 0,
    favoriteGame: game,
    updatedAt: Date.now(),
  };
  entry.name = player.name;
  if (player.username) entry.username = player.username;
  if (player.photoUrl) entry.photoUrl = player.photoUrl;
  entry.games += 1;
  if (didWin) {
    entry.wins += 1;
    entry.points += game === 'ludo' || game === 'carrom' ? 25 : 15;
  } else {
    entry.points += 5;
  }
  entry.favoriteGame = game;
  entry.updatedAt = Date.now();
  leaderboard.set(player.id, entry);

  const reg = playerRegistry.get(player.id);
  playerRegistry.set(player.id, {
    playerId: player.id,
    name: player.name,
    telegramId: player.telegramId ?? reg?.telegramId,
    username: player.username ?? reg?.username,
    photoUrl: player.photoUrl ?? reg?.photoUrl,
    wins: entry.wins,
    games: entry.games,
    points: entry.points,
    favoriteGame: entry.favoriteGame,
    lastSeenAt: Date.now(),
    banned: isBannedSession(player.id, player.telegramId).banned,
    banReason: isBannedSession(player.id, player.telegramId).reason,
  });
}

export function attachGameWebSocketServer(httpServer: HttpServer) {
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws/games',
    maxPayload: 1024 * 1024, // 1 MB to support compressed <=30s voice notes
  });

  wss.on('connection', (ws: WebSocket, _req: IncomingMessage) => {
    const fallbackId = `P-${crypto.randomBytes(4).toString('hex')}`;
    const session: ClientSession = {
      ws,
      playerId: fallbackId,
      playerName: `Player-${fallbackId.slice(-4)}`,
      roomId: null,
    };
    clients.set(ws, session);

    sendJson(ws, 'session:welcome', {
      playerId: session.playerId,
      lobby: getLobbySnapshot(),
    });
    broadcastLobby();

    ws.on('message', (rawBuf) => {
      let msg: { type?: string; data?: Record<string, unknown> };
      try {
        msg = JSON.parse(rawBuf.toString('utf8')) as { type?: string; data?: Record<string, unknown> };
      } catch {
        return;
      }
      const type = msg.type || '';
      const data = msg.data && typeof msg.data === 'object' ? msg.data : {};

      if (type === 'player:identify') {
        applyIdentityPatch(session, data);
        const ban = isBannedSession(session.playerId, session.telegramId);
        if (ban.banned) {
          sendJson(ws, 'room:error', {
            message: `Your account is banned${ban.reason ? `: ${ban.reason}` : '.'}`,
          });
          detachPlayerFromRoom(session);
          ws.close(1008, 'Banned');
          return;
        }
        touchPlayerRecord(session);
        if (session.roomId) {
          const room = rooms.get(session.roomId);
          const p = room?.players.find((pl) => pl.id === session.playerId);
          if (room && p) {
            p.name = session.playerName;
            if (session.telegramId) p.telegramId = session.telegramId;
            if (session.username) p.username = session.username;
            if (session.photoUrl) p.photoUrl = session.photoUrl;
            p.connected = true;
            broadcastRoom(room.id, 'room:state', {
              room: toRoomSummary(room),
              history: room.history,
              chat: room.chat,
            });
          }
        }
        sendJson(ws, 'lobby:update', getLobbySnapshot());
        return;
      }

      if (type === 'lobby:fetch') {
        sendJson(ws, 'lobby:update', getLobbySnapshot());
        return;
      }

      if (type === 'room:create') {
        const game = VALID_GAMES.has(data.game as GameId) ? (data.game as GameId) : 'ludo';
        const isPrivate = Boolean(data.isPrivate);
        const maxPlayers = typeof data.maxPlayers === 'number' ? data.maxPlayers : 4;
        applyIdentityPatch(session, data);
        const ban = isBannedSession(session.playerId, session.telegramId);
        if (ban.banned) {
          sendJson(ws, 'room:error', { message: `Account banned${ban.reason ? `: ${ban.reason}` : '.'}` });
          ws.close(1008, 'Banned');
          return;
        }
        if (disabledGames.has(game)) {
          sendJson(ws, 'room:error', { message: `${game.toUpperCase()} is currently under maintenance.` });
          return;
        }
        touchPlayerRecord(session);
        detachPlayerFromRoom(session);
        const room = createRoomRecord(session, game, maxPlayers, isPrivate);
        session.roomId = room.id;
        sendJson(ws, 'room:joined', {
          room: toRoomSummary(room),
          history: room.history,
          chat: room.chat,
        });
        broadcastLobby();
        return;
      }

      if (type === 'room:quick_match') {
        const game = VALID_GAMES.has(data.game as GameId) ? (data.game as GameId) : 'ludo';
        applyIdentityPatch(session, data);
        const ban = isBannedSession(session.playerId, session.telegramId);
        if (ban.banned) {
          sendJson(ws, 'room:error', { message: `Account banned${ban.reason ? `: ${ban.reason}` : '.'}` });
          ws.close(1008, 'Banned');
          return;
        }
        if (disabledGames.has(game)) {
          sendJson(ws, 'room:error', { message: `${game.toUpperCase()} is currently under maintenance.` });
          return;
        }
        touchPlayerRecord(session);
        detachPlayerFromRoom(session);

        // Auto-match: look for an existing public waiting room with an open seat
        const openRoom = Array.from(rooms.values())
          .filter((r) => r.game === game && !r.isPrivate && r.status === 'waiting' && r.players.length < r.maxPlayers)
          .sort((a, b) => b.players.length - a.players.length || a.createdAt - b.createdAt)[0];

        if (openRoom) {
          const joined = joinRoomInternal(session, openRoom);
          if (joined.ok) {
            // Auto-start when room fills to capacity
            if (openRoom.players.length >= openRoom.maxPlayers) {
              openRoom.status = 'playing';
            }
            sendJson(ws, 'room:joined', {
              room: toRoomSummary(openRoom),
              history: openRoom.history,
              chat: openRoom.chat,
              voicePeers: getVoicePeersList(openRoom),
            });
            broadcastRoom(openRoom.id, 'room:state', {
              room: toRoomSummary(openRoom),
              history: openRoom.history,
              chat: openRoom.chat,
            });
            broadcastLobby();
            return;
          }
        }

        const room = createRoomRecord(
          session,
          game,
          game === 'ludo' || game === 'snakes' ? 4 : 2,
          false,
        );
        session.roomId = room.id;
        sendJson(ws, 'room:joined', {
          room: toRoomSummary(room),
          history: room.history,
          chat: room.chat,
        });
        broadcastLobby();
        return;
      }

      if (type === 'room:join') {
        applyIdentityPatch(session, data);
        const ban = isBannedSession(session.playerId, session.telegramId);
        if (ban.banned) {
          sendJson(ws, 'room:error', { message: `Account banned${ban.reason ? `: ${ban.reason}` : '.'}` });
          ws.close(1008, 'Banned');
          return;
        }
        touchPlayerRecord(session);
        const roomIdOrCode = typeof data.roomId === 'string' ? data.roomId.trim().toUpperCase() : '';
        const target =
          rooms.get(roomIdOrCode) ||
          Array.from(rooms.values()).find((r) => r.code === roomIdOrCode);
        if (!target) {
          sendJson(ws, 'room:error', { message: 'Room not found. Check the code or refresh rooms.' });
          return;
        }
        if (disabledGames.has(target.game)) {
          sendJson(ws, 'room:error', { message: `${target.game.toUpperCase()} is currently under maintenance.` });
          return;
        }
        if (session.roomId && session.roomId !== target.id) {
          detachPlayerFromRoom(session);
        }
        const joined = joinRoomInternal(session, target);
        if (!joined.ok) {
          sendJson(ws, 'room:error', { message: joined.error });
          return;
        }
        sendJson(ws, 'room:joined', {
          room: toRoomSummary(target),
          history: target.history,
          chat: target.chat,
          voicePeers: getVoicePeersList(target),
        });
        broadcastRoom(target.id, 'room:state', {
          room: toRoomSummary(target),
          history: target.history,
          chat: target.chat,
        });
        broadcastLobby();
        return;
      }

      if (type === 'room:leave') {
        detachPlayerFromRoom(session);
        broadcastLobby();
        return;
      }

      if (type === 'room:fill_bots_and_start' || type === 'room:start') {
        if (!session.roomId) return;
        const room = rooms.get(session.roomId);
        if (!room || room.hostId !== session.playerId || room.status !== 'waiting') return;

        if (type === 'room:fill_bots_and_start') {
          const botNames = ['Aarav Bot', 'Meera Bot', 'Kabir Bot', 'Tara Bot'];
          while (room.players.length < Math.max(2, room.game === 'carrom' || room.game === 'connect4' || room.game === 'tictactoe' ? 2 : 2)) {
            const usedSeats = new Set(room.players.map((p) => p.seat));
            let seat = 0;
            while (usedSeats.has(seat)) seat++;
            const botPlayer: RoomPlayer = {
              id: `BOT-${room.id}-${seat}`,
              name: botNames[seat % botNames.length],
              seat,
              isBot: true,
              connected: true,
            };
            room.players.push(botPlayer);
          }
          room.players.sort((a, b) => a.seat - b.seat);
        }

        if (room.players.length < 2) {
          sendJson(ws, 'room:error', { message: 'Need at least 2 players (or tap Start with Bot).' });
          return;
        }

        room.status = 'playing';
        room.recordedWinner = false;
        room.updatedAt = Date.now();
        broadcastRoom(room.id, 'room:state', {
          room: toRoomSummary(room),
          history: room.history,
          chat: room.chat,
        });
        broadcastLobby();
        return;
      }

      if (type === 'game:action') {
        if (!session.roomId) return;
        const room = rooms.get(session.roomId);
        if (!room || room.status !== 'playing') return;
        const sender = room.players.find((p) => p.id === session.playerId);
        if (!sender) return;

        const action = typeof data.action === 'string' ? data.action.slice(0, 48) : '';
        const payload = data.payload && typeof data.payload === 'object' ? (data.payload as Record<string, unknown>) : {};
        if (!action) return;

        const serverDice = action === 'roll_dice' ? crypto.randomInt(1, 7) : undefined;
        room.seq += 1;
        const event: RoomActionEvent = {
          roomId: room.id,
          seq: room.seq,
          senderId: session.playerId,
          senderSeat: sender.seat,
          action,
          payload,
          ...(serverDice !== undefined ? { serverDice } : {}),
          timestamp: Date.now(),
        };
        room.history.push(event);
        if (room.history.length > MAX_HISTORY_PER_ROOM) {
          room.history.shift();
        }
        room.updatedAt = Date.now();
        broadcastRoom(room.id, 'game:event', event);
        return;
      }

      if (type === 'game:finish') {
        if (!session.roomId) return;
        const room = rooms.get(session.roomId);
        if (!room || room.recordedWinner) return;
        room.recordedWinner = true;
        room.status = 'finished';
        room.updatedAt = Date.now();

        const winnerSeat = typeof data.winnerSeat === 'number' ? data.winnerSeat : -1;
        const winnerPlayer = room.players.find((p) => p.seat === winnerSeat);
        for (const p of room.players) {
          upsertLeaderboard(p, room.game, p.seat === winnerSeat);
        }
        rewardMatchCompletion({
          game: room.game,
          roomCode: room.code,
          winnerId: winnerPlayer?.id || '',
          winnerName: winnerPlayer?.name || 'Draw',
          participants: room.players.map((p) => ({ id: p.id, name: p.name })),
        });
        broadcastRoom(room.id, 'room:state', {
          room: toRoomSummary(room),
          history: room.history,
          chat: room.chat,
        });
        broadcastLobby();
        return;
      }

      if (type === 'game:rematch') {
        if (!session.roomId) return;
        const room = rooms.get(session.roomId);
        if (!room) return;
        room.status = 'playing';
        room.seq = 0;
        room.history = [];
        room.recordedWinner = false;
        room.updatedAt = Date.now();
        broadcastRoom(room.id, 'room:rematch', {
          room: toRoomSummary(room),
        });
        broadcastLobby();
        return;
      }

      if (type === 'chat:send') {
        if (!session.roomId) return;
        if (!chatEnabled) {
          sendJson(ws, 'room:error', { message: 'Room chat is temporarily paused by admin.' });
          return;
        }
        const room = rooms.get(session.roomId);
        if (!room) return;
        const rawText = typeof data.text === 'string' ? data.text.trim().slice(0, 140) : '';
        if (!rawText) return;
        const chatMsg: RoomChatMessage = {
          id: `C-${crypto.randomBytes(3).toString('hex')}`,
          senderId: session.playerId,
          senderName: session.playerName,
          text: rawText,
          timestamp: Date.now(),
        };
        room.chat.push(chatMsg);
        if (room.chat.length > MAX_CHAT_PER_ROOM) room.chat.shift();
        broadcastRoom(room.id, 'chat:message', chatMsg);
        return;
      }

      // --- Voice Message Recording Broadcast (<=30s compressed audio data URL) ---
      if (type === 'chat:voice') {
        if (!session.roomId) return;
        if (!chatEnabled) {
          sendJson(ws, 'room:error', { message: 'Voice & text chat is temporarily paused by admin.' });
          return;
        }
        const room = rooms.get(session.roomId);
        if (!room) return;
        const audioDataUrl = typeof data.audioDataUrl === 'string' ? data.audioDataUrl.trim() : '';
        if (
          !audioDataUrl ||
          audioDataUrl.length > 720_000 ||
          !/^data:audio\/(webm|ogg|mp4|mpeg|wav|aac)(;codecs=[a-zA-Z0-9.,-]+)?;base64,[A-Za-z0-9+/=]+$/.test(
            audioDataUrl,
          )
        ) {
          sendJson(ws, 'room:error', { message: 'Invalid or too-large voice recording (max 30 sec).' });
          return;
        }
        const rawDur = typeof data.durationSec === 'number' && Number.isFinite(data.durationSec)
          ? data.durationSec
          : 1;
        const audioDurationSec = Math.max(1, Math.min(30, Math.round(rawDur)));

        const voiceMsg: RoomChatMessage = {
          id: `V-${crypto.randomBytes(3).toString('hex')}`,
          senderId: session.playerId,
          senderName: session.playerName,
          text: `Voice message (${audioDurationSec}s)`,
          timestamp: Date.now(),
          kind: 'voice',
          audioDataUrl,
          audioDurationSec,
        };
        room.chat.push(voiceMsg);
        // Keep memory tight: max 12 voice notes cached per room
        let voiceCount = 0;
        for (let i = room.chat.length - 1; i >= 0; i--) {
          if (room.chat[i].kind === 'voice') {
            voiceCount++;
            if (voiceCount > 12) {
              room.chat.splice(i, 1);
            }
          }
        }
        if (room.chat.length > MAX_CHAT_PER_ROOM) room.chat.shift();
        broadcastRoom(room.id, 'chat:message', voiceMsg);
        return;
      }

      // --- Real-Time WebRTC Voice Chat Presence & Signaling ---
      if (type === 'voice:join') {
        if (!session.roomId) return;
        if (!chatEnabled) {
          sendJson(ws, 'room:error', { message: 'Voice chat is temporarily paused by admin.' });
          return;
        }
        const room = rooms.get(session.roomId);
        if (!room) return;
        room.voicePeers.set(session.playerId, {
          playerId: session.playerId,
          name: session.playerName,
          photoUrl: session.photoUrl,
          muted: Boolean(data.muted),
          speaking: false,
          joinedAt: Date.now(),
        });
        broadcastVoicePeers(room);
        return;
      }

      if (type === 'voice:leave') {
        if (!session.roomId) return;
        const room = rooms.get(session.roomId);
        if (!room) return;
        if (room.voicePeers.delete(session.playerId)) {
          broadcastVoicePeers(room);
        }
        return;
      }

      if (type === 'voice:state') {
        if (!session.roomId) return;
        const room = rooms.get(session.roomId);
        if (!room) return;
        const peer = room.voicePeers.get(session.playerId);
        if (!peer) return;
        if (typeof data.muted === 'boolean') {
          peer.muted = data.muted;
          if (peer.muted) peer.speaking = false;
        }
        if (typeof data.speaking === 'boolean' && !peer.muted) {
          peer.speaking = data.speaking;
        }
        broadcastVoicePeers(room);
        return;
      }

      if (type === 'voice:signal') {
        if (!session.roomId) return;
        const room = rooms.get(session.roomId);
        if (!room) return;
        const toId = typeof data.toId === 'string' ? data.toId.trim() : '';
        const signalType = data.signalType;
        if (!toId || toId === session.playerId) return;
        if (signalType !== 'offer' && signalType !== 'answer' && signalType !== 'ice') return;
        // Strict same-room voice-member isolation
        if (!room.voicePeers.has(session.playerId) || !room.voicePeers.has(toId)) return;

        const payload: Record<string, unknown> = {
          fromId: session.playerId,
          toId,
          signalType,
        };
        if (data.sdp && typeof data.sdp === 'object') {
          payload.sdp = data.sdp;
        }
        if (data.candidate && typeof data.candidate === 'object') {
          payload.candidate = data.candidate;
        }
        if (JSON.stringify(payload).length > 32_000) return;
        sendToPlayerInRoom(room.id, toId, 'voice:signal', payload);
        return;
      }

      // --- Quick Live Reactions inside rooms ---
      if (type === 'reaction:send') {
        if (!session.roomId) return;
        const emoji = typeof data.emoji === 'string' ? data.emoji.trim().slice(0, 6) : '';
        if (!ALLOWED_REACTIONS.has(emoji)) return;
        broadcastRoom(session.roomId, 'reaction:event', {
          id: `RX-${crypto.randomBytes(2).toString('hex')}`,
          senderId: session.playerId,
          senderName: session.playerName,
          emoji,
          timestamp: Date.now(),
        });
        return;
      }

      // --- Spectator Mode (watch any live room without taking a seat) ---
      if (type === 'room:spectate') {
        applyIdentityPatch(session, data);
        const roomIdOrCode = typeof data.roomId === 'string' ? data.roomId.trim().toUpperCase() : '';
        const target =
          rooms.get(roomIdOrCode) ||
          Array.from(rooms.values()).find((r) => r.code === roomIdOrCode);
        if (!target) {
          sendJson(ws, 'room:error', { message: 'Room not found to spectate.' });
          return;
        }
        if (session.roomId && session.roomId !== target.id) {
          detachPlayerFromRoom(session);
        }
        session.roomId = target.id;
        target.spectators.add(session.playerId);
        sendJson(ws, 'room:joined', {
          room: toRoomSummary(target),
          history: target.history,
          chat: target.chat,
          voicePeers: getVoicePeersList(target),
          spectating: true,
        });
        broadcastRoom(target.id, 'room:state', {
          room: toRoomSummary(target),
          history: target.history,
          chat: target.chat,
          voicePeers: getVoicePeersList(target),
        });
        broadcastLobby();
        return;
      }

      // --- Always-Open Party Voice Lobby (separate from game rooms) ---
      if (type === 'party_voice:join') {
        if (!chatEnabled) {
          sendJson(ws, 'room:error', { message: 'Voice lobby is temporarily paused by admin.' });
          return;
        }
        partyVoicePeers.set(session.playerId, {
          playerId: session.playerId,
          name: session.playerName,
          photoUrl: session.photoUrl,
          muted: Boolean(data.muted),
          speaking: false,
          joinedAt: Date.now(),
        });
        const peers = Array.from(partyVoicePeers.values());
        for (const s of clients.values()) {
          if (s.ws.readyState === WebSocket.OPEN) {
            sendJson(s.ws, 'party_voice:peers', { peers });
          }
        }
        return;
      }

      if (type === 'party_voice:leave') {
        if (partyVoicePeers.delete(session.playerId)) {
          const peers = Array.from(partyVoicePeers.values());
          for (const s of clients.values()) {
            if (s.ws.readyState === WebSocket.OPEN) {
              sendJson(s.ws, 'party_voice:peers', { peers });
            }
          }
        }
        return;
      }

      if (type === 'party_voice:state') {
        const peer = partyVoicePeers.get(session.playerId);
        if (!peer) return;
        if (typeof data.muted === 'boolean') {
          peer.muted = data.muted;
          if (peer.muted) peer.speaking = false;
        }
        if (typeof data.speaking === 'boolean' && !peer.muted) {
          peer.speaking = data.speaking;
        }
        const peers = Array.from(partyVoicePeers.values());
        for (const s of clients.values()) {
          if (s.ws.readyState === WebSocket.OPEN) {
            sendJson(s.ws, 'party_voice:peers', { peers });
          }
        }
        return;
      }

      if (type === 'party_voice:signal') {
        const toId = typeof data.toId === 'string' ? data.toId.trim() : '';
        const signalType = data.signalType;
        if (!toId || toId === session.playerId) return;
        if (signalType !== 'offer' && signalType !== 'answer' && signalType !== 'ice') return;
        if (!partyVoicePeers.has(session.playerId) || !partyVoicePeers.has(toId)) return;
        const payload: Record<string, unknown> = { fromId: session.playerId, toId, signalType };
        if (data.sdp && typeof data.sdp === 'object') payload.sdp = data.sdp;
        if (data.candidate && typeof data.candidate === 'object') payload.candidate = data.candidate;
        if (JSON.stringify(payload).length > 32_000) return;
        for (const s of clients.values()) {
          if (s.playerId === toId && s.ws.readyState === WebSocket.OPEN) {
            sendJson(s.ws, 'party_voice:signal', payload);
            break;
          }
        }
        return;
      }
    });

    ws.on('close', () => {
      detachPlayerFromRoom(session);
      clients.delete(ws);
      broadcastLobby();
    });
  });

  return wss;
}

// --- Admin Controls & Crash-Recovery Export/Restore ---
export function getAdminConfigSnapshot() {
  return {
    disabledGames: Array.from(disabledGames),
    announcement,
    chatEnabled,
  };
}

export function getAdminRoomsList(): RoomSummary[] {
  pruneStaleRooms();
  return Array.from(rooms.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(toRoomSummary);
}

export function getAdminPlayersList(): PlayerRecord[] {
  const activeIds = new Set<string>();
  for (const s of clients.values()) {
    activeIds.add(s.playerId);
  }
  return Array.from(playerRegistry.values())
    .map((p) => {
      const ban = isBannedSession(p.playerId, p.telegramId);
      return {
        ...p,
        banned: ban.banned,
        banReason: ban.reason,
        isOnline: activeIds.has(p.playerId),
      } as PlayerRecord;
    })
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
}

export function getAdminAuditLog(): AuditLogEntry[] {
  return auditLog.slice(0, 80);
}

export function getAdminOverviewSnapshot() {
  pruneStaleRooms();
  let waitingRooms = 0;
  let playingRooms = 0;
  let finishedRooms = 0;
  const gameBreakdown: Record<string, number> = {
    ludo: 0,
    carrom: 0,
    snakes: 0,
    connect4: 0,
    tictactoe: 0,
    reaction: 0,
    quiz: 0,
  };
  let activeVoiceUsers = partyVoicePeers.size;
  for (const r of rooms.values()) {
    if (r.status === 'waiting') waitingRooms++;
    else if (r.status === 'playing') playingRooms++;
    else finishedRooms++;
    gameBreakdown[r.game] = (gameBreakdown[r.game] || 0) + 1;
    activeVoiceUsers += r.voicePeers.size;
  }
  return {
    onlinePlayers: clients.size,
    totalRooms: rooms.size,
    waitingRooms,
    playingRooms,
    finishedRooms,
    registeredPlayers: playerRegistry.size,
    leaderboardCount: leaderboard.size,
    bannedCount: bannedIds.size,
    disabledGamesCount: disabledGames.size,
    activeVoiceUsers,
    gameBreakdown,
  };
}

export function adminToggleRoomLock(roomId: string, locked: boolean, actor: string): boolean {
  const room = rooms.get(roomId);
  if (!room) return false;
  room.locked = locked;
  room.updatedAt = Date.now();
  broadcastRoom(room.id, 'room:state', {
    room: toRoomSummary(room),
    history: room.history,
    chat: room.chat,
    voicePeers: getVoicePeersList(room),
  });
  appendAuditLog(actor, locked ? 'room.lock' : 'room.unlock', `${room.code} (${room.game})`);
  broadcastLobby();
  return true;
}

export function adminBroadcastMaintenanceCountdown(seconds: number, actor: string) {
  const sec = Math.max(10, Math.min(300, Math.round(seconds || 60)));
  const msg = `⚠️ Server maintenance in ${sec}s — please finish your current turn.`;
  announcement = msg;
  const payload = JSON.stringify({ type: 'room:error', data: { message: msg } });
  for (const s of clients.values()) {
    if (s.ws.readyState === WebSocket.OPEN) s.ws.send(payload);
  }
  appendAuditLog(actor, 'maintenance.countdown', `${sec}s warning broadcast`);
  broadcastLobby();
}

export function getPartyVoiceRoomMeta() {
  return {
    id: PARTY_VOICE_ROOM_ID,
    peers: Array.from(partyVoicePeers.values()),
  };
}

export function adminForceCloseRoom(roomId: string, actor: string): boolean {
  const room = rooms.get(roomId);
  if (!room) return false;
  broadcastRoom(room.id, 'room:error', { message: 'This room was closed by an administrator.' });
  for (const s of clients.values()) {
    if (s.roomId === room.id) s.roomId = null;
  }
  rooms.delete(room.id);
  appendAuditLog(actor, 'room.close', `Closed room ${room.code} (${room.game})`);
  broadcastLobby();
  return true;
}

export function adminForceStartRoom(roomId: string, actor: string): { ok: boolean; error?: string } {
  const room = rooms.get(roomId);
  if (!room) return { ok: false, error: 'Room not found.' };
  if (room.status !== 'waiting') return { ok: false, error: 'Room is not waiting.' };

  const botNames = ['Aarav Bot', 'Meera Bot', 'Kabir Bot', 'Tara Bot'];
  while (room.players.length < 2) {
    const usedSeats = new Set(room.players.map((p) => p.seat));
    let seat = 0;
    while (usedSeats.has(seat)) seat++;
    room.players.push({
      id: `BOT-${room.id}-${seat}`,
      name: botNames[seat % botNames.length],
      seat,
      isBot: true,
      connected: true,
    });
  }
  room.players.sort((a, b) => a.seat - b.seat);
  room.status = 'playing';
  room.recordedWinner = false;
  room.updatedAt = Date.now();
  broadcastRoom(room.id, 'room:state', {
    room: toRoomSummary(room),
    history: room.history,
    chat: room.chat,
  });
  appendAuditLog(actor, 'room.force_start', `Force-started room ${room.code} with bots`);
  broadcastLobby();
  return { ok: true };
}

export function adminSendRoomNotice(roomId: string, text: string, actor: string): boolean {
  const room = rooms.get(roomId);
  if (!room) return false;
  const clean = text.trim().slice(0, 140);
  if (!clean) return false;
  const msg: RoomChatMessage = {
    id: `SYS-${crypto.randomBytes(3).toString('hex')}`,
    senderId: 'ADMIN',
    senderName: 'System Notice',
    text: clean,
    timestamp: Date.now(),
  };
  room.chat.push(msg);
  if (room.chat.length > MAX_CHAT_PER_ROOM) room.chat.shift();
  broadcastRoom(room.id, 'chat:message', msg);
  broadcastRoom(room.id, 'room:error', { message: `Admin: ${clean}` });
  appendAuditLog(actor, 'room.notice', `Notice to ${room.code}: ${clean}`);
  return true;
}

export function adminCleanFinishedRooms(actor: string): number {
  let removed = 0;
  for (const [id, room] of rooms.entries()) {
    if (room.status === 'finished') {
      rooms.delete(id);
      removed++;
    }
  }
  if (removed > 0) {
    appendAuditLog(actor, 'rooms.clean', `Removed ${removed} finished rooms`);
    broadcastLobby();
  }
  return removed;
}

export function adminSetPlayerBan(
  idOrTgId: string,
  banned: boolean,
  reason: string,
  actor: string,
): { ok: boolean; kicked: number } {
  const cleanTarget = idOrTgId.trim().slice(0, 48);
  if (!cleanTarget) return { ok: false, kicked: 0 };
  const cleanReason = reason.trim().slice(0, 120) || 'Rule violation';

  if (banned) {
    bannedIds.set(cleanTarget, { reason: cleanReason, at: new Date().toISOString() });
  } else {
    bannedIds.delete(cleanTarget);
    bannedIds.delete(`TG-${cleanTarget}`);
    bannedIds.delete(cleanTarget.replace(/^TG-/, ''));
  }

  // Update registry record
  for (const rec of playerRegistry.values()) {
    if (rec.playerId === cleanTarget || rec.telegramId === cleanTarget || `TG-${rec.telegramId}` === cleanTarget) {
      rec.banned = banned;
      rec.banReason = banned ? cleanReason : undefined;
    }
  }

  let kicked = 0;
  if (banned) {
    for (const s of clients.values()) {
      if (s.playerId === cleanTarget || s.telegramId === cleanTarget || `TG-${s.telegramId}` === cleanTarget) {
        sendJson(s.ws, 'room:error', { message: `You have been banned: ${cleanReason}` });
        detachPlayerFromRoom(s);
        s.ws.close(1008, 'Banned');
        kicked++;
      }
    }
  }

  appendAuditLog(
    actor,
    banned ? 'player.ban' : 'player.unban',
    `${cleanTarget}${banned ? ` (${cleanReason}, kicked=${kicked})` : ''}`,
  );
  broadcastLobby();
  return { ok: true, kicked };
}

export function adminUpdatePlayerPoints(
  playerId: string,
  points: number,
  actor: string,
): { ok: boolean; error?: string } {
  const cleanIdVal = playerId.trim();
  const safePoints = Math.max(0, Math.min(100000, Math.round(points)));
  const lb = leaderboard.get(cleanIdVal);
  const reg = playerRegistry.get(cleanIdVal);
  if (!lb && !reg) {
    return { ok: false, error: 'Player not found.' };
  }
  const nextEntry: LeaderboardEntry = lb
    ? { ...lb, points: safePoints, updatedAt: Date.now() }
    : {
        playerId: cleanIdVal,
        name: reg!.name,
        username: reg!.username,
        photoUrl: reg!.photoUrl,
        wins: reg!.wins,
        games: reg!.games,
        points: safePoints,
        favoriteGame: reg!.favoriteGame || 'ludo',
        updatedAt: Date.now(),
      };
  leaderboard.set(cleanIdVal, nextEntry);
  if (reg) {
    reg.points = safePoints;
  }
  appendAuditLog(actor, 'player.points', `Set ${nextEntry.name} points to ${safePoints}`);
  broadcastLobby();
  return { ok: true };
}

export function adminResetLeaderboard(actor: string): number {
  const count = leaderboard.size;
  leaderboard.clear();
  for (const reg of playerRegistry.values()) {
    reg.points = 0;
    reg.wins = 0;
    reg.games = 0;
  }
  appendAuditLog(actor, 'leaderboard.reset', `Cleared ${count} leaderboard entries`);
  broadcastLobby();
  return count;
}

export function adminUpdateConfig(
  patch: {
    disabledGames?: GameId[];
    toggleGame?: { game: GameId; disabled: boolean };
    announcement?: string | null;
    chatEnabled?: boolean;
  },
  actor: string,
) {
  const notes: string[] = [];
  if (Array.isArray(patch.disabledGames)) {
    disabledGames.clear();
    for (const g of patch.disabledGames) {
      if (VALID_GAMES.has(g)) disabledGames.add(g);
    }
    notes.push(`disabled=[${Array.from(disabledGames).join(',')}]`);
  }
  if (patch.toggleGame && VALID_GAMES.has(patch.toggleGame.game)) {
    if (patch.toggleGame.disabled) disabledGames.add(patch.toggleGame.game);
    else disabledGames.delete(patch.toggleGame.game);
    notes.push(`${patch.toggleGame.game}=${patch.toggleGame.disabled ? 'maintenance' : 'live'}`);
  }
  if (patch.announcement !== undefined) {
    announcement = patch.announcement ? patch.announcement.trim().slice(0, 180) : null;
    notes.push(announcement ? `announcement="${announcement.slice(0, 48)}"` : 'announcement=cleared');
  }
  if (typeof patch.chatEnabled === 'boolean') {
    chatEnabled = patch.chatEnabled;
    notes.push(`chat=${chatEnabled ? 'on' : 'off'}`);
  }
  if (notes.length > 0) {
    appendAuditLog(actor, 'config.update', notes.join('; '));
    broadcastLobby();
  }
  return getAdminConfigSnapshot();
}

export function exportGameStateSnapshot(): GameStateSnapshot {
  return {
    leaderboard: Array.from(leaderboard.values()).map((l) => ({ ...l })),
    players: Array.from(playerRegistry.values()).map((p) => ({ ...p })),
    bannedIds: Array.from(bannedIds.entries()).map(([id, info]) => ({ id, ...info })),
    config: {
      disabledGames: Array.from(disabledGames),
      announcement,
      chatEnabled,
    },
    auditLog: auditLog.slice(0, MAX_AUDIT).map((a) => ({ ...a })),
    rooms: Array.from(rooms.values()).map(toRoomSummary),
  };
}

export function restoreGameStateSnapshot(
  raw: Partial<GameStateSnapshot>,
  actor: string,
): { players: number; leaderboard: number; banned: number; auditLogs: number } {
  if (Array.isArray(raw.leaderboard)) {
    leaderboard.clear();
    for (const l of raw.leaderboard.slice(0, MAX_LEADERBOARD)) {
      if (l && typeof l.playerId === 'string' && typeof l.name === 'string') {
        leaderboard.set(l.playerId, {
          ...l,
          wins: Number.isFinite(l.wins) ? l.wins : 0,
          games: Number.isFinite(l.games) ? l.games : 0,
          points: Number.isFinite(l.points) ? l.points : 0,
          favoriteGame: VALID_GAMES.has(l.favoriteGame) ? l.favoriteGame : 'ludo',
        });
      }
    }
  }
  if (Array.isArray(raw.players)) {
    playerRegistry.clear();
    for (const p of raw.players.slice(0, MAX_PLAYERS)) {
      if (p && typeof p.playerId === 'string' && typeof p.name === 'string') {
        playerRegistry.set(p.playerId, { ...p });
      }
    }
  }
  if (Array.isArray(raw.bannedIds)) {
    bannedIds.clear();
    for (const b of raw.bannedIds.slice(0, 500)) {
      if (b && typeof b.id === 'string') {
        bannedIds.set(b.id, {
          reason: typeof b.reason === 'string' ? b.reason.slice(0, 120) : 'Banned',
          at: typeof b.at === 'string' ? b.at : new Date().toISOString(),
        });
      }
    }
  }
  if (raw.config && typeof raw.config === 'object') {
    if (Array.isArray(raw.config.disabledGames)) {
      disabledGames.clear();
      for (const g of raw.config.disabledGames) {
        if (VALID_GAMES.has(g)) disabledGames.add(g);
      }
    }
    if (raw.config.announcement !== undefined) {
      announcement = raw.config.announcement ? String(raw.config.announcement).slice(0, 180) : null;
    }
    if (typeof raw.config.chatEnabled === 'boolean') {
      chatEnabled = raw.config.chatEnabled;
    }
  }
  if (Array.isArray(raw.auditLog)) {
    auditLog.length = 0;
    for (const a of raw.auditLog.slice(0, MAX_AUDIT)) {
      if (a && typeof a.id === 'string' && typeof a.action === 'string') {
        auditLog.push({ ...a });
      }
    }
  }
  appendAuditLog(actor, 'state.restore', `Restored ${playerRegistry.size} players, ${leaderboard.size} ranks, ${bannedIds.size} bans`);
  broadcastLobby();
  return {
    players: playerRegistry.size,
    leaderboard: leaderboard.size,
    banned: bannedIds.size,
    auditLogs: auditLog.length,
  };
}
