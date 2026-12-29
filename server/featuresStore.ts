import crypto from 'node:crypto';
import type { GameId } from '../src/gameTypes.ts';

export type BoardThemeId = 'royal' | 'wood' | 'emerald' | 'neon';
export type DiceSkinId = 'ivory' | 'ruby' | 'obsidian' | 'gold';

export interface PlayerEconomyRecord {
  playerId: string;
  name: string;
  username?: string;
  coins: number;
  xp: number;
  level: number;
  dailyStreak: number;
  lastDailyClaimDate?: string; // YYYY-MM-DD (UTC)
  referralsCount: number;
  referredBy?: string;
  badge?: string;
  theme: BoardThemeId;
  diceSkin: DiceSkinId;
  ownedThemes: BoardThemeId[];
  ownedDiceSkins: DiceSkinId[];
  clanId?: string;
  updatedAt: number;
}

export interface ClanRecord {
  id: string;
  name: string;
  tag: string;
  ownerId: string;
  ownerName: string;
  members: Array<{ id: string; name: string }>;
  xp: number;
  wins: number;
  createdAt: number;
}

export interface MatchHistoryRecord {
  id: string;
  game: GameId;
  roomCode: string;
  winnerId: string;
  winnerName: string;
  participants: Array<{ id: string; name: string }>;
  playedAt: number;
}

export interface TournamentMatch {
  id: string;
  round: number;
  p1Id: string;
  p1Name: string;
  p2Id: string;
  p2Name: string;
  winnerId?: string;
  winnerName?: string;
}

export interface TournamentRecord {
  id: string;
  title: string;
  game: GameId;
  maxPlayers: 4 | 8;
  status: 'open' | 'active' | 'finished';
  players: Array<{ id: string; name: string }>;
  matches: TournamentMatch[];
  championId?: string;
  championName?: string;
  createdBy: string;
  createdAt: number;
}

export interface CustomTriggerRecord {
  keyword: string;
  reply: string;
  createdAt: number;
}

export interface FeaturesStateSnapshot {
  economies: PlayerEconomyRecord[];
  clans: ClanRecord[];
  matchHistory: MatchHistoryRecord[];
  tournaments: TournamentRecord[];
  triggers: CustomTriggerRecord[];
  autoMod: {
    enabled: boolean;
    blockLinks: boolean;
    welcomeNewMembers: boolean;
  };
}

// Strict memory caps so Render stays fast & light (unlimited history lives in Telegram DB Group snapshots)
const MAX_ECONOMIES = 500;
const MAX_CLANS = 60;
const MAX_MATCH_HISTORY = 160;
const MAX_TOURNAMENTS = 20;
const MAX_TRIGGERS = 40;

const economies = new Map<string, PlayerEconomyRecord>();
const clans = new Map<string, ClanRecord>();
const matchHistory: MatchHistoryRecord[] = [];
const tournaments = new Map<string, TournamentRecord>();
const triggers = new Map<string, CustomTriggerRecord>();

let autoMod = {
  enabled: false,
  blockLinks: true,
  welcomeNewMembers: true,
};

let onDirtyHook: (() => void) | null = null;
export function registerFeaturesDirtyHook(fn: () => void) {
  onDirtyHook = fn;
}
function markDirty() {
  onDirtyHook?.();
}

export const THEME_COSTS: Record<BoardThemeId, number> = {
  royal: 0,
  wood: 150,
  emerald: 250,
  neon: 400,
};

export const DICE_SKIN_COSTS: Record<DiceSkinId, number> = {
  ivory: 0,
  ruby: 120,
  obsidian: 220,
  gold: 350,
};

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function computeLevel(xp: number): number {
  return Math.max(1, Math.floor(Math.sqrt(xp / 100)) + 1);
}

// Small helper type extension strictly internal
type EcoWithOpt = PlayerEconomyRecord & { winsOrFallback?: number };

function computeBadge(rec: EcoWithOpt): string | undefined {
  if (rec.referralsCount >= 10) return '👑 Legend Inviter';
  if (rec.referralsCount >= 3) return '⭐ VIP Host';
  if (rec.level >= 10) return '🔥 Pro Champion';
  if (rec.dailyStreak >= 7) return '💎 Dedicated';
  if (rec.winsOrFallback && rec.winsOrFallback > 0) return '🎮 Player';
  return undefined;
}

