import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Eye,
  Gamepad2,
  ListOrdered,
  Megaphone,
  Radio,
  Trophy,
  UserCircle2,
  Zap,
} from 'lucide-react';
import {
  getGameMeta,
  type GameId,
  type LobbySnapshot,
  type LocalPlayerProfile,
  type PlayMode,
  type RoomActionEvent,
  type RoomChatMessage,
  type RoomPlayer,
  type RoomReactionEvent,
  type RoomSummary,
  type VoiceParticipant,
  type VoiceSignalEvent,
} from './gameTypes';
import { fetchLobbyRest, gameSocket, type ConnectionState } from './lib/gameSocket';
import { useRoomVoice } from './hooks/useRoomVoice';
import { setSoundEnabled } from './lib/sound';
import {
  initTelegramMiniAppUI,
  isInsideTelegramMiniApp,
  syncTelegramProfile,
} from './lib/telegramWebApp';
import { PlayerAvatar } from './components/PlayerAvatar';
import { GameLobby } from './components/GameLobby';
import {
  LeaderboardView,
  ProfileView,
  RoomChatBox,
  RoomsView,
  WaitingRoomPanel,
} from './components/RoomPanels';
import { RoomVoiceBar } from './components/RoomVoiceBar';
import { LudoGame } from './games/LudoGame';
import { CarromGame } from './games/CarromGame';
import { SnakesGame } from './games/SnakesGame';
import { Connect4Game } from './games/Connect4Game';
import { TicTacToeGame } from './games/TicTacToeGame';
import { ReactionDuelGame } from './games/ReactionDuelGame';
import { QuizBattleGame } from './games/QuizBattleGame';
import {
  CommunityArena,
  type BoardThemeId,
  type DiceSkinId,
  type HubSection,
} from './components/CommunityArena';
import { AdminPanel } from './components/AdminPanel';

type ViewTab = 'lobby' | 'rooms' | 'hub' | 'leaderboard' | 'profile' | 'admin';

const PROFILE_KEY = 'playarena_profile_v1';

function loadOrCreateProfile(): LocalPlayerProfile {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalPlayerProfile>;
      if (parsed.id && parsed.name) {
        return {
          id: parsed.id,
          name: parsed.name,
          wins: typeof parsed.wins === 'number' ? parsed.wins : 0,
          games: typeof parsed.games === 'number' ? parsed.games : 0,
          streak: typeof parsed.streak === 'number' ? parsed.streak : 0,
          soundEnabled: parsed.soundEnabled !== false,
          telegramId: typeof parsed.telegramId === 'string' ? parsed.telegramId : undefined,
          username: typeof parsed.username === 'string' ? parsed.username : undefined,
          firstName: typeof parsed.firstName === 'string' ? parsed.firstName : undefined,
          lastName: typeof parsed.lastName === 'string' ? parsed.lastName : undefined,
          photoUrl: typeof parsed.photoUrl === 'string' ? parsed.photoUrl : undefined,
          isTelegramVerified: Boolean(parsed.isTelegramVerified),
        };
      }
    }
  } catch {
    // Ignore storage issues
  }
  const suffix = String(Math.floor(1000 + Math.random() * 9000));
  const created: LocalPlayerProfile = {
    id: `PL-${Date.now().toString(36).toUpperCase()}-${suffix}`,
    name: `Player-${suffix}`,
    wins: 0,
    games: 0,
    streak: 0,
    soundEnabled: true,
  };
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(created));
  } catch {
    // Ignore storage issues
  }
  return created;
}

interface ActiveSession {
  game: GameId;
  mode: PlayMode;
  players: RoomPlayer[];
  mySeat: number;
  room: RoomSummary | null;
  spectating?: boolean;
}

