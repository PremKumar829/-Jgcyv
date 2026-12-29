import { useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Eye,
  Lock,
  Pause,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  GAME_CATALOG,
  getGameMeta,
  type GameId,
  type LeaderboardEntry,
  type LocalPlayerProfile,
  type RoomChatMessage,
  type RoomSummary,
} from '../gameTypes';
import { PlayerAvatar } from './PlayerAvatar';

interface RoomsViewProps {
  rooms: RoomSummary[];
  onlineCount: number;
  connectionLabel: string;
  onRefresh: () => void;
  onCreateRoom: (game: GameId, maxPlayers: number, isPrivate: boolean) => void;
  onJoinRoom: (roomIdOrCode: string) => void;
  onSpectateRoom?: (roomId: string) => void;
  onQuickMatch: (game: GameId) => void;
}

export function RoomsView({
  rooms,
  onlineCount,
  connectionLabel,
  onRefresh,
  onCreateRoom,
  onJoinRoom,
  onSpectateRoom,
  onQuickMatch,
}: RoomsViewProps) {
  const [game, setGame] = useState<GameId>('ludo');
  const [maxPlayers, setMaxPlayers] = useState(4);
  const [isPrivate, setIsPrivate] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [filter, setFilter] = useState<'all' | GameId>('all');

  const filtered = filter === 'all' ? rooms : rooms.filter((r) => r.game === filter);

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase();
    if (!cleaned) return;
    onJoinRoom(cleaned);
    setJoinCode('');
  };

  const canChooseFour = game === 'ludo' || game === 'snakes';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] gap-6 items-start">
      <div className="space-y-6">
        {/* Create Room */}
        <section className="bg-white border border-stone-200 rounded-2xl p-5 space-y-4">
          <h2 className="text-lg font-semibold text-stone-900">Create a Room</h2>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-stone-700">Game</label>
            <select
              value={game}
              onChange={(e) => {
                const next = e.target.value as GameId;
                setGame(next);
                if (next !== 'ludo' && next !== 'snakes') setMaxPlayers(2);
              }}
              className="w-full min-h-[40px] px-3 py-2 text-sm border border-stone-300 rounded-lg bg-white text-stone-900 focus:outline-none focus:ring-2 focus:ring-emerald-900/20"
            >
              {GAME_CATALOG.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          </div>

          {canChooseFour && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-stone-700">Seats</label>
              <div className="grid grid-cols-3 gap-2">
                {[2, 3, 4].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setMaxPlayers(n)}
                    className={`min-h-[38px] text-xs font-semibold rounded-lg border transition-colors ${
                      maxPlayers === n
                        ? 'bg-emerald-900 border-emerald-900 text-white'
                        : 'bg-white border-stone-300 text-stone-700 hover:bg-stone-50'
                    }`}
                  >
                    {n} Players
                  </button>
                ))}
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-sm text-stone-700 cursor-pointer">
            <input
              type="checkbox"
              checked={isPrivate}
              onChange={(e) => setIsPrivate(e.target.checked)}
              className="accent-emerald-900"
            />
            Private room (join by code only)
          </label>

          <button
            type="button"
            onClick={() => onCreateRoom(game, canChooseFour ? maxPlayers : 2, isPrivate)}
            className="w-full min-h-[44px] px-4 py-2 text-sm font-semibold rounded-xl bg-emerald-900 text-white hover:bg-emerald-800"
          >
            Create Room
          </button>
        </section>

        {/* Join by Code */}
        <form
          onSubmit={handleJoinSubmit}
          className="bg-white border border-stone-200 rounded-2xl p-5 space-y-3"
        >
          <h3 className="text-base font-semibold text-stone-900">Join by Code</h3>
          <div className="flex gap-2">
            <input
              type="text"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              placeholder="e.g. A7K9P2"
              maxLength={12}
              className="flex-1 min-h-[40px] px-3 py-2 text-sm font-mono uppercase border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-900/20"
            />
            <button
              type="submit"
              className="min-h-[40px] px-4 py-2 text-sm font-semibold rounded-lg bg-stone-900 text-white hover:bg-stone-800 whitespace-nowrap"
            >
              Join
            </button>
          </div>
        </form>
      </div>

      {/* Live Auto-Fetched Rooms List */}
      <section className="bg-white border border-stone-200 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-stone-900">Live Rooms</h2>
            <p className="text-xs text-stone-500 mt-0.5 tabular-nums">
              {connectionLabel} · {onlineCount} online · Auto-synced
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-stone-300 rounded-lg text-stone-700 hover:bg-stone-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        {/* Interactive filter bar */}
        <div className="px-5 py-3 border-b border-stone-100 flex items-center gap-1 overflow-x-auto">
          {(['all', 'ludo', 'carrom', 'snakes', 'connect4', 'tictactoe', 'reaction', 'quiz'] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                filter === key
                  ? 'bg-stone-900 text-white'
                  : 'text-stone-600 hover:bg-stone-100'
              }`}
            >
              {key === 'all' ? 'All Games' : getGameMeta(key).title}
            </button>
          ))}
        </div>

        <div className="divide-y divide-stone-100">
          {filtered.map((room) => {
            const meta = getGameMeta(room.game);
            const full = room.players.length >= room.maxPlayers;
            return (
              <div
                key={room.id}
                className="px-5 py-4 flex flex-wrap items-center justify-between gap-4"
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-stone-900 flex items-center gap-2">
                    <span>{meta.title}</span>
                    <span className="font-mono text-xs text-stone-500">#{room.code}</span>
                    {room.locked && (
                      <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                        <Lock className="w-2.5 h-2.5" /> Locked
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-stone-500 mt-0.5 tabular-nums">
                    Host: {room.hostName} · {room.players.length}/{room.maxPlayers} players ·{' '}
                    {room.status === 'waiting' ? 'Waiting' : room.status === 'playing' ? 'In Progress' : 'Finished'}
                    {(room.spectatorCount || 0) > 0 ? ` · ${room.spectatorCount} watching` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {room.status === 'playing' && onSpectateRoom && (
                    <button
                      type="button"
                      onClick={() => onSpectateRoom(room.id)}
                      className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-indigo-300 bg-indigo-50 text-indigo-800 hover:bg-indigo-100 whitespace-nowrap"
                    >
                      <Eye className="w-3.5 h-3.5" /> Spectate
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={room.status !== 'waiting' || full || Boolean(room.locked)}
                    onClick={() => onJoinRoom(room.id)}
                    className="min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg bg-emerald-900 text-white hover:bg-emerald-800 disabled:opacity-40 whitespace-nowrap"
                  >
                    {room.locked ? 'Locked' : room.status === 'waiting' && !full ? 'Join Table' : full ? 'Full' : 'In Play'}
                  </button>
                </div>
              </div>
            );
          })}

          {filtered.length === 0 && (
            <div className="px-5 py-12 text-center space-y-3">
              <p className="text-sm text-stone-600">
                No open tables found for this filter yet.
              </p>
              <button
                type="button"
                onClick={() => onQuickMatch(filter === 'all' ? 'ludo' : filter)}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-900 text-white hover:bg-emerald-800"
              >
                Auto-Match &amp; Start Table
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

interface WaitingRoomPanelProps {
  room: RoomSummary;
  myPlayerId: string;
  onStart: (fillWithBots: boolean) => void;
  onLeave: () => void;
  chat: RoomChatMessage[];
  onSendChat: (text: string) => void;
}

export function WaitingRoomPanel({
  room,
  myPlayerId,
  onStart,
  onLeave,
  chat,
  onSendChat,
}: WaitingRoomPanelProps) {
  const [copied, setCopied] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const meta = getGameMeta(room.game);
  const isHost = room.hostId === myPlayerId;

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim()) return;
    onSendChat(chatInput.trim());
    setChatInput('');
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-6 items-start">
      <section className="bg-white border border-stone-200 rounded-2xl p-6 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="text-xs text-stone-500">Waiting Room · {room.isPrivate ? 'Private' : 'Public'}</div>
            <h2 className="text-2xl font-bold text-stone-900 mt-0.5">{meta.title}</h2>
          </div>

          <button
            type="button"
            onClick={copyCode}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-mono font-semibold border border-stone-300 rounded-xl bg-stone-50 text-stone-900 hover:bg-stone-100"
          >
            {room.code}
            {copied ? <Check className="w-4 h-4 text-emerald-700" /> : <Copy className="w-4 h-4 text-stone-500" />}
          </button>
        </div>

        <p className="text-sm text-stone-600">
          Share code <span className="font-mono font-semibold text-stone-900">{room.code}</span> with friends to join live, or start immediately with a smart bot.
        </p>

        <div className="border-t border-stone-200 pt-4 space-y-2.5">
          <div className="text-xs font-semibold text-stone-700 tabular-nums">
            Players ({room.players.length}/{room.maxPlayers})
          </div>
          {room.players.map((p) => (
            <div
              key={p.id}
              className="flex items-center justify-between py-2.5 px-3 rounded-xl bg-stone-50 text-sm gap-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <PlayerAvatar name={p.name} photoUrl={p.photoUrl} size="sm" />
                <div className="min-w-0">
                  <div className="font-semibold text-stone-900 truncate">
                    Seat {p.seat + 1} · {p.name}
                    {p.id === room.hostId ? ' (Host)' : ''}
                  </div>
                  {(p.username || p.telegramId) && (
                    <div className="text-[11px] text-stone-500 truncate">
                      {p.username ? `@${p.username}` : ''}
                      {p.username && p.telegramId ? ' · ' : ''}
                      {p.telegramId ? `ID ${p.telegramId}` : ''}
                    </div>
                  )}
                </div>
              </div>
              <span className="text-xs text-stone-500 shrink-0">
                {p.isBot ? 'Bot' : p.connected ? 'Ready' : 'Reconnecting'}
              </span>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          {isHost ? (
            <>
              <button
                type="button"
                disabled={room.players.length < 2}
                onClick={() => onStart(false)}
                className="min-h-[44px] px-5 py-2.5 text-sm font-semibold rounded-xl bg-emerald-900 text-white hover:bg-emerald-800 disabled:opacity-40"
              >
                Start Match
              </button>
              <button
                type="button"
                onClick={() => onStart(true)}
                className="min-h-[44px] px-5 py-2.5 text-sm font-semibold rounded-xl border border-stone-300 bg-white text-stone-900 hover:bg-stone-50"
              >
                Start with Bot
              </button>
            </>
          ) : (
            <p className="text-sm text-stone-600">Waiting for host to start the match...</p>
          )}

          <button
            type="button"
            onClick={onLeave}
            className="min-h-[44px] px-4 py-2.5 text-sm font-medium text-red-700 hover:underline ml-auto"
          >
            Leave Room
          </button>
        </div>
      </section>

      <RoomChatBox chat={chat} chatInput={chatInput} setChatInput={setChatInput} onSend={handleSend} />
    </div>
  );
}

function VoiceMessageBubble({ message }: { message: RoomChatMessage }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);

  if (!message.audioDataUrl) return null;

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
    } else {
      el.play().catch(() => setPlaying(false));
    }
  };

  const handleDownload = () => {
    if (!message.audioDataUrl) return;
    const ext = message.audioDataUrl.includes('mp4')
      ? 'm4a'
      : message.audioDataUrl.includes('ogg')
        ? 'ogg'
        : 'webm';
    const a = document.createElement('a');
    a.href = message.audioDataUrl;
    a.download = `playarena-voice-${message.id}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const durLabel = `${message.audioDurationSec ?? 1}s`;

  return (
    <div className="space-y-1">
      <div className="text-xs font-semibold text-stone-900">{message.senderName}</div>
      <div className="flex items-center gap-2 rounded-xl bg-emerald-50 border border-emerald-200 px-2.5 py-2">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={playing ? 'Pause voice note' : 'Play voice note'}
          className="w-8 h-8 rounded-full bg-emerald-700 text-white hover:bg-emerald-800 inline-flex items-center justify-center shrink-0"
        >
          {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
        </button>
        <div className="flex-1 min-w-0 space-y-1">
          <div className="h-1.5 rounded-full bg-emerald-200 overflow-hidden">
            <div
              className="h-full bg-emerald-700 transition-all duration-100"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
          <div className="text-[11px] font-mono text-emerald-900 tabular-nums">
            Voice · {durLabel}
          </div>
        </div>
        <button
          type="button"
          onClick={handleDownload}
          aria-label="Download voice note"
          className="p-1.5 rounded-lg text-emerald-800 hover:bg-emerald-100 shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
        </button>
        <audio
          ref={audioRef}
          src={message.audioDataUrl}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setProgress(0);
          }}
          onTimeUpdate={(e) => {
            const el = e.currentTarget;
            if (el.duration && Number.isFinite(el.duration)) {
              setProgress(Math.min(1, el.currentTime / el.duration));
            }
          }}
          className="hidden"
        />
      </div>
    </div>
  );
}