export function getOrCreateEconomy(playerId: string, name?: string, username?: string): PlayerEconomyRecord {
  const safeId = playerId.trim().slice(0, 48);
  let rec = economies.get(safeId);
  if (!rec) {
    if (economies.size >= MAX_ECONOMIES) {
      const oldest = economies.keys().next().value;
      if (oldest) economies.delete(oldest);
    }
    rec = {
      playerId: safeId,
      name: (name || safeId).slice(0, 24),
      username,
      coins: 100, // Starter coins
      xp: 0,
      level: 1,
      dailyStreak: 0,
      referralsCount: 0,
      theme: 'royal',
      diceSkin: 'ivory',
      ownedThemes: ['royal'],
      ownedDiceSkins: ['ivory'],
      updatedAt: Date.now(),
    };
    economies.set(safeId, rec);
  } else {
    if (name) rec.name = name.slice(0, 24);
    if (username) rec.username = username.slice(0, 32);
    rec.updatedAt = Date.now();
  }
  return rec;
}

export function getEconomySnapshot(playerId: string, name?: string, username?: string): PlayerEconomyRecord {
  return { ...getOrCreateEconomy(playerId, name, username) };
}

export function claimDailyBonus(playerId: string, name?: string): {
  ok: boolean;
  error?: string;
  rewardCoins?: number;
  rewardXp?: number;
  streak?: number;
  economy: PlayerEconomyRecord;
} {
  const rec = getOrCreateEconomy(playerId, name);
  const today = todayUtc();
  if (rec.lastDailyClaimDate === today) {
    return { ok: false, error: 'Already claimed today. Come back tomorrow!', economy: { ...rec } };
  }

  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  rec.dailyStreak = rec.lastDailyClaimDate === yesterday ? Math.min(30, rec.dailyStreak + 1) : 1;
  rec.lastDailyClaimDate = today;

  const mult = Math.min(7, rec.dailyStreak);
  const rewardCoins = 40 + mult * 20; // 60 .. 180 coins
  const rewardXp = 25 + mult * 10;
  rec.coins += rewardCoins;
  rec.xp += rewardXp;
  rec.level = computeLevel(rec.xp);
  rec.badge = computeBadge(rec as EcoWithOpt) || rec.badge;
  rec.updatedAt = Date.now();
  markDirty();

  return {
    ok: true,
    rewardCoins,
    rewardXp,
    streak: rec.dailyStreak,
    economy: { ...rec },
  };
}

export function recordReferral(newUserId: string, referrerRawId: string, newUserName?: string): {
  ok: boolean;
  referrerId?: string;
  referrerChatId?: string;
  referrerEconomy?: PlayerEconomyRecord;
  newUserEconomy?: PlayerEconomyRecord;
} {
  const cleanRef = referrerRawId.replace(/^ref_/i, '').trim();
  if (!/^\d+$/.test(cleanRef)) return { ok: false };
  const refId = `TG-${cleanRef}`;
  if (refId === newUserId || cleanRef === newUserId.replace(/^TG-/, '')) return { ok: false };

  const newEco = getOrCreateEconomy(newUserId, newUserName);
  if (newEco.referredBy) return { ok: false };
  newEco.referredBy = refId;
  newEco.coins += 75;
  newEco.updatedAt = Date.now();

  const refEco = getOrCreateEconomy(refId, `User-${cleanRef.slice(-4)}`);
  refEco.referralsCount += 1;
  refEco.coins += 120;
  refEco.xp += 60;
  refEco.level = computeLevel(refEco.xp);
  refEco.badge = computeBadge(refEco as EcoWithOpt) || refEco.badge;
  refEco.updatedAt = Date.now();
  markDirty();

  return {
    ok: true,
    referrerId: refId,
    referrerChatId: cleanRef,
    referrerEconomy: { ...refEco },
    newUserEconomy: { ...newEco },
  };
}

