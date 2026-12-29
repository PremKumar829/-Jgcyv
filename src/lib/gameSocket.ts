import type {
  GameId,
  LobbySnapshot,
  RoomActionEvent,
  RoomChatMessage,
  RoomReactionEvent,
  RoomSummary,
  VoiceParticipant,
  VoiceSignalEvent,
} from '../gameTypes';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface RoomJoinedPayload {
  room: RoomSummary;
  history: RoomActionEvent[];
  chat: RoomChatMessage[];
  voicePeers?: VoiceParticipant[];
  spectating?: boolean;
}

export interface GameSocketHandlers {
  onConnectionChange?: (state: ConnectionState) => void;
  onWelcome?: (playerId: string, lobby: LobbySnapshot) => void;
  onLobbyUpdate?: (lobby: LobbySnapshot) => void;
  onRoomJoined?: (payload: RoomJoinedPayload) => void;
  onRoomState?: (payload: RoomJoinedPayload) => void;
  onRoomRematch?: (room: RoomSummary) => void;
  onGameEvent?: (event: RoomActionEvent) => void;
  onChatMessage?: (message: RoomChatMessage) => void;
  onReaction?: (reaction: RoomReactionEvent) => void;
  onVoicePeers?: (peers: VoiceParticipant[]) => void;
  onVoiceSignal?: (signal: VoiceSignalEvent) => void;
  onPartyVoicePeers?: (peers: VoiceParticipant[]) => void;
  onPartyVoiceSignal?: (signal: VoiceSignalEvent) => void;
  onError?: (message: string) => void;
}

export interface PlayerIdentityMeta {
  telegramId?: string;
  username?: string;
  photoUrl?: string;
}

class GameSocketClient {
  private ws: WebSocket | null = null;
  private handlers: GameSocketHandlers = {};
  private reconnectTimer: number | null = null;
  private retryDelay = 1200;
  private disposed = false;
  private playerId = '';
  private playerName = '';
  private meta: PlayerIdentityMeta = {};

  connect(
    playerId: string,
    playerName: string,
    handlers: GameSocketHandlers,
    meta: PlayerIdentityMeta = {},
  ) {
    this.playerId = playerId;
    this.playerName = playerName;
    this.meta = meta;
    this.handlers = handlers;
    this.disposed = false;
    this.openSocket();
  }

  updateHandlers(handlers: GameSocketHandlers) {
    this.handlers = handlers;
  }

  updateIdentity(playerId: string, playerName: string, meta: PlayerIdentityMeta = {}) {
    this.playerId = playerId;
    this.playerName = playerName;
    this.meta = { ...this.meta, ...meta };
    this.send('player:identify', {
      playerId,
      playerName,
      ...(this.meta.telegramId ? { telegramId: this.meta.telegramId } : {}),
      ...(this.meta.username ? { username: this.meta.username } : {}),
      ...(this.meta.photoUrl ? { photoUrl: this.meta.photoUrl } : {}),
    });
  }