export function RoomChatBox({
  chat,
  chatInput,
  setChatInput,
  onSend,
}: {
  chat: RoomChatMessage[];
  chatInput: string;
  setChatInput: (v: string) => void;
  onSend: (e: React.FormEvent) => void;
}) {
  return (
    <section className="bg-white border border-stone-200 rounded-2xl overflow-hidden flex flex-col max-h-[380px]">
      <div className="px-4 py-3 border-b border-stone-200 text-sm font-semibold text-stone-900">
        Table Chat
      </div>
      <div className="flex-1 overflow-y-auto p-4 space-y-2.5 min-h-[160px]">
        {chat.length === 0 ? (
          <p className="text-xs text-stone-500">Say hello or send a voice note to the table.</p>
        ) : (
          chat.map((m) =>
            m.kind === 'voice' && m.audioDataUrl ? (
              <VoiceMessageBubble key={m.id} message={m} />
            ) : (
              <div key={m.id} className="text-sm">
                <span className="font-semibold text-stone-900">{m.senderName}: </span>
                <span className="text-stone-700">{m.text}</span>
              </div>
            ),
          )
        )}
      </div>
      <form onSubmit={onSend} className="p-3 border-t border-stone-200 flex gap-2">
        <input
          type="text"
          value={chatInput}
          onChange={(e) => setChatInput(e.target.value)}
          placeholder="Message table..."
          maxLength={140}
          className="flex-1 min-h-[38px] px-3 py-1.5 text-sm border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-900/20"
        />
        <button
          type="submit"
          aria-label="Send message"
          className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg bg-stone-900 text-white hover:bg-stone-800"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </section>
  );
}