export default function App() {
  const [profile, setProfile] = useState<LocalPlayerProfile>(() => loadOrCreateProfile());
  const [tab, setTab] = useState<ViewTab>('lobby');
  const [connState, setConnState] = useState<ConnectionState>('connecting');
  const connStateRef = useRef<ConnectionState>('connecting');
  const [lobby, setLobby] = useState<LobbySnapshot>({
    onlineCount: 0,
    rooms: [],
    leaderboard: [],
    updatedAt: Date.now(),
  });
  const [activeSession, setActiveSession] = useState<ActiveSession | null>(null);
  const [lastEvent, setLastEvent] = useState<RoomActionEvent | null>(null);
  const [chat, setChat] = useState<RoomChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [voicePeers, setVoicePeers] = useState<VoiceParticipant[]>([]);
  const [voiceSignal, setVoiceSignal] = useState<VoiceSignalEvent | null>(null);
  const [partyPeers, setPartyPeers] = useState<VoiceParticipant[]>([]);
  const [partySignal, setPartySignal] = useState<VoiceSignalEvent | null>(null);
  const [reactions, setReactions] = useState<RoomReactionEvent[]>([]);
  const [hubSection, setHubSection] = useState<HubSection>('rewards');
  const [activeTheme, setActiveTheme] = useState<BoardThemeId>('royal');
  const [activeDiceSkin, setActiveDiceSkin] = useState<DiceSkinId>('ivory');
  const [rematchKey, setRematchKey] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [dismissedAnnouncement, setDismissedAnnouncement] = useState<string | null>(null);
  const [insideTelegram] = useState<boolean>(() => isInsideTelegramMiniApp());
  const profileRef = useRef<LocalPlayerProfile>(profile);
  profileRef.current = profile;
  const pendingRoomJoinRef = useRef<string | null>(null);
  const secretTapCountRef = useRef(0);
  const secretTapTimerRef = useRef<number | null>(null);

  const persistProfile = useCallback((next: LocalPlayerProfile) => {
    setProfile(next);
    setSoundEnabled(next.soundEnabled);
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage issues
    }
  }, []);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((curr) => (curr === msg ? null : curr)), 3500);
  }, []);

  useEffect(() => {
    setSoundEnabled(profile.soundEnabled);
  }, [profile.soundEnabled]);

  // Initial REST auto-fetch, Telegram Mini App profile sync, deep links & WebSocket
  useEffect(() => {
    let active = true;
    initTelegramMiniAppUI();

    const params = new URLSearchParams(window.location.search);
    const paramTab = params.get('tab')?.toLowerCase() || '';
    const paramGame = params.get('game')?.toLowerCase() || '';
    const paramRoom = params.get('room')?.trim().toUpperCase() || '';
    const validGames = new Set<GameId>(['ludo', 'carrom', 'snakes', 'connect4', 'tictactoe', 'reaction', 'quiz']);

    if (paramTab === 'admin' || paramTab === 'owner') {
      setTab('admin');
    } else if (paramTab === 'hub' || paramTab === 'clans' || paramTab === 'tourneys' || paramTab === 'voice') {
      setTab('hub');
      if (paramTab === 'clans' || paramTab === 'tourneys' || paramTab === 'voice') setHubSection(paramTab);
    } else if (paramRoom) {
      pendingRoomJoinRef.current = paramRoom;
    } else if (validGames.has(paramGame as GameId)) {
      const targetGame = paramGame as GameId;
      const isFour = targetGame === 'ludo' || targetGame === 'snakes';
      const p = profileRef.current;
      const meSeat: RoomPlayer = {
        id: p.id,
        name: p.name,
        seat: 0,
        connected: true,
        ...(p.telegramId ? { telegramId: p.telegramId } : {}),
        ...(p.username ? { username: p.username } : {}),
        ...(p.photoUrl ? { photoUrl: p.photoUrl } : {}),
      };
      setActiveSession({
        game: targetGame,
        mode: 'bot',
        players: isFour
          ? [
              meSeat,
              { id: 'BOT-1', name: 'Aarav Bot', seat: 1, isBot: true, connected: true },
              { id: 'BOT-2', name: 'Meera Bot', seat: 2, isBot: true, connected: true },
              { id: 'BOT-3', name: 'Kabir Bot', seat: 3, isBot: true, connected: true },
            ]
          : [meSeat, { id: 'BOT-1', name: 'Smart Bot', seat: 1, isBot: true, connected: true }],
        mySeat: 0,
        room: null,
      });
    }

    syncTelegramProfile().then((tgUser) => {
      if (!active || !tgUser) return;
      const curr = profileRef.current;
      const next: LocalPlayerProfile = {
        ...curr,
        id: `TG-${tgUser.id}`,
        name: tgUser.displayName,
        telegramId: tgUser.id,
        username: tgUser.username,
        firstName: tgUser.firstName,
        lastName: tgUser.lastName,
        photoUrl: tgUser.photoUrl,
        isTelegramVerified: true,
      };
      persistProfile(next);
      gameSocket.updateIdentity(next.id, next.name, {
        telegramId: next.telegramId,
        username: next.username,
        photoUrl: next.photoUrl,
      });
      // Refresh seat 0 card inside any already-open instant vs-bot session
      setActiveSession((prev) => {
        if (!prev || prev.mode !== 'bot') return prev;
        return {
          ...prev,
          players: prev.players.map((pl) =>
            pl.seat === 0 && !pl.isBot
              ? {
                  ...pl,
                  id: next.id,
                  name: next.name,
                  telegramId: next.telegramId,
                  username: next.username,
                  photoUrl: next.photoUrl,
                }
              : pl,
          ),
        };
      });
    });

    fetchLobbyRest().then((snap) => {
      if (active && snap) setLobby(snap);
    });

    gameSocket.connect(
      profile.id,
      profile.name,
      {
        onConnectionChange: (s) => {
          connStateRef.current = s;
          setConnState(s);
          if (s === 'connected' && pendingRoomJoinRef.current) {
            const code = pendingRoomJoinRef.current;
            pendingRoomJoinRef.current = null;
            gameSocket.joinRoom(code, profileRef.current.name);
          }
        },
        onWelcome: (_serverId, snap) => setLobby(snap),
        onLobbyUpdate: (snap) => setLobby(snap),
        onRoomJoined: ({ room, history, chat: roomChat, voicePeers: vp, spectating }) => {
          const me = room.players.find((p) => p.id === profileRef.current.id);
          setActiveSession({
            game: room.game,
            mode: 'online',
            players: room.players,
            mySeat: me?.seat ?? 0,
            room,
            spectating: Boolean(spectating),
          });
          setChat(roomChat);
          setVoicePeers(Array.isArray(vp) ? vp : []);
          setLastEvent(history.length > 0 ? history[history.length - 1] : null);
        },
        onRoomState: ({ room, chat: roomChat, voicePeers: vp }) => {
          setChat(roomChat);
          if (Array.isArray(vp)) setVoicePeers(vp);
          setActiveSession((prev) => {
            if (!prev || prev.mode !== 'online' || prev.room?.id !== room.id) return prev;
            const me = room.players.find((p) => p.id === profileRef.current.id);
            return {
              ...prev,
              players: room.players,
              mySeat: me?.seat ?? prev.mySeat,
              room,
            };
          });
        },
        onRoomRematch: (room) => {
          setLastEvent(null);
          setRematchKey((k) => k + 1);
          setActiveSession((prev) =>
            prev && prev.room?.id === room.id
              ? { ...prev, room, players: room.players }
              : prev,
          );
        },
        onGameEvent: (ev) => {
          setLastEvent(ev);
        },
        onChatMessage: (msg) => {
          setChat((prev) => [...prev.slice(-39), msg]);
        },
        onVoicePeers: (peers) => {
          setVoicePeers(peers);
        },
        onVoiceSignal: (signal) => {
          setVoiceSignal({ ...signal });
        },
        onReaction: (reaction) => {
          setReactions((prev) => [...prev.slice(-7), reaction]);
          window.setTimeout(() => {
            setReactions((prev) => prev.filter((r) => r.id !== reaction.id));
          }, 2600);
        },
        onPartyVoicePeers: (peers) => {
          setPartyPeers(peers);
        },
        onPartyVoiceSignal: (signal) => {
          setPartySignal({ ...signal });
        },
        onError: (msg) => showNotice(msg),
      },
      {
        telegramId: profile.telegramId,
        username: profile.username,
        photoUrl: profile.photoUrl,
      },
    );

    // Periodic fallback auto-fetch when offline/reconnecting
    const poll = window.setInterval(() => {
      if (connStateRef.current === 'connected') {
        gameSocket.fetchLobby();
      } else {
        fetchLobbyRest().then((snap) => {
          if (active && snap) setLobby(snap);
        });
      }
    }, 15000);

    return () => {
      active = false;
      window.clearInterval(poll);
      gameSocket.disconnect();
    };
    // Connect once for player session; identity updates go via updateIdentity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveName = (nextName: string) => {
    const updated = { ...profile, name: nextName };
    persistProfile(updated);
    gameSocket.updateIdentity(updated.id, updated.name, {
      telegramId: updated.telegramId,
      username: updated.username,
      photoUrl: updated.photoUrl,
    });
  };

  const handleToggleSound = () => {
    persistProfile({ ...profile, soundEnabled: !profile.soundEnabled });
  };

  const handleQuickMatch = (game: GameId) => {
    if (connState !== 'connected') {
      showNotice('Connecting to live server — starting instant bot match instead.');
      handlePlayLocalOrBot(game, 'bot');
      return;
    }
    gameSocket.quickMatch(game, profile.name);
  };

  const handleCreateRoom = (game: GameId, maxPlayers: number, isPrivate: boolean) => {
    if (connState !== 'connected') {
      showNotice('Live server still connecting. Try again in a moment.');
      return;
    }
    gameSocket.createRoom(game, maxPlayers, isPrivate, profile.name);
  };

  const handleJoinRoom = (roomIdOrCode: string) => {
    if (connState !== 'connected') {
      showNotice('Live server still connecting. Try again in a moment.');
      return;
    }
    gameSocket.joinRoom(roomIdOrCode, profile.name);
  };

  const handleSpectateRoom = (roomId: string) => {
    if (connState !== 'connected') {
      showNotice('Live server still connecting.');
      return;
    }
    gameSocket.spectateRoom(roomId, profile.name);
  };

  const handlePlayLocalOrBot = (game: GameId, mode: 'bot' | 'local') => {
    const isFour = game === 'ludo' || game === 'snakes';
    const meSeat: RoomPlayer = {
      id: profile.id,
      name: mode === 'bot' ? profile.name : 'Player 1',
      seat: 0,
      connected: true,
      ...(mode === 'bot' && profile.telegramId ? { telegramId: profile.telegramId } : {}),
      ...(mode === 'bot' && profile.username ? { username: profile.username } : {}),
      ...(mode === 'bot' && profile.photoUrl ? { photoUrl: profile.photoUrl } : {}),
    };
    const players: RoomPlayer[] = isFour
      ? mode === 'bot'
        ? [
            meSeat,
            { id: 'BOT-1', name: 'Aarav Bot', seat: 1, isBot: true, connected: true },
            { id: 'BOT-2', name: 'Meera Bot', seat: 2, isBot: true, connected: true },
            { id: 'BOT-3', name: 'Kabir Bot', seat: 3, isBot: true, connected: true },
          ]
        : [
            { id: 'L-0', name: 'Player 1', seat: 0, connected: true },
            { id: 'L-1', name: 'Player 2', seat: 1, connected: true },
            { id: 'L-2', name: 'Player 3', seat: 2, connected: true },
            { id: 'L-3', name: 'Player 4', seat: 3, connected: true },
          ]
      : [
          meSeat,
          {
            id: mode === 'bot' ? 'BOT-1' : 'L-1',
            name: mode === 'bot' ? 'Smart Bot' : 'Player 2',
            seat: 1,
            isBot: mode === 'bot',
            connected: true,
          },
        ];

    setLastEvent(null);
    setChat([]);
    setVoicePeers([]);
    setVoiceSignal(null);
    setRematchKey((k) => k + 1);
    setActiveSession({
      game,
      mode,
      players,
      mySeat: 0,
      room: null,
    });
  };

  const handleLeaveSession = () => {
    if (activeSession?.mode === 'online') {
      gameSocket.leaveRoom();
    }
    setActiveSession(null);
    setLastEvent(null);
    setChat([]);
    setVoicePeers([]);
    setVoiceSignal(null);
  };

  const handleLocalVoiceNote = useCallback(
    (audioDataUrl: string, durationSec: number) => {
      const msg: RoomChatMessage = {
        id: `LV-${Date.now().toString(36)}`,
        senderId: profileRef.current.id,
        senderName: profileRef.current.name,
        text: `Voice message (${durationSec}s)`,
        timestamp: Date.now(),
        kind: 'voice',
        audioDataUrl,
        audioDurationSec: durationSec,
      };
      setChat((prev) => [...prev.slice(-19), msg]);
    },
    [],
  );

  const onlineRoomId = activeSession?.mode === 'online' ? activeSession.room?.id ?? null : null;
  const voice = useRoomVoice(
    onlineRoomId,
    profile.id,
    voicePeers,
    voiceSignal,
    handleLocalVoiceNote,
  );

  const handleFinish = useCallback(
    (winnerSeat: number) => {
      if (activeSession?.mode === 'online') {
        gameSocket.finishGame(winnerSeat);
      }
      if (winnerSeat >= 0) {
        const didWin =
          activeSession?.mode === 'local'
            ? false
            : winnerSeat === activeSession?.mySeat;
        if (activeSession?.mode !== 'local') {
          persistProfile({
            ...profile,
            games: profile.games + 1,
            wins: profile.wins + (didWin ? 1 : 0),
            streak: didWin ? profile.streak + 1 : 0,
          });
        }
      }
    },
    [activeSession, profile, persistProfile],
  );

  const handleRematch = () => {
    if (activeSession?.mode === 'online') {
      gameSocket.rematch();
    } else {
      setRematchKey((k) => k + 1);
    }
  };

  const handleSendAction = (action: string, payload: Record<string, unknown>) => {
    gameSocket.sendAction(action, payload);
  };

  const handleRefreshLobby = () => {
    if (connState === 'connected') {
      gameSocket.fetchLobby();
    } else {
      fetchLobbyRest().then((snap) => snap && setLobby(snap));
    }
  };

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim()) return;
    gameSocket.sendChat(chatInput.trim());
    setChatInput('');
  };

  const connLabel =
    connState === 'connected'
      ? 'Live'
      : connState === 'reconnecting'
        ? 'Reconnecting'
        : connState === 'connecting'
          ? 'Connecting'
          : 'Offline';

  const renderActiveGame = () => {
    if (!activeSession) return null;
    if (activeSession.mode === 'online' && activeSession.room?.status === 'waiting') {
      return (
        <div className="space-y-4">
          <RoomVoiceBar voice={voice} peers={voicePeers} myPlayerId={profile.id} />
          <WaitingRoomPanel
            room={activeSession.room}
            myPlayerId={profile.id}
            onStart={(fill) => gameSocket.startRoom(fill)}
            onLeave={handleLeaveSession}
            chat={chat}
            onSendChat={(text) => gameSocket.sendChat(text)}
          />
        </div>
      );
    }

    const commonProps = {
      mode: activeSession.mode,
      players: activeSession.players,
      mySeat: activeSession.mySeat,
      lastEvent,
      onSendAction: handleSendAction,
      onFinish: handleFinish,
      onRematch: handleRematch,
      rematchKey,
    };

    const themeFrameClass =
      activeTheme === 'wood'
        ? 'rounded-3xl bg-gradient-to-br from-amber-950/90 via-stone-900 to-amber-900/80 p-2 sm:p-3 border border-amber-700/40'
        : activeTheme === 'emerald'
          ? 'rounded-3xl bg-gradient-to-br from-emerald-950/90 via-teal-950 to-emerald-900/80 p-2 sm:p-3 border border-emerald-600/40'
          : activeTheme === 'neon'
            ? 'rounded-3xl bg-gradient-to-br from-slate-950 via-fuchsia-950/70 to-indigo-950 p-2 sm:p-3 border border-fuchsia-500/40 shadow-[0_0_24px_rgba(192,38,211,0.2)]'
            : '';

    return (
      <div className="space-y-4 relative">
        {/* Live Floating Emoji Reactions */}
        {reactions.length > 0 && (
          <div className="pointer-events-none fixed inset-x-0 top-20 z-40 flex flex-col items-center gap-1.5">
            {reactions.map((r) => (
              <div
                key={r.id}
                className="inline-flex items-center gap-1.5 rounded-full bg-stone-900/90 px-3.5 py-1.5 text-sm font-bold text-white shadow-lg animate-bounce"
              >
                <span className="text-lg">{r.emoji}</span>
                <span className="text-xs text-amber-300">{r.senderName}</span>
              </div>
            ))}
          </div>
        )}

        {activeSession.spectating && (
          <div className="flex items-center gap-2 rounded-xl border border-indigo-300 bg-indigo-50 px-4 py-2 text-xs font-bold text-indigo-900">
            <Eye className="w-4 h-4 shrink-0" />
            <span>Spectator Mode — Watching live match (actions disabled)</span>
          </div>
        )}

        {activeSession.mode === 'online' && (
          <RoomVoiceBar voice={voice} peers={voicePeers} myPlayerId={profile.id} />
        )}

        <div className={`${themeFrameClass} ${activeSession.spectating ? 'pointer-events-none' : ''}`}>
          {activeSession.game === 'ludo' && <LudoGame {...commonProps} />}
          {activeSession.game === 'carrom' && <CarromGame {...commonProps} />}
          {activeSession.game === 'snakes' && <SnakesGame {...commonProps} />}
          {activeSession.game === 'connect4' && <Connect4Game {...commonProps} />}
          {activeSession.game === 'tictactoe' && <TicTacToeGame {...commonProps} />}
          {activeSession.game === 'reaction' && <ReactionDuelGame {...commonProps} />}
          {activeSession.game === 'quiz' && <QuizBattleGame {...commonProps} />}
        </div>

        {/* Compact Quick Reactions & Push-to-Talk Bar during Online Matches */}
        {activeSession.mode === 'online' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-stone-200 bg-white px-3 py-2 shadow-sm">
            <div className="flex items-center gap-1.5">
              {['😂', '🔥', '👏', '😎', 'GG'].map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => gameSocket.sendReaction(emoji)}
                  className="min-w-[36px] h-9 rounded-xl bg-stone-100 hover:bg-amber-100 text-sm font-bold transition active:scale-90 px-2"
                >
                  {emoji}
                </button>
              ))}
            </div>
            <button
              type="button"
              onMouseDown={() => {
                if (!voice.inVoice) void voice.joinVoice();
                else if (voice.muted) voice.toggleMute();
              }}
              onMouseUp={() => {
                if (voice.inVoice && !voice.muted) voice.toggleMute();
              }}
              onTouchStart={() => {
                if (!voice.inVoice) void voice.joinVoice();
                else if (voice.muted) voice.toggleMute();
              }}
              onTouchEnd={() => {
                if (voice.inVoice && !voice.muted) voice.toggleMute();
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-800 active:bg-emerald-600 select-none"
            >
              Hold to Talk
            </button>
          </div>
        )}

        {activeSession.mode === 'online' ? (
          <div className="max-w-md">
            <RoomChatBox
              chat={chat}
              chatInput={chatInput}
              setChatInput={setChatInput}
              onSend={handleSendChat}
            />
          </div>
        ) : (
          <div className="max-w-md space-y-3">
            <RoomVoiceBar voice={voice} peers={voicePeers} myPlayerId={profile.id} isOnline={false} />
            {chat.length > 0 && (
              <RoomChatBox
                chat={chat}
                chatInput={chatInput}
                setChatInput={setChatInput}
                onSend={(e) => {
                  e.preventDefault();
                  if (!chatInput.trim()) return;
                  setChat((prev) => [
                    ...prev.slice(-19),
                    {
                      id: `LT-${Date.now().toString(36)}`,
                      senderId: profile.id,
                      senderName: profile.name,
                      text: chatInput.trim(),
                      timestamp: Date.now(),
                    },
                  ]);
                  setChatInput('');
                }}
              />
            )}
          </div>
        )}
      </div>
    );
  };

  const navItems: Array<{ id: ViewTab; label: string; icon: typeof Gamepad2 }> = [
    { id: 'lobby', label: 'Lobby', icon: Gamepad2 },
    { id: 'rooms', label: 'Rooms', icon: Radio },
    { id: 'hub', label: 'Hub', icon: Trophy },
    { id: 'leaderboard', label: 'Ranks', icon: ListOrdered },
    { id: 'profile', label: 'Profile', icon: UserCircle2 },
  ];

  const handleBrandClick = () => {
    if (activeSession) {
      handleLeaveSession();
      setTab('lobby');
      return;
    }
    // Silent 5-tap secret entry to the auth-locked Admin Panel (invisible to normal users)
    secretTapCountRef.current += 1;
    if (secretTapTimerRef.current !== null) window.clearTimeout(secretTapTimerRef.current);
    if (secretTapCountRef.current >= 5) {
      secretTapCountRef.current = 0;
      setTab('admin');
      return;
    }
    secretTapTimerRef.current = window.setTimeout(() => {
      secretTapCountRef.current = 0;
    }, 2200);
    setTab('lobby');
  };

  return (
    <div className="min-h-screen bg-[#F6F5F1] text-stone-900 flex flex-col">
      {/* 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#F6F5F1]/95 backdrop-blur border-b border-stone-200">
        <div className="max-w-[1200px] mx-auto h-16 px-4 sm:px-6 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={handleBrandClick}
            className="text-xl font-bold tracking-tight text-stone-900 whitespace-nowrap shrink-0"
          >
            PlayArena
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (activeSession) handleLeaveSession();
                  setTab(item.id);
                }}
                className={`whitespace-nowrap shrink-0 transition-colors pb-0.5 ${
                  !activeSession && tab === item.id
                    ? 'text-blue-800 border-b-2 border-blue-700'
                    : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (activeSession) handleLeaveSession();
                setTab('profile');
              }}
              aria-label="Open Profile"
              className="hidden sm:inline-flex items-center gap-2 rounded-full pr-2.5 py-0.5 pl-0.5 bg-white border border-stone-200 hover:border-blue-400 transition-colors"
            >
              <PlayerAvatar name={profile.name} photoUrl={profile.photoUrl} size="xs" />
              <span className="text-xs font-semibold text-stone-800 max-w-[96px] truncate">
                {profile.username ? `@${profile.username}` : profile.name}
              </span>
            </button>
            <button
              type="button"
              onClick={() => handleQuickMatch('ludo')}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-lg bg-blue-700 text-white hover:bg-blue-800 whitespace-nowrap shrink-0 transition-colors"
            >
              <Zap className="w-3.5 h-3.5" />
              Quick Match
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-[1200px] mx-auto px-4 sm:px-6 py-6 sm:py-8 pb-24 md:pb-12 space-y-6">
        {lobby.announcement && lobby.announcement !== dismissedAnnouncement && (
          <div className="bg-blue-700 text-white rounded-xl px-4 py-3 text-sm flex items-center justify-between gap-3 shadow-sm">
            <div className="flex items-center gap-2.5 min-w-0">
              <Megaphone className="w-4 h-4 shrink-0 text-amber-300" />
              <span className="font-medium break-words">{lobby.announcement}</span>
            </div>
            <button
              type="button"
              onClick={() => setDismissedAnnouncement(lobby.announcement || null)}
              className="text-xs font-semibold underline shrink-0 text-blue-100 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        )}

        {notice && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-sm text-amber-900 flex items-center justify-between gap-4">
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-xs font-semibold underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {activeSession ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleLeaveSession}
                className="min-h-[38px] inline-flex items-center gap-1.5 text-sm font-medium text-stone-700 hover:text-stone-900"
              >
                <ArrowLeft className="w-4 h-4" />
                Back to Lobby
              </button>
              <div className="text-xs text-stone-500 font-medium tabular-nums">
                {getGameMeta(activeSession.game).title}
                <span aria-hidden="true"> · </span>
                {activeSession.mode === 'online'
                  ? `Room ${activeSession.room?.code || ''} · ${connLabel}`
                  : activeSession.mode === 'bot'
                    ? 'vs Smart Bot'
                    : 'Local Pass & Play'}
              </div>
            </div>
            {renderActiveGame()}
          </div>
        ) : (
          <>
            {tab === 'lobby' && (
              <GameLobby
                profile={profile}
                onlineCount={lobby.onlineCount}
                openRooms={lobby.rooms}
                disabledGames={lobby.disabledGames || []}
                insideTelegram={insideTelegram}
                onQuickMatch={handleQuickMatch}
                onPlayBot={(g) => handlePlayLocalOrBot(g, 'bot')}
                onPlayLocal={(g) => handlePlayLocalOrBot(g, 'local')}
                onOpenRooms={() => setTab('rooms')}
                onOpenHub={(sec) => {
                  setHubSection(sec);
                  setTab('hub');
                }}
              />
            )}
            {tab === 'rooms' && (
              <RoomsView
                rooms={lobby.rooms}
                onlineCount={lobby.onlineCount}
                connectionLabel={connLabel}
                onRefresh={handleRefreshLobby}
                onCreateRoom={handleCreateRoom}
                onJoinRoom={handleJoinRoom}
                onSpectateRoom={handleSpectateRoom}
                onQuickMatch={handleQuickMatch}
              />
            )}
            {tab === 'hub' && (
              <CommunityArena
                playerId={profile.id}
                playerName={profile.name}
                username={profile.username}
                initialSection={hubSection}
                activeTheme={activeTheme}
                activeDiceSkin={activeDiceSkin}
                onThemeChange={setActiveTheme}
                onDiceSkinChange={setActiveDiceSkin}
                partyPeers={partyPeers}
                partySignal={partySignal}
              />
            )}
            {tab === 'leaderboard' && (
              <LeaderboardView
                entries={lobby.leaderboard}
                onRefresh={handleRefreshLobby}
              />
            )}
            {tab === 'profile' && (
              <ProfileView
                profile={profile}
                onSaveName={handleSaveName}
                onToggleSound={handleToggleSound}
              />
            )}
            {tab === 'admin' && <AdminPanel onLobbyRefresh={handleRefreshLobby} />}
          </>
        )}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white border-t border-stone-200 grid grid-cols-5 h-14">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = !activeSession && tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (activeSession) handleLeaveSession();
                setTab(item.id);
              }}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                active ? 'text-blue-700' : 'text-stone-500'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
