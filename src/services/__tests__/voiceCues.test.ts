import { Platform } from 'react-native';
import * as Speech from 'expo-speech';
import { setAudioModeAsync, setIsAudioActiveAsync } from 'expo-audio';
import {
  buildLapCueText,
  speakLapCue,
  __resetVoiceCuesForTests,
} from '../voiceCues';

const originalOS = Platform.OS;

function setOS(os: string) {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
}

beforeEach(() => {
  __resetVoiceCuesForTests();
  jest.clearAllMocks();
});

afterAll(() => setOS(originalOS));

describe('buildLapCueText', () => {
  it('prefers the Ghost Pacer coach cue when present', () => {
    expect(
      buildLapCueText({ lapNumber: 3, totalElapsedSeconds: 200, coachCue: 'Lap 3 complete. 4 seconds ahead of your PR!' })
    ).toBe('Lap 3 complete. 4 seconds ahead of your PR!');
  });

  it('falls back to lap number and total time', () => {
    expect(buildLapCueText({ lapNumber: 2, totalElapsedSeconds: 125 })).toBe(
      'Lap 2 complete. Total time: 2 minutes and 5 seconds.'
    );
    expect(buildLapCueText({ lapNumber: 1, totalElapsedSeconds: 42 })).toBe(
      'Lap 1 complete. Total time: 42 seconds.'
    );
  });
});

describe('speakLapCue', () => {
  it('configures a ducking background audio session on iOS and releases it after speaking', async () => {
    setOS('ios');
    const spoken = await speakLapCue({ sessionId: 111, lapNumber: 1, text: 'Lap 1 complete.' });

    expect(spoken).toBe(true);
    expect(setAudioModeAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        playsInSilentMode: true,
        shouldPlayInBackground: true,
        interruptionMode: 'duckOthers',
        allowsRecording: false,
      })
    );
    expect(setIsAudioActiveAsync).toHaveBeenCalledWith(true);
    expect(Speech.speak).toHaveBeenCalledWith('Lap 1 complete.', expect.objectContaining({ language: 'en' }));
    // Mock invokes onDone synchronously -> session released so music un-ducks
    expect(setIsAudioActiveAsync).toHaveBeenLastCalledWith(false);
  });

  it('configures the audio mode only once across multiple cues', async () => {
    setOS('ios');
    await speakLapCue({ sessionId: 222, lapNumber: 1, text: 'a' });
    await speakLapCue({ sessionId: 222, lapNumber: 2, text: 'b' });
    expect(setAudioModeAsync).toHaveBeenCalledTimes(1);
    expect(Speech.speak).toHaveBeenCalledTimes(2);
  });

  it('de-duplicates the same lap for the same session (foreground + background)', async () => {
    setOS('ios');
    const first = await speakLapCue({ sessionId: 333, lapNumber: 4, text: 'Lap 4' });
    const second = await speakLapCue({ sessionId: 333, lapNumber: 4, text: 'Lap 4 again' });
    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(Speech.speak).toHaveBeenCalledTimes(1);
  });

  it('speaks the same lap number again for a new session', async () => {
    setOS('ios');
    await speakLapCue({ sessionId: 444, lapNumber: 1, text: 'x' });
    await speakLapCue({ sessionId: 555, lapNumber: 1, text: 'y' });
    expect(Speech.speak).toHaveBeenCalledTimes(2);
  });

  it('does not touch the iOS audio session on Android', async () => {
    setOS('android');
    await speakLapCue({ sessionId: 666, lapNumber: 1, text: 'z' });
    expect(setAudioModeAsync).not.toHaveBeenCalled();
    expect(setIsAudioActiveAsync).not.toHaveBeenCalled();
    expect(Speech.speak).toHaveBeenCalledTimes(1);
  });

  it('ignores empty text or invalid lap numbers', async () => {
    expect(await speakLapCue({ sessionId: 1, lapNumber: 0, text: 'x' })).toBe(false);
    expect(await speakLapCue({ sessionId: 1, lapNumber: 1, text: '' })).toBe(false);
    expect(Speech.speak).not.toHaveBeenCalled();
  });

  it('never throws when the audio session fails to configure', async () => {
    setOS('ios');
    (setAudioModeAsync as jest.Mock).mockRejectedValueOnce(new Error('session error'));
    (setIsAudioActiveAsync as jest.Mock).mockRejectedValueOnce(new Error('activate error'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(speakLapCue({ sessionId: 777, lapNumber: 1, text: 'ok' })).resolves.toBe(true);
    expect(Speech.speak).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
