import {
  activeLineIndex,
  decodeKaraokeText,
  encodeKaraokeText,
  parseLrc,
  type KaraokeMeta,
} from '../src/karaoke';

describe('karaoke metadata', () => {
  it('round-trips through the row text prefix', () => {
    const meta: KaraokeMeta = {
      startMs: 250,
      offsetMs: -120,
      lrc: '[00:01.00]Hello',
      title: 'Test Song',
      artist: 'Someone',
    };
    expect(decodeKaraokeText(encodeKaraokeText(meta))).toEqual(meta);
  });

  it('ignores ordinary text and broken payloads', () => {
    expect(decodeKaraokeText('hello')).toBeNull();
    expect(decodeKaraokeText('karaoke:v1:{oops')).toBeNull();
    expect(decodeKaraokeText('')).toBeNull();
  });
});

describe('LRC parsing', () => {
  it('parses line timestamps and multiple tags', () => {
    const lines = parseLrc('[00:12.50]Hello\n[00:15.00]World\n[00:20.00][00:25.00]Again');
    expect(lines.map(l => [l.at, l.text])).toEqual([
      [12500, 'Hello'],
      [15000, 'World'],
      [20000, 'Again'],
      [25000, 'Again'],
    ]);
  });

  it('parses enhanced word timings', () => {
    const [line] = parseLrc('[00:12.50]<00:12.50>Hel<00:13.00>lo');
    expect(line.text).toBe('Hello');
    expect(line.words).toEqual([
      { at: 12500, text: 'Hel' },
      { at: 13000, text: 'lo' },
    ]);
  });

  it('applies the file-wide offset tag', () => {
    const lines = parseLrc('[offset:500]\n[00:10.00]Late');
    expect(lines[0].at).toBe(10500);
  });
});

describe('active line', () => {
  const lines = [
    { at: 1000, text: 'a', words: null },
    { at: 5000, text: 'b', words: null },
    { at: 9000, text: 'c', words: null },
  ];

  it('finds the line playing at a timestamp', () => {
    expect(activeLineIndex(lines, 500)).toBe(-1);
    expect(activeLineIndex(lines, 4999)).toBe(0);
    expect(activeLineIndex(lines, 5000)).toBe(1);
    expect(activeLineIndex(lines, 12000)).toBe(2);
  });
});