export function unlockOrSelectTheme(
  playerId: string,
  themeId: BoardThemeId,
): { ok: boolean; error?: string; economy: PlayerEconomyRecord } {
  const rec = getOrCreateEconomy(playerId);
  if (!(themeId in THEME_COSTS)) {
    return { ok: false, error: 'Invalid theme.', economy: { ...rec } };
  }
  if (!rec.ownedThemes.includes(themeId)) {
    const cost = THEME_COSTS[themeId];
    if (rec.coins < cost) {
      return { ok: false, error: `Need ${cost} coins (you have ${rec.coins}).`, economy: { ...rec } };
    }
    rec.coins -= cost;
    rec.ownedThemes.push(themeId);
  }
  rec.theme = themeId;
  rec.updatedAt = Date.now();
  markDirty();
  return { ok: true, economy: { ...rec } };
}

export function unlockOrSelectDiceSkin(
  playerId: string,
  skinId: DiceSkinId,
): { ok: boolean; error?: string; economy: PlayerEconomyRecord } {
  const rec = getOrCreateEconomy(playerId);
  if (!(skinId in DICE_SKIN_COSTS)) {
    return { ok: false, error: 'Invalid dice skin.', economy: { ...rec } };
  }
  if (!rec.ownedDiceSkins.includes(skinId)) {
    const cost = DICE_SKIN_COSTS[skinId];
    if (rec.coins < cost) {
      return { ok: false, error: `Need ${cost} coins (you have ${rec.coins}).`, economy: { ...rec } };
    }
    rec.coins -= cost;
    rec.ownedDiceSkins.push(skinId);
  }
  rec.diceSkin = skinId;
  rec.updatedAt = Date.now();
  markDirty();
  return { ok: true, economy: { ...rec } };
}

