import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Award,
  Check,
  Coins,
  Copy,
  Flame,
  Gift,
  Headphones,
  History,
  Mic,
  MicOff,
  Palette,
  PhoneOff,
  Shield,
  Swords,
  Trophy,
  Users,
} from 'lucide-react';
import type { GameId, VoiceParticipant, VoiceSignalEvent } from '../gameTypes';
import { gameSocket } from '../lib/gameSocket';

export type BoardThemeId = 'royal' | 'wood' | 'emerald' | 'neon';
export type DiceSkinId = 'ivory' | 'ruby' | 'obsidian' | 'gold';

interface EconomyData {
  playerId: string;
  name: string;
  coins: number;
  xp: number;
  level: number;
  dailyStreak: number;
  lastDailyClaimDate?: string;
  referralsCount: number;
  badge?: string;
  theme: BoardThemeId;
  diceSkin: DiceSkinId;
  ownedThemes: BoardThemeId[];
  ownedDiceSkins: DiceSkinId[];
  clanId?: string;
}

interface ClanData {
  id: string;
  name: string;
  tag: string;
  ownerName: string;
  members: Array<{ id: string; name: string }>;
  xp: number;
  wins: number;
}

interface MatchHistoryItem {
  id: string;
  game: GameId;
  roomCode: string;
  winnerId: string;
  winnerName: string;
  playedAt: number;
}

interface RivalryItem {
  opponentId: string;
  name: string;
  wins: number;
  losses: number;
}

interface TournamentData {
  id: string;
  title: string;
  game: GameId;
  maxPlayers: 4 | 8;
  status: 'open' | 'active' | 'finished';
  players: Array<{ id: string; name: string }>;
  matches: Array<{
    id: string;
    round: number;
    p1Id: string;
    p1Name: string;
    p2Id: string;
    p2Name: string;
    winnerId?: string;
    winnerName?: string;
  }>;
  championName?: string;
}

export type HubSection = 'rewards' | 'clans' | 'tourneys' | 'voice';

interface CommunityArenaProps {
  playerId: string;
  playerName: string;
  username?: string;
  initialSection?: HubSection;
  activeTheme: BoardThemeId;
  activeDiceSkin: DiceSkinId;
  onThemeChange: (t: BoardThemeId) => void;
  onDiceSkinChange: (s: DiceSkinId) => void;
  partyPeers: VoiceParticipant[];
  partySignal: VoiceSignalEvent | null;
}

const THEME_META: Array<{ id: BoardThemeId; label: string; swatch: string }> = [
  { id: 'royal', label: 'Royal Blue', swatch: 'from-blue-700 to-indigo-900' },
  { id: 'wood', label: 'Classic Wood', swatch: 'from-amber-800 to-stone-900' },
  { id: 'emerald', label: 'Emerald Felt', swatch: 'from-emerald-700 to-teal-950' },
  { id: 'neon', label: 'Neon Dark', swatch: 'from-fuchsia-700 to-slate-950' },
];

const DICE_META: Array<{ id: DiceSkinId; label: string; swatch: string }> = [
  { id: 'ivory', label: 'Ivory', swatch: 'bg-stone-100 text-slate-900' },
  { id: 'ruby', label: 'Ruby', swatch: 'bg-rose-600 text-white' },
  { id: 'obsidian', label: 'Obsidian', swatch: 'bg-slate-900 text-amber-300' },
  { id: 'gold', label: 'Gold', swatch: 'bg-amber-400 text-slate-950' },
];

const GAME_OPTIONS: Array<{ id: GameId; label: string }> = [
  { id: 'ludo', label: 'Ludo' },
  { id: 'carrom', label: 'Carrom' },
  { id: 'snakes', label: 'Snakes' },
  { id: 'connect4', label: 'Connect 4' },
  { id: 'tictactoe', label: 'Tic-Tac-Toe' },
  { id: 'reaction', label: 'Reaction Duel' },
  { id: 'quiz', label: 'Quiz Battle' },
];

