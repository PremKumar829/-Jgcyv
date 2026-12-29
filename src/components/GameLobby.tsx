import { useState } from 'react';
import { Bot, ChevronDown, ChevronUp, Gift, Headphones, Shield, ShieldCheck, Trophy, Users, Zap } from 'lucide-react';
import {
  GAME_CATALOG,
  type GameCatalogItem,
  type GameId,
  type LocalPlayerProfile,
  type RoomSummary,
} from '../gameTypes';
import { PlayerAvatar } from './PlayerAvatar';
import type { HubSection } from './CommunityArena';

interface GameLobbyProps {
  profile: LocalPlayerProfile;
  onlineCount: number;
  openRooms: RoomSummary[];
  disabledGames?: GameId[];
  insideTelegram: boolean;
  onQuickMatch: (game: GameId) => void;
  onPlayBot: (game: GameId) => void;
  onPlayLocal: (game: GameId) => void;
  onOpenRooms: () => void;
  onOpenHub?: (section: HubSection) => void;
}

export function GameLobby({
  profile,
  onlineCount,
  openRooms,
  disabledGames = [],
  insideTelegram,
  onQuickMatch,
  onPlayBot,
  onPlayLocal,
  onOpenRooms,
  onOpenHub,
}: GameLobbyProps) {
  const [expandedRules, setExpandedRules] = useState<GameId | null>(null);
  const waitingCount = openRooms.filter((r) => r.status === 'waiting').length;

  return (
    <div className="space-y-8">
      {/* Bold Ludo-King-Style Royal Blue Hero + Telegram Profile Card */}
      <section className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-6 items-stretch">
        <div className="flex flex-col justify-between rounded-3xl bg-gradient-to-br from-[#1E40AF] via-[#1D4ED8] to-[#0F2A6D] border-2 border-amber-300/60 p-6 sm:p-8 gap-6 text-white shadow-xl">
          <div className="space-y-3 max-w-2xl">
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight leading-[1.1]">
              Play Ludo &amp; Carrom live inside Telegram.
            </h1>
            <p className="text-sm sm:text-base text-blue-100 leading-relaxed">
              Launch classic multiplayer Ludo, Carrom Board, Snakes &amp; Ladders, Connect 4, and Tic-Tac-Toe with live rooms, smart bots, and automatic Telegram profile sync.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onQuickMatch('ludo')}
              className="min-h-[46px] inline-flex items-center gap-2 px-6 py-2.5 text-sm font-bold rounded-xl bg-gradient-to-b from-amber-300 to-amber-500 text-stone-950 shadow-lg hover:brightness-105 transition-all whitespace-nowrap shrink-0"
            >
              <Zap className="w-4 h-4" />
              Play Ludo Online
            </button>
            <button
              type="button"
              onClick={() => onPlayBot('ludo')}
              className="min-h-[46px] inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold rounded-xl bg-white/15 border border-white/30 text-white hover:bg-white/25 transition-colors whitespace-nowrap shrink-0"
            >
              <Bot className="w-4 h-4" />
              Ludo vs Bot
            </button>
            <button
              type="button"
              onClick={onOpenRooms}
              className="min-h-[46px] px-4 py-2.5 text-sm font-semibold text-amber-200 hover:underline whitespace-nowrap shrink-0"
            >
              {waitingCount} open {waitingCount === 1 ? 'room' : 'rooms'}
            </button>
          </div>

          <div className="border-t border-white/15 pt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-blue-100 tabular-nums">
            <span>{GAME_CATALOG.length} playable games</span>
            <span aria-hidden="true">·</span>
            <span>{onlineCount} {onlineCount === 1 ? 'player' : 'players'} online</span>
            <span aria-hidden="true">·</span>
            <span>{openRooms.length} live {openRooms.length === 1 ? 'table' : 'tables'}</span>
          </div>
        </div>

        {/* Telegram Player Identity Card */}
        <div className="rounded-3xl bg-white border-2 border-stone-200 p-6 flex flex-col justify-between gap-5 shadow-sm">
          <div className="flex items-center gap-4">
            <PlayerAvatar
              name={profile.name}
              photoUrl={profile.photoUrl}
              size="xl"
              ringColor={profile.isTelegramVerified ? '#2563EB' : '#D6D3D1'}
            />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-lg font-bold text-stone-900 truncate">{profile.name}</div>
              {profile.username ? (
                <div className="text-sm font-medium text-blue-700 truncate">@{profile.username}</div>
              ) : (
                <div className="text-xs text-stone-500">
                  {profile.isTelegramVerified ? 'No @username set' : 'Local guest profile'}
                </div>
              )}
              <div className="text-xs font-mono text-stone-600 truncate">
                {profile.telegramId ? `TG ID: ${profile.telegramId}` : `ID: ${profile.id}`}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-xl bg-stone-50 border border-stone-200 p-3 text-center">
              <div className="text-[11px] text-stone-500">Wins</div>
              <div className="text-xl font-bold font-mono tabular-nums text-stone-900">{profile.wins}</div>
            </div>
            <div className="rounded-xl bg-stone-50 border border-stone-200 p-3 text-center">
              <div className="text-[11px] text-stone-500">Matches</div>
              <div className="text-xl font-bold font-mono tabular-nums text-stone-900">{profile.games}</div>
            </div>
            <div className="rounded-xl bg-stone-50 border border-stone-200 p-3 text-center">
              <div className="text-[11px] text-stone-500">Streak</div>
              <div className="text-xl font-bold font-mono tabular-nums text-blue-700">{profile.streak}</div>
            </div>
          </div>

          {profile.isTelegramVerified ? (
            <div className="flex items-center gap-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3.5 py-2.5">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Telegram profile, photo &amp; User ID synced</span>
            </div>
          ) : (
            <div className="text-xs text-stone-600 bg-blue-50/70 border border-blue-200 rounded-xl px-3.5 py-2.5 leading-relaxed">
              {insideTelegram
                ? 'Verifying Telegram Mini App profile…'
                : 'Open from your Telegram bot (/play) to auto-fetch your Telegram photo, @username & User ID.'}
            </div>
          )}
        </div>
      </section>

      {onOpenHub && (
        <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { id: 'rewards' as HubSection, title: 'Daily Bonus', sub: 'Coins, Skins & Card', icon: Gift, tone: 'from-amber-500/15 to-orange-500/5 border-amber-200 text-amber-800' },
            { id: 'clans' as HubSection, title: 'Squads & Rivals', sub: 'Clans & Match Log', icon: Shield, tone: 'from-emerald-500/15 to-teal-500/5 border-emerald-200 text-emerald-800' },
            { id: 'tourneys' as HubSection, title: 'Tournaments', sub: '4 & 8 Player Cups', icon: Trophy, tone: 'from-indigo-500/15 to-blue-500/5 border-indigo-200 text-indigo-800' },
            { id: 'voice' as HubSection, title: 'Voice Lounge', sub: 'Always-Open Party', icon: Headphones, tone: 'from-cyan-500/15 to-sky-500/5 border-cyan-200 text-cyan-800' },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onOpenHub(item.id)}
                className={`flex items-center gap-3 rounded-2xl border bg-gradient-to-br p-3.5 text-left transition hover:shadow-sm ${item.tone}`}
              >
                <div className="rounded-xl bg-white/80 p-2 shadow-xs shrink-0">
                  <Icon className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-stone-900 truncate">{item.title}</div>
                  <div className="text-[11px] text-stone-600 truncate">{item.sub}</div>
                </div>
              </button>
            );
          })}
        </section>
      )}

      {/* Full Games Grid */}
      <section className="space-y-5">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-stone-900">All Games</h2>
          <p className="text-sm text-stone-600 mt-0.5">
            Play live multiplayer online, challenge smart bots, or share the screen locally.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {GAME_CATALOG.map((game: GameCatalogItem) => {
            const isOpen = expandedRules === game.id;
            const isMaint = disabledGames.includes(game.id);
            const liveCount = openRooms.filter((r) => r.game === game.id).length;
            return (
              <article
                key={game.id}
                className={`bg-white border border-stone-200 rounded-2xl overflow-hidden flex flex-col shadow-sm ${
                  isMaint ? 'opacity-85' : ''
                }`}
              >
                <div className="relative aspect-[4/3] bg-gradient-to-br from-blue-900 to-indigo-950 overflow-hidden">
                  {game.coverImage.startsWith('gradient:') ? (
                    <div
                      className={`w-full h-full flex flex-col items-center justify-center p-4 text-white ${
                        game.coverImage === 'gradient:amber-red'
                          ? 'bg-gradient-to-br from-amber-500 via-orange-600 to-rose-700'
                          : 'bg-gradient-to-br from-indigo-600 via-blue-700 to-cyan-600'
                      } ${isMaint ? 'grayscale-[40%]' : ''}`}
                    >
                      <span className="text-5xl mb-2 drop-shadow">
                        {game.id === 'reaction' ? '⚡' : '🧠'}
                      </span>
                      <span className="text-lg font-black tracking-tight">{game.title}</span>
                    </div>
                  ) : (
                    <img
                      src={game.coverImage}
                      alt={`${game.title} tabletop game`}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      className={`w-full h-full object-cover ${isMaint ? 'grayscale-[40%]' : ''}`}
                    />
                  )}
                  {isMaint && (
                    <div className="absolute inset-0 bg-stone-950/60 flex items-center justify-center p-4">
                      <span className="px-4 py-1.5 rounded-lg bg-amber-400 text-stone-950 text-xs font-bold tracking-wide uppercase">
                        Maintenance
                      </span>
                    </div>
                  )}
                </div>

                <div className="p-5 flex-1 flex flex-col gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 text-xs text-stone-500 tabular-nums">
                      <span>{game.playersLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span>{game.avgDuration}</span>
                      {liveCount > 0 && !isMaint && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-blue-700 font-semibold">{liveCount} live</span>
                        </>
                      )}
                    </div>
                    <h3 className="text-lg font-bold text-stone-900">{game.title}</h3>
                    <p className="text-sm text-stone-600 leading-relaxed">{game.subtitle}</p>
                  </div>

                  <div className="mt-auto space-y-2.5">
                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        disabled={isMaint}
                        onClick={() => onQuickMatch(game.id)}
                        className="min-h-[42px] inline-flex items-center justify-center gap-1 px-2.5 py-2 text-xs font-bold rounded-xl bg-blue-700 text-white hover:bg-blue-800 whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <Zap className="w-3.5 h-3.5 shrink-0" />
                        Online
                      </button>
                      <button
                        type="button"
                        disabled={isMaint}
                        onClick={() => onPlayBot(game.id)}
                        className="min-h-[42px] inline-flex items-center justify-center gap-1 px-2.5 py-2 text-xs font-semibold rounded-xl border border-stone-300 bg-white text-stone-900 hover:bg-stone-50 whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <Bot className="w-3.5 h-3.5 shrink-0" />
                        vs Bot
                      </button>
                      <button
                        type="button"
                        disabled={isMaint}
                        onClick={() => onPlayLocal(game.id)}
                        className="min-h-[42px] inline-flex items-center justify-center gap-1 px-2.5 py-2 text-xs font-semibold rounded-xl border border-stone-300 bg-white text-stone-900 hover:bg-stone-50 whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <Users className="w-3.5 h-3.5 shrink-0" />
                        Local
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => setExpandedRules(isOpen ? null : game.id)}
                      className="w-full inline-flex items-center justify-between text-xs font-medium text-stone-500 hover:text-stone-900 pt-1"
                    >
                      <span>Rules</span>
                      {isOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>

                    {isOpen && (
                      <ul className="border-t border-stone-100 pt-2.5 space-y-1.5 text-xs text-stone-600 leading-relaxed list-disc pl-4">
                        {game.rules.map((rule, i) => (
                          <li key={i}>{rule}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}