export function rewardMatchCompletion(params: {
  game: GameId;
  roomCode: string;
  winnerId: string;
  winnerName: string;
  participants: Array<{ id: string; name: string }>;
}) {
  const realPlayers = params.participants.filter((p) => !p.id.startsWith('BOT-'));
  for (const p of realPlayers) {
    const eco = getOrCreateEconomy(p.id, p.name);
    const won = p.id === params.winnerId;
    eco.coins += won ? 50 : 15;
    eco.xp += won ? 60 : 20;
    eco.level = computeLevel(eco.xp);
    eco.badge = computeBadge(eco as EcoWithOpt) || eco.badge;
    eco.updatedAt = Date.now();

    if (eco.clanId) {
      const clan = clans.get(eco.clanId);
      if (clan) {
        clan.xp += won ? 40 : 10;
        if (won) clan.wins += 1;
      }
    }
  }

  if (realPlayers.length > 0) {
    matchHistory.unshift({
      id: `MH-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      game: params.game,
      roomCode: params.roomCode,
      winnerId: params.winnerId,
      winnerName: params.winnerName,
      participants: realPlayers.slice(0, 4),
      playedAt: Date.now(),
    });
    if (matchHistory.length > MAX_MATCH_HISTORY) {
      matchHistory.pop();
    }
    markDirty();
  }
}

// --- Clans / Squads ---
export function listClans(): ClanRecord[] {
  return Array.from(clans.values())
    .sort((a, b) => b.xp - a.xp || b.wins - a.wins)
    .slice(0, MAX_CLANS);
}

export function createClan(
  playerId: string,
  playerName: string,
  name: string,
  tag: string,
): { ok: boolean; error?: string; clan?: ClanRecord } {
  const cleanName = name.replace(/[^\w\s-]/g, '').trim().slice(0, 22);
  const cleanTag = tag.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 5);
  if (cleanName.length < 3) return { ok: false, error: 'Squad name needs 3+ chars.' };
  if (cleanTag.length < 2) return { ok: false, error: 'Tag needs 2–5 letters.' };
  if (clans.size >= MAX_CLANS) return { ok: false, error: 'Maximum squads reached.' };

  const eco = getOrCreateEconomy(playerId, playerName);
  if (eco.clanId && clans.has(eco.clanId)) {
    return { ok: false, error: 'Leave your current squad first.' };
  }
  for (const c of clans.values()) {
    if (c.name.toLowerCase() === cleanName.toLowerCase() || c.tag === cleanTag) {
      return { ok: false, error: 'Squad name or tag already taken.' };
    }
  }

  const clan: ClanRecord = {
    id: `CLN-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    name: cleanName,
    tag: cleanTag,
    ownerId: playerId,
    ownerName: playerName,
    members: [{ id: playerId, name: playerName }],
    xp: 0,
    wins: 0,
    createdAt: Date.now(),
  };
  clans.set(clan.id, clan);
  eco.clanId = clan.id;
  eco.updatedAt = Date.now();
  markDirty();
  return { ok: true, clan };
}

export function joinClan(playerId: string, playerName: string, clanId: string): { ok: boolean; error?: string } {
  const clan = clans.get(clanId);
  if (!clan) return { ok: false, error: 'Squad not found.' };
  if (clan.members.length >= 25) return { ok: false, error: 'Squad is full (25 max).' };
  const eco = getOrCreateEconomy(playerId, playerName);
  if (eco.clanId && eco.clanId !== clanId) {
    const old = clans.get(eco.clanId);
    if (old) {
      old.members = old.members.filter((m) => m.id !== playerId);
      if (old.members.length === 0) clans.delete(old.id);
    }
  }
  if (!clan.members.some((m) => m.id === playerId)) {
    clan.members.push({ id: playerId, name: playerName });
  }
  eco.clanId = clan.id;
  eco.updatedAt = Date.now();
  markDirty();
  return { ok: true };
}

export function leaveClan(playerId: string): { ok: boolean } {
  const eco = getOrCreateEconomy(playerId);
  if (!eco.clanId) return { ok: true };
  const clan = clans.get(eco.clanId);
  if (clan) {
    clan.members = clan.members.filter((m) => m.id !== playerId);
    if (clan.members.length === 0) clans.delete(clan.id);
  }
  eco.clanId = undefined;
  eco.updatedAt = Date.now();
  markDirty();
  return { ok: true };
}

// --- Match History & Rivalry Tracker ---
export function getPlayerMatchHistory(playerId: string) {
  const mine = matchHistory.filter(
    (m) => m.winnerId === playerId || m.participants.some((p) => p.id === playerId),
  );
  const rivals = new Map<string, { opponentId: string; name: string; wins: number; losses: number }>();
  for (const m of mine) {
    const iWon = m.winnerId === playerId;
    for (const p of m.participants) {
      if (p.id === playerId) continue;
      const prev = rivals.get(p.id) || { opponentId: p.id, name: p.name, wins: 0, losses: 0 };
      prev.name = p.name;
      if (iWon) prev.wins += 1;
      else if (m.winnerId === p.id) prev.losses += 1;
      rivals.set(p.id, prev);
    }
  }
  return {
    recent: mine.slice(0, 20),
    rivalries: Array.from(rivals.values()).sort((a, b) => (b.wins + b.losses) - (a.wins + a.losses)).slice(0, 10),
  };
}

// --- Tournaments & Brackets ---
export function listTournaments(): TournamentRecord[] {
  return Array.from(tournaments.values()).sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_TOURNAMENTS);
}

export function createTournament(params: {
  title: string;
  game: GameId;
  maxPlayers: 4 | 8;
  createdBy: string;
  creatorId?: string;
}): { ok: boolean; error?: string; tournament?: TournamentRecord } {
  const cleanTitle = params.title.replace(/[^\w\s-]/g, '').trim().slice(0, 32);
  if (cleanTitle.length < 3) return { ok: false, error: 'Title needs 3+ chars.' };
  if (tournaments.size >= MAX_TOURNAMENTS) {
    const oldest = Array.from(tournaments.values()).find((t) => t.status === 'finished');
    if (oldest) tournaments.delete(oldest.id);
    else return { ok: false, error: 'Too many active tournaments.' };
  }
  const t: TournamentRecord = {
    id: `TRN-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
    title: cleanTitle,
    game: params.game,
    maxPlayers: params.maxPlayers === 8 ? 8 : 4,
    status: 'open',
    players: params.creatorId ? [{ id: params.creatorId, name: params.createdBy }] : [],
    matches: [],
    createdBy: params.createdBy,
    createdAt: Date.now(),
  };
  tournaments.set(t.id, t);
  markDirty();
  return { ok: true, tournament: t };
}

export function joinTournament(tournamentId: string, playerId: string, playerName: string): {
  ok: boolean;
  error?: string;
  tournament?: TournamentRecord;
  started?: boolean;
} {
  const t = tournaments.get(tournamentId);
  if (!t) return { ok: false, error: 'Tournament not found.' };
  if (t.status !== 'open') return { ok: false, error: 'Tournament already started.' };
  if (t.players.some((p) => p.id === playerId)) return { ok: true, tournament: t };
  if (t.players.length >= t.maxPlayers) return { ok: false, error: 'Bracket is full.' };

  t.players.push({ id: playerId, name: playerName });
  let started = false;
  if (t.players.length >= t.maxPlayers) {
    t.status = 'active';
    t.matches = [];
    for (let i = 0; i < t.players.length; i += 2) {
      const p1 = t.players[i];
      const p2 = t.players[i + 1];
      if (!p1 || !p2) continue;
      t.matches.push({
        id: `M-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        round: 1,
        p1Id: p1.id,
        p1Name: p1.name,
        p2Id: p2.id,
        p2Name: p2.name,
      });
    }
    started = true;
  }
  markDirty();
  return { ok: true, tournament: t, started };
}

