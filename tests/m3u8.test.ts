import { parseM3U8, encodeM3U8, createTag, withAttribute, withTag } from '../src/m3u8';

describe('M3U8 manifest parsing, modifying, and encoding', () => {
  it('should encode a segment that was added', () => {
    const playlist = parseM3U8('#EXTM3U\n#EXTINF:9.009,Segment 1\nsegment-0.ts');
    playlist.segments!.push({ duration: 9.009, uri: 'segment-1.ts', tags: [createTag('EXTINF', '9.009,Segment 2')] });

    expect(parseM3U8(encodeM3U8(playlist)).segments).toMatchObject([
      { uri: 'segment-0.ts', title: 'Segment 1', duration: 9.009 },
      { uri: 'segment-1.ts', title: 'Segment 2', duration: 9.009 },
    ]);
  });

  it('should return a playlist unchanged when nothing was modified', () => {
    const manifest = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:10
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://a,b=c",KEYFORMAT="com.apple.streamingkeydelivery",KEYFORMATVERSIONS="1"
#EXT-X-MAP:URI="init.mp4",BYTERANGE="718@0"
#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:00.000Z
#EXTINF:9.009,A title, with a comma
#EXT-X-BYTERANGE:100@718
main.mp4
#EXT-X-CUE-OUT:30
#EXTINF:9.009,
main.mp4
#EXT-X-SOMETHING-NEW:1
#EXT-X-DISCONTINUITY
#EXTINF:9.009,
main.mp4`;

    expect(encodeM3U8(parseM3U8(manifest))).toBe(manifest);
  });

  it('should read segment properties from tags on either side of EXTINF', () => {
    const { segments } = parseM3U8(`#EXTM3U
#EXT-X-DISCONTINUITY
#EXT-X-BYTERANGE:100@0
#EXTINF:10,
a.ts
#EXTINF:10,
#EXT-X-DISCONTINUITY
#EXT-X-BYTERANGE:200@100
b.ts
#EXTINF:10,
c.ts`);

    expect(segments!.map(s => s.discontinuity)).toEqual([true, true, undefined]);
    expect(segments!.map(s => s.byteRange)).toEqual(['100@0', '200@100', undefined]);
  });

  it('should not take a title with "=" for attributes', () => {
    const { segments } = parseM3U8('#EXTM3U\n#EXTINF:9.5,id=1,name=x\na.ts');
    expect(segments![0]).toMatchObject({ duration: 9.5, title: 'id=1,name=x' });
  });

  it('should parse quoted, unquoted and empty attributes', () => {
    const { variants } = parseM3U8('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100, CODECS="avc1,mp4a",NAME="",FRAME-RATE=29.97\nv.m3u8');
    expect(variants![0]).toMatchObject({ uri: 'v.m3u8', bandwidth: 100, codecs: 'avc1,mp4a', frameRate: 29.97 });
    expect(variants![0].attributes.NAME).toBe('');
  });

  it('should change one attribute and keep the text of the others', () => {
    const [tag] = parseM3U8('#EXTM3U\n#EXT-X-MEDIA:NAME="x,URI=y",URI="a.m3u8",CHANNELS="2"').tags;

    expect(withAttribute(tag, 'URI', 'b.m3u8').rawLine).toBe('#EXT-X-MEDIA:NAME="x,URI=y",URI="b.m3u8",CHANNELS="2"');
    expect(withAttribute(tag, 'LANGUAGE', 'en').rawLine).toBe(`${tag.rawLine},LANGUAGE="en"`);
    expect(tag.attributes!.URI).toBe('a.m3u8');
  });

  it('should replace a tag in place or add it', () => {
    const tags = [createTag('EXT-X-VERSION', '3'), createTag('EXT-X-ENDLIST')];

    expect(withTag(tags, 'EXT-X-VERSION', '7').map(t => t.rawLine)).toEqual(['#EXT-X-VERSION:7', '#EXT-X-ENDLIST']);
    expect(withTag(tags, 'EXT-X-START', 'TIME-OFFSET=0').map(t => t.rawLine)).toContain('#EXT-X-START:TIME-OFFSET=0');
    expect(tags).toHaveLength(2);
  });

  it('should reject text that is not a playlist', () => {
    expect(() => parseM3U8('<html></html>')).toThrow('must start with #EXTM3U');
  });
});