export function LeaderboardView({
  entries,
  onRefresh,
}: {
  entries: LeaderboardEntry[];
  onRefresh: () => void;
}) {
  return (
    <section className="bg-white border border-stone-200 rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b border-stone-200 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-stone-900">Leaderboard</h2>
          <p className="text-xs text-stone-500 mt-0.5">Live standings across completed online matches.</p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-stone-300 rounded-lg text-stone-700 hover:bg-stone-50"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {entries.length === 0 ? (
        <div className="px-6 py-12 text-center text-sm text-stone-600">
          Finish an online match to claim the top spot on the live leaderboard.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-stone-200 text-left text-xs font-semibold text-stone-500">
                <th className="py-3 px-6">Rank</th>
                <th className="py-3 px-4">Player</th>
                <th className="py-3 px-4">Favorite</th>
                <th className="py-3 px-4 text-right">Wins</th>
                <th className="py-3 px-4 text-right">Matches</th>
                <th className="py-3 px-6 text-right">Points</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {entries.map((entry, idx) => (
                <tr key={entry.playerId} className="hover:bg-stone-50">
                  <td className="py-3.5 px-6 font-mono tabular-nums font-semibold text-stone-900">
                    #{idx + 1}
                  </td>
                  <td className="py-3.5 px-4">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <PlayerAvatar name={entry.name} photoUrl={entry.photoUrl} size="sm" />
                      <div className="min-w-0">
                        <div className="font-medium text-stone-900 truncate">{entry.name}</div>
                        {entry.username && (
                          <div className="text-[11px] text-blue-700 truncate">@{entry.username}</div>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="py-3.5 px-4 text-stone-600">{getGameMeta(entry.favoriteGame).title}</td>
                  <td className="py-3.5 px-4 text-right font-mono tabular-nums text-stone-900">{entry.wins}</td>
                  <td className="py-3.5 px-4 text-right font-mono tabular-nums text-stone-600">{entry.games}</td>
                  <td className="py-3.5 px-6 text-right font-mono tabular-nums font-semibold text-emerald-900">
                    {entry.points}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function ProfileView({
  profile,
  onSaveName,
  onToggleSound,
}: {
  profile: LocalPlayerProfile;
  onSaveName: (nextName: string) => void;
  onToggleSound: () => void;
}) {
  const [nameInput, setNameInput] = useState(profile.name);
  const [saved, setSaved] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = nameInput.trim().slice(0, 22);
    if (cleaned.length < 2) return;
    onSaveName(cleaned);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1800);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[400px_minmax(0,1fr)] gap-6 items-start">
      <form
        onSubmit={handleSubmit}
        className="bg-white border border-stone-200 rounded-2xl p-6 space-y-5"
      >
        <div>
          <h2 className="text-xl font-bold text-stone-900">Player Profile</h2>
          <p className="text-xs text-stone-500 mt-0.5">
            Your display name and stats are saved automatically on this device.
          </p>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-stone-700">Display Name</label>
          <input
            type="text"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            maxLength={22}
            className="w-full min-h-[42px] px-3 py-2 text-sm border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-900/20"
          />
        </div>

        <div className="flex items-center justify-between py-2 border-t border-stone-100">
          <span className="text-sm font-medium text-stone-700">Sound Effects</span>
          <button
            type="button"
            onClick={onToggleSound}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-stone-300 rounded-lg text-stone-800 hover:bg-stone-50"
          >
            {profile.soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            {profile.soundEnabled ? 'On' : 'Muted'}
          </button>
        </div>

        <button
          type="submit"
          className="w-full min-h-[44px] px-4 py-2 text-sm font-semibold rounded-xl bg-emerald-900 text-white hover:bg-emerald-800"
        >
          {saved ? 'Saved!' : 'Save Display Name'}
        </button>
      </form>

      <section className="bg-white border border-stone-200 rounded-2xl p-6 space-y-5">
        <div className="flex items-center gap-4">
          <PlayerAvatar
            name={profile.name}
            photoUrl={profile.photoUrl}
            size="xl"
            ringColor={profile.isTelegramVerified ? '#2563EB' : '#D6D3D1'}
          />
          <div className="min-w-0 flex-1">
            <h3 className="text-lg font-bold text-stone-900 truncate">{profile.name}</h3>
            {profile.username && (
              <div className="text-sm font-medium text-blue-700 truncate">@{profile.username}</div>
            )}
            <div className="text-xs font-mono text-stone-500 mt-0.5 truncate">
              {profile.telegramId ? `Telegram User ID: ${profile.telegramId}` : `Player ID: ${profile.id}`}
            </div>
          </div>
        </div>

        {profile.isTelegramVerified && (
          <div className="flex items-center gap-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3.5 py-2.5">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>Verified via Telegram Mini App signature</span>
          </div>
        )}

        <div className="grid grid-cols-3 gap-4">
          <div className="bg-stone-50 rounded-xl p-4">
            <div className="text-xs text-stone-500">Wins</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-stone-900 mt-1">
              {profile.wins}
            </div>
          </div>
          <div className="bg-stone-50 rounded-xl p-4">
            <div className="text-xs text-stone-500">Matches</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-stone-900 mt-1">
              {profile.games}
            </div>
          </div>
          <div className="bg-stone-50 rounded-xl p-4">
            <div className="text-xs text-stone-500">Win Streak</div>
            <div className="text-2xl font-bold font-mono tabular-nums text-blue-700 mt-1">
              {profile.streak}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
