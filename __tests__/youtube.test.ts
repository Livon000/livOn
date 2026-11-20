import { decodeYoutubeEntities, parseYoutubeId } from '../src/youtube';

// `src/youtube.ts` talks to Supabase for search; these tests only exercise pure
// helpers, so keep the real client (and its sockets/timers) out of the run.
jest.mock('../src/supabase', () => ({
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'anon',
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}));

/**
 * The Data API escapes titles, so without decoding users see
 * "Adele &amp; The Roots Sing &quot;Hello&quot;" in the picker.
 */
describe('YouTube entity decoding', () => {
  it('decodes the named entities the API actually emits', () => {
    expect(decodeYoutubeEntities('Adele &amp; The Roots')).toBe('Adele & The Roots');
    expect(decodeYoutubeEntities('Sing &quot;Hello&quot;')).toBe('Sing "Hello"');
    expect(decodeYoutubeEntities('a &lt;b&gt; c')).toBe('a <b> c');
    expect(decodeYoutubeEntities('it&apos;s')).toBe("it's");
  });

  it('decodes numeric references, decimal and hex', () => {
    expect(decodeYoutubeEntities('caf&#233;')).toBe('café');
    expect(decodeYoutubeEntities('caf&#xE9;')).toBe('café');
    expect(decodeYoutubeEntities('&#128512;')).toBe('😀');
  });

  it('leaves unknown or malformed entities alone', () => {
    expect(decodeYoutubeEntities('100 & 200')).toBe('100 & 200');
    expect(decodeYoutubeEntities('&notarealentity;')).toBe('&notarealentity;');
    expect(decodeYoutubeEntities('&amp')).toBe('&amp');
    expect(decodeYoutubeEntities('&#0;')).toBe('&#0;');
  });

  it('handles a realistic escaped title', () => {
    expect(
      decodeYoutubeEntities('Jimmy Fallon, Adele &amp; The Roots Sing &quot;Hello&quot;')
    ).toBe('Jimmy Fallon, Adele & The Roots Sing "Hello"');
  });
});

describe('YouTube link parsing', () => {
  it('accepts every link shape a user can copy', () => {
    const id = 'dQw4w9WgXcQ';
    expect(parseYoutubeId(id)).toBe(id);
    expect(parseYoutubeId(`https://www.youtube.com/watch?v=${id}`)).toBe(id);
    expect(parseYoutubeId(`https://youtube.com/watch?v=${id}&t=42s`)).toBe(id);
    expect(parseYoutubeId(`https://m.youtube.com/watch?v=${id}`)).toBe(id);
    expect(parseYoutubeId(`https://youtu.be/${id}?si=abc`)).toBe(id);
    expect(parseYoutubeId(`https://www.youtube.com/shorts/${id}`)).toBe(id);
    expect(parseYoutubeId(`https://www.youtube.com/embed/${id}`)).toBe(id);
    expect(parseYoutubeId(`  https://youtu.be/${id}  `)).toBe(id);
  });

  it('rejects anything that is not a video', () => {
    expect(parseYoutubeId('')).toBeNull();
    expect(parseYoutubeId('adele hello')).toBeNull();
    expect(parseYoutubeId('https://www.youtube.com/')).toBeNull();
    expect(parseYoutubeId('https://example.com/watch?v=dQw4w9WgXcQ')).toBeNull();
  });
});