  private openSocket() {
    if (this.disposed || typeof window === 'undefined') return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws/games`;
    this.handlers.onConnectionChange?.(this.retryDelay > 1200 ? 'reconnecting' : 'connecting');

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        this.retryDelay = 1200;
        this.handlers.onConnectionChange?.('connected');
        this.send('player:identify', {
          playerId: this.playerId,
          playerName: this.playerName,
          ...(this.meta.telegramId ? { telegramId: this.meta.telegramId } : {}),
          ...(this.meta.username ? { username: this.meta.username } : {}),
          ...(this.meta.photoUrl ? { photoUrl: this.meta.photoUrl } : {}),
        });
      };

      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as { type: string; data: unknown };
          switch (parsed.type) {
            case 'session:welcome': {
              const p = parsed.data as { playerId: string; lobby: LobbySnapshot };
              this.handlers.onWelcome?.(p.playerId, p.lobby);
              break;
            }
            case 'lobby:update':
              this.handlers.onLobbyUpdate?.(parsed.data as LobbySnapshot);
              break;
            case 'room:joined':
              this.handlers.onRoomJoined?.(parsed.data as RoomJoinedPayload);
              break;
            case 'room:state':
              this.handlers.onRoomState?.(parsed.data as RoomJoinedPayload);
              break;
            case 'room:rematch': {
              const r = parsed.data as { room: RoomSummary };
              this.handlers.onRoomRematch?.(r.room);
              break;
            }
            case 'game:event':
              this.handlers.onGameEvent?.(parsed.data as RoomActionEvent);
              break;
            case 'chat:message':
              this.handlers.onChatMessage?.(parsed.data as RoomChatMessage);
              break;
            case 'voice:peers': {
              const vp = parsed.data as { peers?: VoiceParticipant[] };
              this.handlers.onVoicePeers?.(Array.isArray(vp.peers) ? vp.peers : []);
              break;
            }
            case 'voice:signal':
              this.handlers.onVoiceSignal?.(parsed.data as VoiceSignalEvent);
              break;
            case 'reaction:event':
              this.handlers.onReaction?.(parsed.data as RoomReactionEvent);
              break;
            case 'party_voice:peers': {
              const pvp = parsed.data as { peers?: VoiceParticipant[] };
              this.handlers.onPartyVoicePeers?.(Array.isArray(pvp.peers) ? pvp.peers : []);
              break;
            }
            case 'party_voice:signal':
              this.handlers.onPartyVoiceSignal?.(parsed.data as VoiceSignalEvent);
              break;
            case 'room:error': {
              const e = parsed.data as { message: string };
              this.handlers.onError?.(e.message || 'Room error.');
              break;
            }
          }
        } catch {
          // Ignore malformed payloads
        }
      };

      ws.onclose = () => {
        this.ws = null;
        if (this.disposed) {
          this.handlers.onConnectionChange?.('offline');
          return;
        }
        this.handlers.onConnectionChange?.('reconnecting');
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        ws.close();
      };
    } catch {
      this.handlers.onConnectionChange?.('offline');
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer !== null || this.disposed) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.retryDelay = Math.min(8000, Math.round(this.retryDelay * 1.5));
      this.openSocket();
    }, this.retryDelay);
  }

  send(type: string, data: Record<string, unknown> = {}) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type, data }));
    }
  }

  fetchLobby() {
    this.send('lobby:fetch');
  }

  createRoom(game: GameId, maxPlayers: number, isPrivate: boolean, playerName: string) {
    this.send('room:create', { game, maxPlayers, isPrivate, playerName });
  }

  quickMatch(game: GameId, playerName: string) {
    this.send('room:quick_match', { game, playerName });
  }

  joinRoom(roomId: string, playerName: string) {
    this.send('room:join', { roomId, playerName });
  }

  leaveRoom() {
    this.send('room:leave');
  }

  startRoom(fillWithBots = false) {
    this.send(fillWithBots ? 'room:fill_bots_and_start' : 'room:start');
  }

  sendAction(action: string, payload: Record<string, unknown> = {}) {
    this.send('game:action', { action, payload });
  }

  finishGame(winnerSeat: number) {
    this.send('game:finish', { winnerSeat });
  }

  rematch() {
    this.send('game:rematch');
  }

  sendChat(text: string) {
    this.send('chat:send', { text });
  }

  sendVoiceNote(audioDataUrl: string, durationSec: number) {
    this.send('chat:voice', { audioDataUrl, durationSec });
  }

  joinVoice(muted = false) {
    this.send('voice:join', { muted });
  }

  leaveVoice() {
    this.send('voice:leave');
  }

  updateVoiceState(state: { muted?: boolean; speaking?: boolean }) {
    this.send('voice:state', state);
  }

  sendVoiceSignal(
    toId: string,
    signalType: 'offer' | 'answer' | 'ice',
    payload: { sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit },
  ) {
    this.send('voice:signal', { toId, signalType, ...payload });
  }

  sendReaction(emoji: string) {
    this.send('reaction:send', { emoji });
  }

  spectateRoom(roomId: string, playerName: string) {
    this.send('room:spectate', { roomId, playerName });
  }

  joinPartyVoice(muted = false) {
    this.send('party_voice:join', { muted });
  }

  leavePartyVoice() {
    this.send('party_voice:leave');
  }

  updatePartyVoiceState(state: { muted?: boolean; speaking?: boolean }) {
    this.send('party_voice:state', state);
  }

  sendPartyVoiceSignal(
    toId: string,
    signalType: 'offer' | 'answer' | 'ice',
    payload: { sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit },
  ) {
    this.send('party_voice:signal', { toId, signalType, ...payload });
  }

  disconnect() {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }
}

export const gameSocket = new GameSocketClient();

export async function fetchLobbyRest(): Promise<LobbySnapshot | null> {
  try {
    const res = await fetch('/api/games/rooms');
    if (!res.ok) return null;
    return (await res.json()) as LobbySnapshot;
  } catch {
    return null;
  }
}
