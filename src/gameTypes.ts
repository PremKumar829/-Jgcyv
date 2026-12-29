export type GameId = 'ludo' | 'carrom' | 'snakes' | 'connect4' | 'tictactoe' | 'reaction' | 'quiz';

export type PlayMode = 'online' | 'bot' | 'local';

export type RoomStatus = 'waiting' | 'playing' | 'finished';

export interface GameCatalogItem {
  id: GameId;
  title: string;
  subtitle: string;
  playersLabel: string;
  minPlayers: number;
  maxPlayers: number;
  avgDuration: string;
  coverImage: string;
  rules: string[];
}

export interface RoomPlayer {
  id: string;
  name: string;
  seat: number;
  isBot?: boolean;
  connected: boolean;
  telegramId?: string;
  username?: string;
  photoUrl?: string;
}

export interface RoomSummary {
  id: string;
  code: string;
  game: GameId;
  hostId: string;
  hostName: string;
  isPrivate: boolean;
  locked?: boolean;
  spectatorCount?: number;
  maxPlayers: number;
  status: RoomStatus;
  players: RoomPlayer[];
  createdAt: number;
  updatedAt: number;
}

export interface RoomReactionEvent {
  id: string;
  senderId: string;
  senderName: string;
  emoji: string;
  timestamp: number;
}

export interface RoomActionEvent {
  roomId: string;
  seq: number;
  senderId: string;
  senderSeat: number;
  action: string;
  payload: Record<string, unknown>;
  serverDice?: number;
  timestamp: number;
}

export interface RoomChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
  kind?: 'text' | 'voice';
  audioDataUrl?: string;
  audioDurationSec?: number;
}

export interface VoiceParticipant {
  playerId: string;
  name: string;
  photoUrl?: string;
  muted: boolean;
  speaking: boolean;
  joinedAt: number;
}

export interface VoiceSignalEvent {
  fromId: string;
  toId: string;
  signalType: 'offer' | 'answer' | 'ice';
  sdp?: Record<string, unknown>;
  candidate?: Record<string, unknown>;
}

export interface LeaderboardEntry {
  playerId: string;
  name: string;
  username?: string;
  photoUrl?: string;
  wins: number;
  games: number;
  points: number;
  favoriteGame: GameId;
  updatedAt: number;
}

export interface LobbySnapshot {
  onlineCount: number;
  rooms: RoomSummary[];
  leaderboard: LeaderboardEntry[];
  announcement?: string | null;
  disabledGames?: GameId[];
  chatEnabled?: boolean;
  updatedAt: number;
}

export interface LocalPlayerProfile {
  id: string;
  name: string;
  wins: number;
  games: number;
  streak: number;
  soundEnabled: boolean;
  telegramId?: string;
  username?: string;
  firstName?: string;
  lastName?: string;
  photoUrl?: string;
  isTelegramVerified?: boolean;
}

export const GAME_CATALOG: GameCatalogItem[] = [
  {
    id: 'ludo',
    title: 'Ludo Classic',
    subtitle: 'Full 15×15 board with safe stars, captures, and exact home entry.',
    playersLabel: '2–4 Players',
    minPlayers: 2,
    maxPlayers: 4,
    avgDuration: '8–12 min',
    coverImage: '/src/assets/images/game_cover_ludo_1798440074207.jpg',
    rules: [
      'Roll a 6 to bring a token out of your yard and earn an extra turn.',
      'Capture an opponent token on a non-star square to send it home and roll again.',
      'Reach the center home triangle with all 4 tokens using an exact roll to win.',
    ],
  },
  {
    id: 'carrom',
    title: 'Carrom Board',
    subtitle: 'Tactile 2D physics striker, teak rails, corner pockets, and Queen cover rule.',
    playersLabel: '2 Players',
    minPlayers: 2,
    maxPlayers: 2,
    avgDuration: '5–8 min',
    coverImage: '/src/assets/images/game_cover_carrom_1798440074093.jpg',
    rules: [
      'Slide the striker along your baseline, then drag back to aim and set power.',
      'Pocket your assigned coins to keep your turn; pocketing the red Queen requires covering it on the next shot.',
      'First player to clear all assigned coins (plus covered Queen bonus) wins the board.',
    ],
  },
  {
    id: 'snakes',
    title: 'Snakes & Ladders',
    subtitle: 'Classic 100-square climb with ladders, curves, and exact finish.',
    playersLabel: '2–4 Players',
    minPlayers: 2,
    maxPlayers: 4,
    avgDuration: '4–6 min',
    coverImage: '/src/assets/images/game_cover_snakes_1798440075781.jpg',
    rules: [
      'Roll the die to move from square 1 toward 100 along the serpentine board.',
      'Landing on the base of a ladder climbs up; landing on a snake head slides down.',
      'Reach square 100 with an exact roll to win. Rolling a 6 gives a bonus turn.',
    ],
  },
  {
    id: 'connect4',
    title: 'Connect 4',
    subtitle: 'Vertical 7×6 disc drop strategy with 4-in-a-row detection.',
    playersLabel: '2 Players',
    minPlayers: 2,
    maxPlayers: 2,
    avgDuration: '2–4 min',
    coverImage: '/src/assets/images/game_cover_connect4_1798440075206.jpg',
    rules: [
      'Tap any column to drop your ceramic disc to the lowest open row.',
      'Line up four discs horizontally, vertically, or diagonally to win.',
      'Block your opponent while building dual-threat columns.',
    ],
  },
  {
    id: 'tictactoe',
    title: 'Tic-Tac-Toe',
    subtitle: 'Crisp marble & brass 3×3 duel with instant rematch.',
    playersLabel: '2 Players',
    minPlayers: 2,
    maxPlayers: 2,
    avgDuration: '1 min',
    coverImage: '/src/assets/images/game_cover_tictactoe_1798440075843.jpg',
    rules: [
      'Players take turns placing walnut X and ivory O marks on the 3×3 grid.',
      'First to align three marks in a row, column, or diagonal wins immediately.',
      'Use Quick Rematch for consecutive rounds.',
    ],
  },
  {
    id: 'reaction',
    title: 'Reaction Duel',
    subtitle: 'Fast 5-round reflex showdown. Tap the second the signal turns green.',
    playersLabel: '2 Players',
    minPlayers: 2,
    maxPlayers: 2,
    avgDuration: '1 min',
    coverImage: 'gradient:amber-red',
    rules: [
      'Wait while the arena glows red — tapping too early gives your opponent the round.',
      'The instant it flips green, tap faster than your rival to score.',
      'First player to win 3 rounds claims the match and bonus coins.',
    ],
  },
  {
    id: 'quiz',
    title: 'Quiz Battle',
    subtitle: 'Fast 7-question trivia duel across gaming, tech, sports, and world facts.',
    playersLabel: '2 Players',
    minPlayers: 2,
    maxPlayers: 2,
    avgDuration: '2 min',
    coverImage: 'gradient:indigo-cyan',
    rules: [
      'Both players answer the same trivia prompt with a 12-second countdown.',
      'Correct answers earn points plus a speed bonus.',
      'Highest score after 7 questions wins the trophy.',
    ],
  },
];

export function getGameMeta(id: GameId): GameCatalogItem {
  return GAME_CATALOG.find((g) => g.id === id) || GAME_CATALOG[0];
}
