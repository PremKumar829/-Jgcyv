import { useCallback, useEffect, useRef, useState } from 'react';
import { gameSocket } from '../lib/gameSocket';
import type { VoiceParticipant, VoiceSignalEvent } from '../gameTypes';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

const MAX_RECORD_SEC = 30;
const MAX_DATA_URL_BYTES = 700_000;

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // Ignore probe error
    }
  }
  return '';
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not encode audio recording.'));
    reader.readAsDataURL(blob);
  });
}

export interface RoomVoiceController {
  inVoice: boolean;
  muted: boolean;
  speaking: boolean;
  joining: boolean;
  voiceError: string | null;
  clearError: () => void;
  joinVoice: () => Promise<void>;
  leaveVoice: () => void;
  toggleMute: () => void;
  // Voice note recording
  recording: boolean;
  recordingSec: number;
  maxRecordSec: number;
  micLevel: number;
  sendingVoiceNote: boolean;
  startRecording: () => Promise<void>;
  stopAndSendRecording: () => void;
  cancelRecording: () => void;
}

export function useRoomVoice(
  roomId: string | null,
  myPlayerId: string,
  voicePeers: VoiceParticipant[],
  incomingSignal: VoiceSignalEvent | null,
  onLocalVoiceNote?: (audioDataUrl: string, durationSec: number) => void,
): RoomVoiceController {
  const [inVoice, setInVoice] = useState(false);
  const [muted, setMuted] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [joining, setJoining] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const [recording, setRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [sendingVoiceNote, setSendingVoiceNote] = useState(false);

  const localStreamRef = useRef<MediaStream | null>(null);
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const audioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const iceQueueRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const inVoiceRef = useRef(false);
  const mutedRef = useRef(false);
  const speakingRef = useRef(false);
  const myPlayerIdRef = useRef(myPlayerId);
  const vadCtxRef = useRef<AudioContext | null>(null);
  const vadTimerRef = useRef<number | null>(null);

  // Recorder refs
  const recRef = useRef<MediaRecorder | null>(null);
  const recStreamRef = useRef<MediaStream | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recStartedAtRef = useRef<number>(0);
  const recTimerRef = useRef<number | null>(null);
  const recCancelFlagRef = useRef<boolean>(false);
  const recMeterCtxRef = useRef<AudioContext | null>(null);
  const recMeterRafRef = useRef<number | null>(null);

  inVoiceRef.current = inVoice;
  mutedRef.current = muted;
  speakingRef.current = speaking;
  myPlayerIdRef.current = myPlayerId;

  const clearError = useCallback(() => setVoiceError(null), []);

  const closePeer = useCallback((peerId: string) => {
    const pc = pcsRef.current.get(peerId);
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // Ignore close errors
      }
      pcsRef.current.delete(peerId);
    }
    const el = audioElsRef.current.get(peerId);
    if (el) {
      try {
        el.pause();
        el.srcObject = null;
        el.remove();
      } catch {
        // Ignore
      }
      audioElsRef.current.delete(peerId);
    }
    iceQueueRef.current.delete(peerId);
  }, []);

  const stopVad = useCallback(() => {
    if (vadTimerRef.current !== null) {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    if (vadCtxRef.current) {
      vadCtxRef.current.close().catch(() => {});
      vadCtxRef.current = null;
    }
  }, []);

  const teardownVoice = useCallback(
    (notifyServer: boolean) => {
      stopVad();
      for (const peerId of Array.from(pcsRef.current.keys())) {
        closePeer(peerId);
      }
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      if (inVoiceRef.current && notifyServer) {
        gameSocket.leaveVoice();
      }
      inVoiceRef.current = false;
      speakingRef.current = false;
      mutedRef.current = false;
      setInVoice(false);
      setSpeaking(false);
      setMuted(false);
    },
    [closePeer, stopVad],
  );

  const cleanupRecorderMedia = useCallback(() => {
    if (recTimerRef.current !== null) {
      window.clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
    if (recMeterRafRef.current !== null) {
      cancelAnimationFrame(recMeterRafRef.current);
      recMeterRafRef.current = null;
    }
    if (recMeterCtxRef.current) {
      recMeterCtxRef.current.close().catch(() => {});
      recMeterCtxRef.current = null;
    }
    if (recStreamRef.current) {
      // Only stop tracks if we allocated a separate stream (not the live voice stream)
      if (recStreamRef.current !== localStreamRef.current) {
        recStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      recStreamRef.current = null;
    }
    setMicLevel(0);
    setRecordingSec(0);
    setRecording(false);
  }, []);

  const cancelRecording = useCallback(() => {
    recCancelFlagRef.current = true;
    const rec = recRef.current;
    recRef.current = null;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        // Ignore
      }
    }
    recChunksRef.current = [];
    cleanupRecorderMedia();
  }, [cleanupRecorderMedia]);

  const stopAndSendRecording = useCallback(() => {
    recCancelFlagRef.current = false;
    const rec = recRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        cleanupRecorderMedia();
      }
    } else {
      cleanupRecorderMedia();
    }
  }, [cleanupRecorderMedia]);

  const ensurePeerConnection = useCallback(
    (peerId: string): RTCPeerConnection => {
      const existing = pcsRef.current.get(peerId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(RTC_CONFIG);
      pcsRef.current.set(peerId, pc);

      if (localStreamRef.current) {
        for (const track of localStreamRef.current.getAudioTracks()) {
          pc.addTrack(track, localStreamRef.current);
        }
      }

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          gameSocket.sendVoiceSignal(peerId, 'ice', { candidate: ev.candidate.toJSON() });
        }
      };

      pc.ontrack = (ev) => {
        const stream = ev.streams[0];
        if (!stream) return;
        let audio = audioElsRef.current.get(peerId);
        if (!audio) {
          audio = document.createElement('audio');
          audio.autoplay = true;
          audio.setAttribute('playsinline', 'true');
          audio.style.display = 'none';
          document.body.appendChild(audio);
          audioElsRef.current.set(peerId, audio);
        }
        audio.srcObject = stream;
        audio.play().catch(() => {
          // Mobile autoplay might require next gesture; audio element retries automatically
        });
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          closePeer(peerId);
        }
      };

      return pc;
    },
    [closePeer],
  );

  const flushIceQueue = useCallback(async (peerId: string, pc: RTCPeerConnection) => {
    const queued = iceQueueRef.current.get(peerId);
    if (!queued || queued.length === 0) return;
    iceQueueRef.current.delete(peerId);
    for (const c of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(c));
      } catch {
        // Ignore stale candidate
      }
    }
  }, []);

  // Reconcile peer connections whenever server broadcasts updated voice participants
  useEffect(() => {
    if (!inVoice || !roomId) return;
    const activeIds = new Set(voicePeers.map((p) => p.playerId));

    // Close dropped peers
    for (const peerId of Array.from(pcsRef.current.keys())) {
      if (!activeIds.has(peerId)) {
        closePeer(peerId);
      }
    }

    // Create connections & initiate offers deterministically (prevents glare)
    for (const peer of voicePeers) {
      if (peer.playerId === myPlayerIdRef.current) continue;
      if (pcsRef.current.has(peer.playerId)) continue;
      const pc = ensurePeerConnection(peer.playerId);
      if (myPlayerIdRef.current < peer.playerId) {
        pc.createOffer()
          .then((offer) => pc.setLocalDescription(offer).then(() => offer))
          .then((offer) => {
            gameSocket.sendVoiceSignal(peer.playerId, 'offer', { sdp: offer });
          })
          .catch(() => {
            // Peer may have disconnected mid-handshake
          });
      }
    }
  }, [voicePeers, inVoice, roomId, closePeer, ensurePeerConnection]);

  // Handle incoming WebRTC signaling messages
  useEffect(() => {
    if (!incomingSignal || !inVoiceRef.current) return;
    const { fromId, signalType, sdp, candidate } = incomingSignal;
    if (!fromId || fromId === myPlayerIdRef.current) return;

    const run = async () => {
      try {
        if (signalType === 'offer' && sdp) {
          const pc = ensurePeerConnection(fromId);
          await pc.setRemoteDescription(new RTCSessionDescription(sdp as unknown as RTCSessionDescriptionInit));
          await flushIceQueue(fromId, pc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          gameSocket.sendVoiceSignal(fromId, 'answer', { sdp: answer });
        } else if (signalType === 'answer' && sdp) {
          const pc = pcsRef.current.get(fromId);
          if (pc && pc.signalingState === 'have-local-offer') {
            await pc.setRemoteDescription(new RTCSessionDescription(sdp as unknown as RTCSessionDescriptionInit));
            await flushIceQueue(fromId, pc);
          }
        } else if (signalType === 'ice' && candidate) {
          const pc = pcsRef.current.get(fromId);
          if (pc && pc.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(candidate as unknown as RTCIceCandidateInit));
          } else {
            const list = iceQueueRef.current.get(fromId) || [];
            if (list.length < 30) list.push(candidate as unknown as RTCIceCandidateInit);
            iceQueueRef.current.set(fromId, list);
          }
        }
      } catch {
        // Ignore transient WebRTC negotiation error
      }
    };
    void run();
  }, [incomingSignal, ensurePeerConnection, flushIceQueue]);

  // Cleanup when leaving room or unmounting
  useEffect(() => {
    return () => {
      cancelRecording();
      teardownVoice(true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  const startVad = useCallback(
    (stream: MediaStream) => {
      stopVad();
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        vadCtxRef.current = ctx;
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        let silenceTicks = 0;

        vadTimerRef.current = window.setInterval(() => {
          if (!inVoiceRef.current || mutedRef.current) {
            if (speakingRef.current) {
              speakingRef.current = false;
              setSpeaking(false);
              gameSocket.updateVoiceState({ speaking: false });
            }
            return;
          }
          analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i];
          const avg = sum / data.length;
          const isLoud = avg > 20;
          if (isLoud) {
            silenceTicks = 0;
            if (!speakingRef.current) {
              speakingRef.current = true;
              setSpeaking(true);
              gameSocket.updateVoiceState({ speaking: true });
            }
          } else {
            silenceTicks += 1;
            if (silenceTicks >= 4 && speakingRef.current) {
              speakingRef.current = false;
              setSpeaking(false);
              gameSocket.updateVoiceState({ speaking: false });
            }
          }
        }, 180);
      } catch {
        // VAD optional if AudioContext unavailable
      }
    },
    [stopVad],
  );

  const joinVoice = useCallback(async () => {
    if (inVoiceRef.current || joining) return;
    setVoiceError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setVoiceError('Microphone is not supported in this browser or requires HTTPS.');
      return;
    }
    setJoining(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      localStreamRef.current = stream;
      mutedRef.current = false;
      speakingRef.current = false;
      inVoiceRef.current = true;
      setMuted(false);
      setSpeaking(false);
      setInVoice(true);
      startVad(stream);
      gameSocket.joinVoice(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/denied|permission/i.test(msg)) {
        setVoiceError('Microphone permission denied. Allow mic access in browser/Telegram settings.');
      } else {
        setVoiceError('Could not access microphone. Check device permissions and try again.');
      }
    } finally {
      setJoining(false);
    }
  }, [joining, startVad]);

  const leaveVoice = useCallback(() => {
    setVoiceError(null);
    teardownVoice(true);
  }, [teardownVoice]);

  const toggleMute = useCallback(() => {
    if (!inVoiceRef.current || !localStreamRef.current) return;
    const nextMuted = !mutedRef.current;
    mutedRef.current = nextMuted;
    localStreamRef.current.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    setMuted(nextMuted);
    if (nextMuted) {
      speakingRef.current = false;
      setSpeaking(false);
    }
    gameSocket.updateVoiceState({ muted: nextMuted, ...(nextMuted ? { speaking: false } : {}) });
  }, []);

  const startRecording = useCallback(async () => {
    if (recording || sendingVoiceNote) return;
    setVoiceError(null);
    if (typeof MediaRecorder === 'undefined') {
      setVoiceError('Voice recording is not supported in this browser.');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setVoiceError('Microphone access requires HTTPS or a supported browser.');
      return;
    }

    try {
      // Reuse active unmuted mic stream if already in voice chat, else open dedicated stream
      let stream = localStreamRef.current && !mutedRef.current ? localStreamRef.current : null;
      if (!stream) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
          video: false,
        });
      }
      recStreamRef.current = stream;
      recCancelFlagRef.current = false;
      recChunksRef.current = [];

      const mimeType = pickSupportedAudioMime();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32000 })
        : new MediaRecorder(stream);
      recRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const wasCancelled = recCancelFlagRef.current;
        const durationSec = Math.max(1, Math.min(MAX_RECORD_SEC, Math.round((Date.now() - recStartedAtRef.current) / 1000)));
        const chunks = recChunksRef.current;
        recChunksRef.current = [];
        recRef.current = null;
        cleanupRecorderMedia();

        if (wasCancelled || chunks.length === 0) return;

        const blob = new Blob(chunks, { type: mimeType || chunks[0]?.type || 'audio/webm' });
        if (blob.size < 400) {
          setVoiceError('Recording too short — hold/speak at least 1 second.');
          return;
        }
        setSendingVoiceNote(true);
        blobToDataUrl(blob)
          .then((dataUrl) => {
            if (dataUrl.length > MAX_DATA_URL_BYTES) {
              setVoiceError('Recording too large. Try a shorter voice clip (under 25s).');
              return;
            }
            if (roomId) {
              gameSocket.sendVoiceNote(dataUrl, durationSec);
            } else {
              onLocalVoiceNote?.(dataUrl, durationSec);
            }
          })
          .catch(() => setVoiceError('Failed to process voice recording.'))
          .finally(() => setSendingVoiceNote(false));
      };

      // Live mic level meter for recording UI
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          recMeterCtxRef.current = ctx;
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 128;
          src.connect(analyser);
          const buf = new Uint8Array(analyser.frequencyBinCount);
          const tick = () => {
            analyser.getByteFrequencyData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) sum += buf[i];
            setMicLevel(Math.min(1, sum / (buf.length * 75)));
            recMeterRafRef.current = requestAnimationFrame(tick);
          };
          recMeterRafRef.current = requestAnimationFrame(tick);
        }
      } catch {
        // Optional level meter
      }

      recStartedAtRef.current = Date.now();
      setRecording(true);
      setRecordingSec(0);
      recorder.start(250);

      recTimerRef.current = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - recStartedAtRef.current) / 1000);
        setRecordingSec(elapsed);
        if (elapsed >= MAX_RECORD_SEC) {
          stopAndSendRecording();
        }
      }, 250);
    } catch (err) {
      cleanupRecorderMedia();
      const msg = err instanceof Error ? err.message : '';
      if (/denied|permission/i.test(msg)) {
        setVoiceError('Microphone permission denied. Allow mic access to record voice.');
      } else {
        setVoiceError('Could not start voice recording.');
      }
    }
  }, [recording, sendingVoiceNote, cleanupRecorderMedia, roomId, onLocalVoiceNote, stopAndSendRecording]);

  return {
    inVoice,
    muted,
    speaking,
    joining,
    voiceError,
    clearError,
    joinVoice,
    leaveVoice,
    toggleMute,
    recording,
    recordingSec,
    maxRecordSec: MAX_RECORD_SEC,
    micLevel,
    sendingVoiceNote,
    startRecording,
    stopAndSendRecording,
    cancelRecording,
  };
}
