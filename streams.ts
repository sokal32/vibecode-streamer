// Test streams taken from https://test-streams.mux.dev/
export const streams: Record<string, string> = {
  BigBuckBunny: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
  ARTEChina: 'https://test-streams.mux.dev/test_001/stream.m3u8',
  DKTurntable: 'https://test-streams.mux.dev/pts_shift/master.m3u8', // PTS shifted by 2.3s
  TearsOfSteal: 'https://test-streams.mux.dev/tos_ismc/main.m3u8', // With IMSC Captions
};

export const DEFAULT_STREAM = 'BigBuckBunny';

export function isPreset(stream: string): boolean {
  return Object.hasOwn(streams, stream);
}

/** Name for metrics. Custom URLs share one: every distinct label is kept in memory for good. */
export function streamLabel(stream = DEFAULT_STREAM): string {
  return isPreset(stream) ? stream : 'custom';
}