export function CommunityArena({
  playerId,
  playerName,
  username,
  initialSection = 'rewards',
  activeTheme,
  activeDiceSkin,
  onThemeChange,
  onDiceSkinChange,
  partyPeers,
  partySignal,
}: CommunityArenaProps) {
  const [section, setSection] = useState<HubSection>(initialSection);
  const [economy, setEconomy] = useState<EconomyData | null>(null);
  const [themeCosts, setThemeCosts] = useState<Record<string, number>>({ royal: 0, wood: 150, emerald: 250, neon: 400 });
  const [skinCosts, setSkinCosts] = useState<Record<string, number>>({ ivory: 0, ruby: 120, obsidian: 220, gold: 350 });
  const [history, setHistory] = useState<MatchHistoryItem[]>([]);
  const [rivalries, setRivalries] = useState<RivalryItem[]>([]);
  const [clans, setClans] = useState<ClanData[]>([]);
  const [tournaments, setTournaments] = useState<TournamentData[]>([]);
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);

  // Forms
  const [clanName, setClanName] = useState('');
  const [clanTag, setClanTag] = useState('');
  const [tourneyTitle, setTourneyTitle] = useState('');
  const [tourneyGame, setTourneyGame] = useState<GameId>('ludo');
  const [tourneySize, setTourneySize] = useState<4 | 8>(4);

  // Lightweight Party Voice WebRTC
  const [inPartyVoice, setInPartyVoice] = useState(false);
  const [partyMuted, setPartyMuted] = useState(false);
  const [partyError, setPartyError] = useState('');
  const localStreamRef = useRef<MediaStream | null>(null);
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const audioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map());

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  const showToast = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((prev) => (prev === msg ? '' : prev)), 3500);
  };

  const loadAll = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ playerId, name: playerName, ...(username ? { username } : {}) });
      const [meRes, clanRes, trnRes] = await Promise.all([
        fetch(`/api/features/me?${qs.toString()}`),
        fetch('/api/clans'),
        fetch('/api/tournaments'),
      ]);
      if (meRes.ok) {
        const d = await meRes.json();
        if (d.economy) {
          setEconomy(d.economy);
          onThemeChange(d.economy.theme);
          onDiceSkinChange(d.economy.diceSkin);
        }
        if (d.themeCosts) setThemeCosts(d.themeCosts);
        if (d.diceSkinCosts) setSkinCosts(d.diceSkinCosts);
        if (d.history) {
          setHistory(Array.isArray(d.history.recent) ? d.history.recent : []);
          setRivalries(Array.isArray(d.history.rivalries) ? d.history.rivalries : []);
        }
      }
      if (clanRes.ok) {
        const cd = await clanRes.json();
        if (Array.isArray(cd.clans)) setClans(cd.clans);
      }
      if (trnRes.ok) {
        const td = await trnRes.json();
        if (Array.isArray(td.tournaments)) setTournaments(td.tournaments);
      }
    } catch {
      // Ignore transient fetch errors
    }
  }, [playerId, playerName, username, onThemeChange, onDiceSkinChange]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // --- Party Voice WebRTC management ---
  const cleanupPartyVoice = useCallback(() => {
    for (const pc of pcsRef.current.values()) pc.close();
    pcsRef.current.clear();
    for (const el of audioElsRef.current.values()) {
      el.pause();
      el.srcObject = null;
    }
    audioElsRef.current.clear();
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      if (inPartyVoice) gameSocket.leavePartyVoice();
      cleanupPartyVoice();
    };
  }, [inPartyVoice, cleanupPartyVoice]);

  const getOrCreatePartyPc = useCallback((peerId: string) => {
    let pc = pcsRef.current.get(peerId);
    if (pc) return pc;
    pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    localStreamRef.current?.getTracks().forEach((track) => pc!.addTrack(track, localStreamRef.current!));
    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        gameSocket.sendPartyVoiceSignal(peerId, 'ice', { candidate: ev.candidate.toJSON() });
      }
    };
    pc.ontrack = (ev) => {
      let el = audioElsRef.current.get(peerId);
      if (!el) {
        el = new Audio();
        el.autoplay = true;
        audioElsRef.current.set(peerId, el);
      }
      el.srcObject = ev.streams[0];
      void el.play().catch(() => {});
    };
    pcsRef.current.set(peerId, pc);
    return pc;
  }, []);

  useEffect(() => {
    if (!inPartyVoice || !partySignal) return;
    const handle = async () => {
      const pc = getOrCreatePartyPc(partySignal.fromId);
      if (partySignal.signalType === 'offer' && partySignal.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription(partySignal.sdp as unknown as RTCSessionDescriptionInit));
        const ans = await pc.createAnswer();
        await pc.setLocalDescription(ans);
        gameSocket.sendPartyVoiceSignal(partySignal.fromId, 'answer', { sdp: ans });
      } else if (partySignal.signalType === 'answer' && partySignal.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription(partySignal.sdp as unknown as RTCSessionDescriptionInit));
      } else if (partySignal.signalType === 'ice' && partySignal.candidate) {
        await pc.addIceCandidate(new RTCIceCandidate(partySignal.candidate as unknown as RTCIceCandidateInit));
      }
    };
    void handle().catch(() => {});
  }, [partySignal, inPartyVoice, getOrCreatePartyPc]);

  const handleJoinPartyVoice = async () => {
    setPartyError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      localStreamRef.current = stream;
      setInPartyVoice(true);
      setPartyMuted(false);
      gameSocket.joinPartyVoice(false);
      for (const peer of partyPeers) {
        if (peer.playerId === playerId) continue;
        const pc = getOrCreatePartyPc(peer.playerId);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        gameSocket.sendPartyVoiceSignal(peer.playerId, 'offer', { sdp: offer });
      }
    } catch {
      setPartyError('Mic permission denied or unavailable.');
    }
  };

  const handleLeavePartyVoice = () => {
    gameSocket.leavePartyVoice();
    cleanupPartyVoice();
    setInPartyVoice(false);
  };

  const handleTogglePartyMute = () => {
    const next = !partyMuted;
    setPartyMuted(next);
    localStreamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = !next;
    });
    gameSocket.updatePartyVoiceState({ muted: next, speaking: false });
  };

  // --- Economy / Social Actions ---
  const handleClaimDaily = async () => {
    const res = await fetch('/api/features/daily-claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId, name: playerName }),
    });
    const d = await res.json();
    if (d.economy) setEconomy(d.economy);
    showToast(d.ok ? `Claimed +${d.rewardCoins} coins & +${d.rewardXp} XP (Day ${d.streak})!` : d.error || 'Already claimed today.');
  };

  const handleSelectTheme = async (themeId: BoardThemeId) => {
    const res = await fetch('/api/features/theme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId, themeId }),
    });
    const d = await res.json();
    if (d.economy) setEconomy(d.economy);
    if (d.ok) {
      onThemeChange(themeId);
      showToast(`Board theme set to ${themeId}.`);
    } else {
      showToast(d.error || 'Not enough coins.');
    }
  };

  const handleSelectSkin = async (skinId: DiceSkinId) => {
    const res = await fetch('/api/features/dice-skin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId, skinId }),
    });
    const d = await res.json();
    if (d.economy) setEconomy(d.economy);
    if (d.ok) {
      onDiceSkinChange(skinId);
      showToast(`Dice skin set to ${skinId}.`);
    } else {
      showToast(d.error || 'Not enough coins.');
    }
  };

  const handleCopyCard = () => {
    const wins = history.filter((m) => m.winnerId === playerId).length;
    const text = `🏆 PlayArena Player Card\n👤 ${playerName}\n⭐ Level ${economy?.level ?? 1} (${economy?.xp ?? 0} XP)\n🪙 ${economy?.coins ?? 100} Coins | 🔥 ${economy?.dailyStreak ?? 0}d Streak\n🎮 Recent Wins: ${wins}/${history.length}\nPlay at ${window.location.origin}`;
    void navigator.clipboard?.writeText(text);
    setCopied(true);
    showToast('Stats card copied — share in any Telegram group!');
    window.setTimeout(() => setCopied(false), 2000);
  };

  const handleCreateClan = async () => {
    const res = await fetch('/api/clans/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId, playerName, name: clanName, tag: clanTag }),
    });
    const d = await res.json();
    if (d.clans) setClans(d.clans);
    if (d.ok) {
      setClanName('');
      setClanTag('');
      showToast(`Squad [${d.clan?.tag}] created!`);
      void loadAll();
    } else {
      showToast(d.error || 'Could not create squad.');
    }
  };

  const handleJoinClan = async (clanId: string) => {
    const res = await fetch('/api/clans/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId, playerName, clanId }),
    });
    const d = await res.json();
    if (d.clans) setClans(d.clans);
    showToast(d.ok ? 'Joined squad!' : d.error || 'Could not join.');
    void loadAll();
  };

  const handleLeaveClan = async () => {
    const res = await fetch('/api/clans/leave', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId }),
    });
    const d = await res.json();
    if (d.clans) setClans(d.clans);
    showToast('Left squad.');
    void loadAll();
  };

  const handleCreateTourney = async () => {
    const res = await fetch('/api/tournaments/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: tourneyTitle,
        game: tourneyGame,
        maxPlayers: tourneySize,
        creatorId: playerId,
        creatorName: playerName,
      }),
    });
    const d = await res.json();
    if (d.tournaments) setTournaments(d.tournaments);
    if (d.ok) {
      setTourneyTitle('');
      showToast('Tournament created!');
    } else {
      showToast(d.error || 'Could not create tournament.');
    }
  };

  const handleJoinTourney = async (tournamentId: string) => {
    const res = await fetch('/api/tournaments/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tournamentId, playerId, playerName }),
    });
    const d = await res.json();
    if (d.tournaments) setTournaments(d.tournaments);
    showToast(d.started ? 'Bracket full — tournament started!' : d.ok ? 'Registered!' : d.error || 'Could not join.');
  };

  const myClan = clans.find((c) => c.id === economy?.clanId);
  const wins = history.filter((m) => m.winnerId === playerId).length;
  const claimedToday = economy?.lastDailyClaimDate === new Date().toISOString().slice(0, 10);

  return (
    <section className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-3 py-4 sm:px-6">
      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-slate-900/90 p-2">
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'rewards' as HubSection, label: 'Rewards & Skins', icon: Gift },
            { id: 'clans' as HubSection, label: 'Squads & Rivals', icon: Shield },
            { id: 'tourneys' as HubSection, label: 'Tournaments', icon: Trophy },
            { id: 'voice' as HubSection, label: `Voice Lounge (${partyPeers.length})`, icon: Headphones },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = section === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSection(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition ${
                  active ? 'bg-amber-500 text-slate-950' : 'bg-slate-800/80 text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
        {economy && (
          <div className="flex items-center gap-3 px-2 text-xs font-bold">
            <span className="inline-flex items-center gap-1 text-amber-400">
              <Coins className="h-3.5 w-3.5" /> {economy.coins}
            </span>
            <span className="inline-flex items-center gap-1 text-cyan-400">
              <Award className="h-3.5 w-3.5" /> Lv.{economy.level}
            </span>
          </div>
        )}
      </div>

      {notice && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-200">
          {notice}
        </div>
      )}

      {/* REWARDS, CARD & SKINS */}
      {section === 'rewards' && (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Gift className="h-5 w-5 text-amber-400" />
                <h3 className="text-base font-extrabold text-white">Daily Bonus & Card</h3>
              </div>
              <span className="inline-flex items-center gap-1 rounded-lg bg-orange-500/20 px-2 py-0.5 text-xs font-bold text-orange-300">
                <Flame className="h-3 w-3" /> {economy?.dailyStreak ?? 0}d streak
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Check in every day for escalating coins & XP. All progress auto-syncs to your Telegram DB Group.
            </p>
            <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-950/70 p-3 text-center">
              <div>
                <div className="text-[10px] font-bold uppercase text-slate-500">Coins</div>
                <div className="text-lg font-black text-amber-400">{economy?.coins ?? 100}</div>
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase text-slate-500">Level</div>
                <div className="text-lg font-black text-cyan-400">{economy?.level ?? 1}</div>
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase text-slate-500">Wins</div>
                <div className="text-lg font-black text-emerald-400">{wins}</div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleClaimDaily}
                disabled={claimedToday}
                className="flex-1 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-extrabold text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
              >
                {claimedToday ? 'Claimed Today ✓' : 'Claim Daily Reward'}
              </button>
              <button
                type="button"
                onClick={handleCopyCard}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-xs font-bold text-white hover:bg-slate-700"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                Share Card
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
            <div className="flex items-center gap-2">
              <Palette className="h-5 w-5 text-cyan-400" />
              <h3 className="text-base font-extrabold text-white">Board Themes & Dice Skins</h3>
            </div>
            <div>
              <div className="mb-1.5 text-[11px] font-bold uppercase text-slate-400">Board Theme</div>
              <div className="grid grid-cols-2 gap-2">
                {THEME_META.map((t) => {
                  const owned = economy?.ownedThemes?.includes(t.id) || t.id === 'royal';
                  const selected = activeTheme === t.id;
                  const cost = themeCosts[t.id] ?? 0;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => void handleSelectTheme(t.id)}
                      className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs font-bold transition ${
                        selected ? 'border-amber-400 bg-slate-800 text-white' : 'border-slate-700 bg-slate-950/60 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span className={`h-4 w-4 rounded-full bg-gradient-to-br ${t.swatch}`} />
                        {t.label}
                      </span>
                      <span className="text-[10px] text-amber-400">{selected ? 'ON' : owned ? 'USE' : `${cost}c`}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-[11px] font-bold uppercase text-slate-400">Dice Skin</div>
              <div className="grid grid-cols-2 gap-2">
                {DICE_META.map((s) => {
                  const owned = economy?.ownedDiceSkins?.includes(s.id) || s.id === 'ivory';
                  const selected = activeDiceSkin === s.id;
                  const cost = skinCosts[s.id] ?? 0;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => void handleSelectSkin(s.id)}
                      className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs font-bold transition ${
                        selected ? 'border-amber-400 bg-slate-800 text-white' : 'border-slate-700 bg-slate-950/60 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span className={`flex h-4 w-4 items-center justify-center rounded ${s.swatch} text-[9px] font-black`}>6</span>
                        {s.label}
                      </span>
                      <span className="text-[10px] text-amber-400">{selected ? 'ON' : owned ? 'USE' : `${cost}c`}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* CLANS / SQUADS & MATCH HISTORY */}
      {section === 'clans' && (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
            <div className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-emerald-400" />
              <h3 className="text-base font-extrabold text-white">Squads & Clan Board</h3>
            </div>
            {myClan ? (
              <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
                <div>
                  <div className="text-sm font-black text-white">[{myClan.tag}] {myClan.name}</div>
                  <div className="text-xs text-emerald-200">
                    {myClan.members.length} members · {myClan.xp} XP · {myClan.wins} wins
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleLeaveClan}
                  className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-rose-300 hover:bg-slate-700"
                >
                  Leave
                </button>
              </div>
            ) : (
              <div className="flex gap-2">
                <input
                  value={clanName}
                  onChange={(e) => setClanName(e.target.value)}
                  placeholder="Squad name"
                  className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white outline-none focus:border-amber-400"
                />
                <input
                  value={clanTag}
                  onChange={(e) => setClanTag(e.target.value.toUpperCase().slice(0, 5))}
                  placeholder="TAG"
                  className="w-20 rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs font-bold uppercase text-white outline-none focus:border-amber-400"
                />
                <button
                  type="button"
                  onClick={handleCreateClan}
                  className="rounded-xl bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                >
                  Create
                </button>
              </div>
            )}

            <div className="flex flex-col gap-2">
              {clans.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-500">No squads yet — create the first one!</p>
              ) : (
                clans.slice(0, 8).map((c, i) => (
                  <div key={c.id} className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-bold text-white">
                        #{i + 1} [{c.tag}] {c.name}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {c.members.length} players · {c.xp} XP · {c.wins} wins
                      </div>
                    </div>
                    {economy?.clanId !== c.id && (
                      <button
                        type="button"
                        onClick={() => void handleJoinClan(c.id)}
                        className="rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-bold text-amber-300 hover:bg-slate-700"
                      >
                        Join
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
            <div className="flex items-center gap-2">
              <History className="h-5 w-5 text-indigo-400" />
              <h3 className="text-base font-extrabold text-white">Match History & Rivals</h3>
            </div>
            {rivalries.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {rivalries.slice(0, 5).map((r) => (
                  <div key={r.opponentId} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950/80 px-2.5 py-1 text-[11px] font-bold text-slate-200">
                    <Swords className="h-3 w-3 text-rose-400" />
                    {r.name}: <span className="text-emerald-400">{r.wins}W</span>-<span className="text-rose-400">{r.losses}L</span>
                  </div>
                ))}
              </div>
            )}
            <div className="flex flex-col gap-2">
              {history.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-500">Finish an online match to build your history & rivalry record.</p>
              ) : (
                history.slice(0, 8).map((m) => (
                  <div key={m.id} className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs">
                    <div>
                      <span className="font-bold uppercase text-indigo-300">{m.game}</span>
                      <span className="ml-2 text-slate-400">#{m.roomCode}</span>
                    </div>
                    <span className={`font-bold ${m.winnerId === playerId ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {m.winnerId === playerId ? 'WON' : `Winner: ${m.winnerName}`}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* LIVE TOURNAMENTS & BRACKETS */}
      {section === 'tourneys' && (
        <div className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Trophy className="h-5 w-5 text-amber-400" />
              <h3 className="text-base font-extrabold text-white">Knockout Tournaments</h3>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                value={tourneyTitle}
                onChange={(e) => setTourneyTitle(e.target.value)}
                placeholder="Cup title"
                className="w-36 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white outline-none focus:border-amber-400"
              />
              <select
                value={tourneyGame}
                onChange={(e) => setTourneyGame(e.target.value as GameId)}
                className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white outline-none"
              >
                {GAME_OPTIONS.map((g) => (
                  <option key={g.id} value={g.id}>{g.label}</option>
                ))}
              </select>
              <select
                value={tourneySize}
                onChange={(e) => setTourneySize(Number(e.target.value) === 8 ? 8 : 4)}
                className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white outline-none"
              >
                <option value={4}>4 Players</option>
                <option value={8}>8 Players</option>
              </select>
              <button
                type="button"
                onClick={handleCreateTourney}
                className="rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-extrabold text-slate-950 hover:bg-amber-400"
              >
                Host Cup
              </button>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            {tournaments.length === 0 ? (
              <p className="col-span-full py-6 text-center text-xs text-slate-500">
                No active tournaments yet. Host a 4 or 8 player cup — winners earn +250 coins!
              </p>
            ) : (
              tournaments.map((t) => {
                const joined = t.players.some((p) => p.id === playerId);
                return (
                  <div key={t.id} className="flex flex-col gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-sm font-extrabold text-white">{t.title}</div>
                        <div className="text-[11px] uppercase text-slate-400">
                          {t.game} · {t.players.length}/{t.maxPlayers} · {t.status}
                        </div>
                      </div>
                      {t.status === 'open' && !joined && (
                        <button
                          type="button"
                          onClick={() => void handleJoinTourney(t.id)}
                          className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                        >
                          Join
                        </button>
                      )}
                      {t.championName && (
                        <span className="rounded-lg bg-amber-500/20 px-2 py-1 text-[11px] font-bold text-amber-300">
                          👑 {t.championName}
                        </span>
                      )}
                    </div>
                    {t.matches.length > 0 && (
                      <div className="flex flex-col gap-1 border-t border-slate-800 pt-2">
                        {t.matches.map((m) => (
                          <div key={m.id} className="flex items-center justify-between text-[11px] text-slate-300">
                            <span>R{m.round}: {m.p1Name} vs {m.p2Name}</span>
                            <span className="font-bold text-emerald-400">{m.winnerName ? `✓ ${m.winnerName}` : 'LIVE'}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* ALWAYS-OPEN VOICE PARTY LOUNGE */}
      {section === 'voice' && (
        <div className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Headphones className="h-5 w-5 text-cyan-400" />
              <div>
                <h3 className="text-base font-extrabold text-white">Voice Party Lounge</h3>
                <p className="text-xs text-slate-400">Always-open hangout room — peer-to-peer WebRTC (zero server media load).</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {!inPartyVoice ? (
                <button
                  type="button"
                  onClick={() => void handleJoinPartyVoice()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-emerald-400"
                >
                  <Mic className="h-4 w-4" /> Join Voice
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleTogglePartyMute}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold ${
                      partyMuted ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-white hover:bg-slate-700'
                    }`}
                  >
                    {partyMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                    {partyMuted ? 'Unmute' : 'Mute'}
                  </button>
                  <button
                    type="button"
                    onClick={handleLeavePartyVoice}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-rose-500"
                  >
                    <PhoneOff className="h-4 w-4" /> Leave
                  </button>
                </>
              )}
            </div>
          </div>

          {partyError && <p className="text-xs font-semibold text-rose-400">{partyError}</p>}

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {partyPeers.length === 0 ? (
              <div className="col-span-full flex items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 py-8 text-xs text-slate-500">
                <Users className="h-4 w-4" /> Lounge is quiet — tap Join Voice to start talking!
              </div>
            ) : (
              partyPeers.map((peer) => (
                <div
                  key={peer.playerId}
                  className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 ${
                    peer.speaking ? 'border-emerald-400 bg-emerald-500/15' : 'border-slate-800 bg-slate-950/70'
                  }`}
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-600 text-xs font-black text-white">
                    {peer.name.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-xs font-bold text-white">{peer.name}</div>
                    <div className="text-[10px] font-semibold text-slate-400">
                      {peer.muted ? 'Muted' : peer.speaking ? 'Speaking' : 'Listening'}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </section>
  );
}
