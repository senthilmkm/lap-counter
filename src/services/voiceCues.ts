import { Platform } from 'react-native';
import * as Speech from 'expo-speech';
import { setAudioModeAsync, setIsAudioActiveAsync } from 'expo-audio';

/**
 * Voice cue service shared by the foreground lap effect and the background
 * location task.
 *
 * Responsibilities:
 *  - Configure the iOS audio session so spoken cues play while the screen is
 *    locked (requires the `audio` UIBackgroundMode) and temporarily *duck*
 *    other apps' music instead of stopping it.
 *  - Release the audio session after each utterance so ducked music returns
 *    to full volume between laps.
 *  - De-duplicate cues so a lap announced by the background task is not
 *    announced again by the foreground effect (and vice versa).
 *
 * Every call is best-effort: failures are swallowed so voice cues can never
 * break lap counting.
 */

let audioModeConfigured = false;
let pendingUtterances = 0;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;

const MAX_SPOKEN_KEYS = 200;
const spokenKeys: string[] = [];
const spokenKeySet = new Set<string>();

/** Safety net: release the session even if Speech never reports completion. */
const RELEASE_FALLBACK_MS = 15000;

async function ensureAudioMode(): Promise<void> {
  if (audioModeConfigured) return;
  try {
    await setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'duckOthers',
      allowsRecording: false,
    });
    audioModeConfigured = true;
  } catch (e) {
    console.warn('Voice cues: failed to configure audio mode:', e);
  }
}

async function releaseAudioSession(): Promise<void> {
  if (releaseTimer) {
    clearTimeout(releaseTimer);
    releaseTimer = null;
  }
  if (Platform.OS !== 'ios') return;
  try {
    // Deactivating the session lets ducked music return to normal volume.
    await setIsAudioActiveAsync(false);
  } catch {
    // ignore
  }
}

function onUtteranceFinished(): void {
  pendingUtterances = Math.max(0, pendingUtterances - 1);
  if (pendingUtterances === 0) {
    void releaseAudioSession();
  }
}

function markSpoken(key: string): boolean {
  if (spokenKeySet.has(key)) return false;
  spokenKeySet.add(key);
  spokenKeys.push(key);
  if (spokenKeys.length > MAX_SPOKEN_KEYS) {
    const oldest = spokenKeys.shift();
    if (oldest) spokenKeySet.delete(oldest);
  }
  return true;
}

/**
 * Builds the spoken text for a completed lap. Uses the Ghost Pacer coach cue
 * when available, otherwise announces the lap number and total elapsed time.
 */
export function buildLapCueText(params: {
  lapNumber: number;
  totalElapsedSeconds: number;
  coachCue?: string | null;
}): string {
  if (params.coachCue && params.coachCue.trim().length > 0) {
    return params.coachCue;
  }
  const total = Math.max(0, Math.floor(params.totalElapsedSeconds));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  const timeStr = minutes > 0 ? `${minutes} minutes and ${seconds} seconds` : `${seconds} seconds`;
  return `Lap ${params.lapNumber} complete. Total time: ${timeStr}.`;
}

/**
 * Speak a lap cue once per (session, lap). Returns true if the cue was spoken,
 * false if it was skipped as a duplicate or failed.
 */
export async function speakLapCue(params: {
  sessionId: number | string | null | undefined;
  lapNumber: number;
  text: string;
}): Promise<boolean> {
  const { sessionId, lapNumber, text } = params;
  if (!text || lapNumber <= 0) return false;

  const key = `${sessionId ?? 'session'}:${lapNumber}`;
  if (!markSpoken(key)) return false;

  try {
    if (Platform.OS === 'ios') {
      await ensureAudioMode();
      try {
        await setIsAudioActiveAsync(true);
      } catch {
        // ignore — Speech will still attempt to play
      }
    }

    pendingUtterances += 1;
    if (releaseTimer) clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => {
      pendingUtterances = 0;
      void releaseAudioSession();
    }, RELEASE_FALLBACK_MS);

    Speech.speak(text, {
      language: 'en',
      onDone: onUtteranceFinished,
      onStopped: onUtteranceFinished,
      onError: () => onUtteranceFinished(),
    });
    return true;
  } catch (e) {
    console.warn('Voice cues: failed to speak lap cue:', e);
    onUtteranceFinished();
    return false;
  }
}

/** Test-only helper to reset module state between tests. */
export function __resetVoiceCuesForTests(): void {
  audioModeConfigured = false;
  pendingUtterances = 0;
  if (releaseTimer) {
    clearTimeout(releaseTimer);
    releaseTimer = null;
  }
  spokenKeys.length = 0;
  spokenKeySet.clear();
}
