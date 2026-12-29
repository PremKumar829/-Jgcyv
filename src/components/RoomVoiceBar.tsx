import { Mic, MicOff, PhoneCall, PhoneOff, Send, Square, Trash2, X } from 'lucide-react';
import type { VoiceParticipant } from '../gameTypes';
import type { RoomVoiceController } from '../hooks/useRoomVoice';
import { PlayerAvatar } from './PlayerAvatar';

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

interface RoomVoiceBarProps {
  voice: RoomVoiceController;
  peers: VoiceParticipant[];
  myPlayerId: string;
  isOnline?: boolean;
}

export function RoomVoiceBar({ voice, peers, myPlayerId, isOnline = true }: RoomVoiceBarProps) {
  return (
    <section className="bg-white border border-stone-200 rounded-2xl p-3.5 sm:p-4 space-y-3">
      {/* Header + Primary Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <div
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              voice.inVoice ? 'bg-emerald-500 animate-pulse' : 'bg-stone-300'
            }`}
          />
          <span className="text-sm font-bold text-stone-900 truncate">
            {isOnline ? (voice.inVoice ? 'Voice Live' : 'Room Voice Chat') : 'Voice Recorder'}
          </span>
          {isOnline ? (
            <span className="text-xs text-stone-500 tabular-nums shrink-0">
              · {peers.length} in call
            </span>
          ) : (
            <span className="text-xs text-stone-500 truncate">
              · Join online room for live call
            </span>
          )}
        </div>

        {/* Recording Mode Controls */}
        {voice.recording ? (
          <div className="flex items-center gap-2 w-full sm:w-auto justify-between sm:justify-end">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-pulse shrink-0" />
              <span className="text-xs font-mono font-bold text-red-700 tabular-nums">
                {formatClock(voice.recordingSec)} / {formatClock(voice.maxRecordSec)}
              </span>
              {/* Live mic waveform level bars */}
              <div className="flex items-center gap-0.5 h-5" aria-hidden="true">
                {[0.4, 0.75, 1, 0.7, 0.45].map((scale, i) => (
                  <span
                    key={i}
                    className="w-1 rounded-full bg-red-500 transition-all duration-100"
                    style={{
                      height: `${Math.max(4, Math.round(voice.micLevel * scale * 20))}px`,
                    }}
                  />
                ))}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={voice.cancelRecording}
                aria-label="Cancel recording"
                className="min-h-[38px] px-3 rounded-xl border border-stone-300 bg-white text-xs font-semibold text-stone-700 hover:bg-stone-50 inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Cancel
              </button>
              <button
                type="button"
                onClick={voice.stopAndSendRecording}
                className="min-h-[38px] px-3.5 rounded-xl bg-red-600 text-white text-xs font-bold hover:bg-red-700 inline-flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                Send
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {isOnline && voice.inVoice ? (
              <>
                <button
                  type="button"
                  onClick={voice.toggleMute}
                  className={`min-h-[40px] px-3.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
                    voice.muted
                      ? 'bg-amber-100 border border-amber-300 text-amber-900 hover:bg-amber-200'
                      : 'bg-emerald-700 text-white hover:bg-emerald-800'
                  }`}
                >
                  {voice.muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  {voice.muted ? 'Unmute' : 'Mute'}
                </button>
                <button
                  type="button"
                  onClick={voice.startRecording}
                  disabled={voice.sendingVoiceNote}
                  className="min-h-[40px] px-3 rounded-xl border border-stone-300 bg-white text-xs font-semibold text-stone-800 hover:bg-stone-50 inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Square className="w-3.5 h-3.5 fill-red-500 text-red-500 rounded-full" />
                  {voice.sendingVoiceNote ? 'Sending…' : 'Record'}
                </button>
                <button
                  type="button"
                  onClick={voice.leaveVoice}
                  className="min-h-[40px] px-3.5 rounded-xl bg-red-600 text-white text-xs font-bold hover:bg-red-700 inline-flex items-center gap-1.5"
                >
                  <PhoneOff className="w-4 h-4" />
                  Leave
                </button>
              </>
            ) : (
              <>
                {isOnline && (
                  <button
                    type="button"
                    onClick={voice.joinVoice}
                    disabled={voice.joining}
                    className="min-h-[40px] px-4 rounded-xl bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    <PhoneCall className="w-4 h-4" />
                    {voice.joining ? 'Connecting…' : 'Join Voice'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={voice.startRecording}
                  disabled={voice.sendingVoiceNote}
                  className="min-h-[40px] px-3.5 rounded-xl border border-stone-300 bg-white text-xs font-semibold text-stone-800 hover:bg-stone-50 inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Mic className="w-4 h-4 text-red-600" />
                  {voice.sendingVoiceNote ? 'Sending…' : 'Record Voice'}
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Live Participants Strip */}
      {peers.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1 border-t border-stone-100">
          {peers.map((p) => {
            const isMe = p.playerId === myPlayerId;
            const ringColor = p.muted ? '#D6D3D1' : p.speaking ? '#10B981' : '#93C5FD';
            return (
              <div
                key={p.playerId}
                className={`inline-flex items-center gap-2 rounded-full pl-1 pr-2.5 py-1 border text-xs transition-colors ${
                  p.speaking && !p.muted
                    ? 'bg-emerald-50 border-emerald-400 text-emerald-950 font-semibold'
                    : 'bg-stone-50 border-stone-200 text-stone-800'
                }`}
              >
                <PlayerAvatar
                  name={p.name}
                  photoUrl={p.photoUrl}
                  size="xs"
                  ringColor={ringColor}
                />
                <span className="max-w-[92px] truncate">
                  {isMe ? 'You' : p.name}
                </span>
                {p.muted ? (
                  <MicOff className="w-3.5 h-3.5 text-stone-400 shrink-0" />
                ) : (
                  <Mic
                    className={`w-3.5 h-3.5 shrink-0 ${
                      p.speaking ? 'text-emerald-600' : 'text-stone-500'
                    }`}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Error Notice */}
      {voice.voiceError && (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-800">
          <span>{voice.voiceError}</span>
          <button
            type="button"
            onClick={voice.clearError}
            aria-label="Dismiss voice error"
            className="p-0.5 text-red-600 hover:text-red-900 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </section>
  );
}