export function reportTournamentWinner(tournamentId: string, matchId: string, winnerId: string): {
  ok: boolean;
  error?: string;
  tournament?: TournamentRecord;
  champion?: { id: string; name: string };
} {
  const t = tournaments.get(tournamentId);
  if (!t || t.status !== 'active') return { ok: false, error: 'Tournament not active.' };
  const match = t.matches.find((m) => m.id === matchId);
  if (!match) return { ok: false, error: 'Match not found.' };
  if (match.winnerId) return { ok: false, error: 'Match already decided.' };

  if (winnerId === match.p1Id) {
    match.winnerId = match.p1Id;
    match.winnerName = match.p1Name;
  } else if (winnerId === match.p2Id) {
    match.winnerId = match.p2Id;
    match.winnerName = match.p2Name;
  } else {
    return { ok: false, error: 'Invalid winner.' };
  }

  // Advance round if all matches in this round finished
  const roundMatches = t.matches.filter((m) => m.round === match.round);
  let champion: { id: string; name: string } | undefined;
  if (roundMatches.every((m) => Boolean(m.winnerId))) {
    if (roundMatches.length === 1) {
      t.status = 'finished';
      t.championId = match.winnerId;
      t.championName = match.winnerName;
      champion = { id: match.winnerId, name: match.winnerName! };
      const eco = getOrCreateEconomy(champion.id, champion.name);
      eco.coins += 250;
      eco.xp += 200;
      eco.level = computeLevel(eco.xp);
      eco.badge = '🏆 Tourney Champ';
    } else {
      const nextRound = match.round + 1;
      for (let i = 0; i < roundMatches.length; i += 2) {
        const a = roundMatches[i];
        const b = roundMatches[i + 1];
        if (!a?.winnerId || !b?.winnerId) continue;
        t.matches.push({
          id: `M-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
          round: nextRound,
          p1Id: a.winnerId,
          p1Name: a.winnerName || 'Winner',
          p2Id: b.winnerId,
          p2Name: b.winnerName || 'Winner',
        });
      }
    }
  }
  markDirty();
  return { ok: true, tournament: t, champion };
}

// --- Custom Bot Triggers & Group Auto-Mod ---
export function listCustomTriggers(): CustomTriggerRecord[] {
  return Array.from(triggers.values());
}

export function setCustomTrigger(keyword: string, reply: string): { ok: boolean; error?: string } {
  const key = keyword.trim().toLowerCase().slice(0, 32);
  const text = reply.trim().slice(0, 260);
  if (!key || !text) return { ok: false, error: 'Keyword and reply required.' };
  if (!triggers.has(key) && triggers.size >= MAX_TRIGGERS) {
    return { ok: false, error: 'Max 40 triggers allowed.' };
  }
  triggers.set(key, { keyword: key, reply: text, createdAt: Date.now() });
  markDirty();
  return { ok: true };
}

export function deleteCustomTrigger(keyword: string): boolean {
  const ok = triggers.delete(keyword.trim().toLowerCase());
  if (ok) markDirty();
  return ok;
}

export function matchCustomTrigger(rawText: string): CustomTriggerRecord | null {
  const lower = rawText.trim().toLowerCase();
  if (!lower) return null;
  const exact = triggers.get(lower);
  if (exact) return exact;
  return null;
}

export function getAutoModConfig() {
  return { ...autoMod };
}

export function updateAutoModConfig(patch: Partial<typeof autoMod>) {
  if (typeof patch.enabled === 'boolean') autoMod.enabled = patch.enabled;
  if (typeof patch.blockLinks === 'boolean') autoMod.blockLinks = patch.blockLinks;
  if (typeof patch.welcomeNewMembers === 'boolean') autoMod.welcomeNewMembers = patch.welcomeNewMembers;
  markDirty();
  return { ...autoMod };
}

// --- Export / Restore (stored inside Telegram DB Group!) ---
export function exportFeaturesStateSnapshot(): FeaturesStateSnapshot {
  return {
    economies: Array.from(economies.values()).map((e) => ({ ...e })),
    clans: Array.from(clans.values()).map((c) => ({ ...c, members: c.members.map((m) => ({ ...m })) })),
    matchHistory: matchHistory.slice(0, MAX_MATCH_HISTORY).map((m) => ({ ...m })),
    tournaments: Array.from(tournaments.values()).map((t) => ({ ...t })),
    triggers: Array.from(triggers.values()).map((tr) => ({ ...tr })),
    autoMod: { ...autoMod },
  };
}

export function restoreFeaturesStateSnapshot(raw: Partial<FeaturesStateSnapshot>) {
  if (Array.isArray(raw.economies)) {
    economies.clear();
    for (const e of raw.economies.slice(0, MAX_ECONOMIES)) {
      if (e && typeof e.playerId === 'string') {
        economies.set(e.playerId, {
          ...e,
          coins: Number.isFinite(e.coins) ? e.coins : 100,
          xp: Number.isFinite(e.xp) ? e.xp : 0,
          level: Number.isFinite(e.level) ? e.level : 1,
          ownedThemes: Array.isArray(e.ownedThemes) ? e.ownedThemes : ['royal'],
          ownedDiceSkins: Array.isArray(e.ownedDiceSkins) ? e.ownedDiceSkins : ['ivory'],
        });
      }
    }
  }
  if (Array.isArray(raw.clans)) {
    clans.clear();
    for (const c of raw.clans.slice(0, MAX_CLANS)) {
      if (c && typeof c.id === 'string' && typeof c.name === 'string') {
        clans.set(c.id, { ...c });
      }
    }
  }
  if (Array.isArray(raw.matchHistory)) {
    matchHistory.length = 0;
    for (const m of raw.matchHistory.slice(0, MAX_MATCH_HISTORY)) {
      if (m && typeof m.id === 'string') matchHistory.push({ ...m });
    }
  }
  if (Array.isArray(raw.tournaments)) {
    tournaments.clear();
    for (const t of raw.tournaments.slice(0, MAX_TOURNAMENTS)) {
      if (t && typeof t.id === 'string') tournaments.set(t.id, { ...t });
    }
  }
  if (Array.isArray(raw.triggers)) {
    triggers.clear();
    for (const tr of raw.triggers.slice(0, MAX_TRIGGERS)) {
      if (tr && typeof tr.keyword === 'string' && typeof tr.reply === 'string') {
        triggers.set(tr.keyword.toLowerCase(), { ...tr });
      }
    }
  }
  if (raw.autoMod && typeof raw.autoMod === 'object') {
    autoMod = {
      enabled: Boolean(raw.autoMod.enabled),
      blockLinks: raw.autoMod.blockLinks !== false,
      welcomeNewMembers: raw.autoMod.welcomeNewMembers !== false,
    };
  }
  return {
    economies: economies.size,
    clans: clans.size,
    matchHistory: matchHistory.length,
    tournaments: tournaments.size,
    triggers: triggers.size,
  };
}
