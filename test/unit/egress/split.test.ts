import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { splitTextForSegments } from '../../../src/egress/index.js';

const opts = { maxCharsPerSegment: 180, maxSegments: 4 };
const chars = (text: string): number => Array.from(text).length;

describe('splitTextForSegments（按句拆段）', () => {
  it('空文本 → 空段', () => {
    assert.deepEqual(splitTextForSegments('', opts), {
      segments: [],
      truncated: false,
      droppedChars: 0,
      hardSplit: false,
    });
    assert.deepEqual(splitTextForSegments('   \n ', opts).segments, []);
  });

  it('短回复不拆：多句合并成一段（≤180 字）', () => {
    const result = splitTextForSegments('早呀。今天过得怎么样？要不要一起吃饭！', opts);
    assert.equal(result.segments.length, 1);
    assert.equal(result.segments[0], '早呀。今天过得怎么样？要不要一起吃饭！');
    assert.equal(result.truncated, false);
  });

  it('超过 180 字按句边界拆段，每段 ≤180，且不切坏标点', () => {
    const sentence = `${'很长的一句话'.repeat(10)}。`; // 61 字
    const text = sentence.repeat(4); // 244 字
    const result = splitTextForSegments(text, opts);
    assert.equal(result.segments.length, 2);
    for (const segment of result.segments) {
      assert.ok(chars(segment) <= 180, `段长 ${chars(segment)} 应 ≤180`);
    }
    assert.equal(result.segments.join(''), text, '拆段不应丢字');
    assert.equal(result.truncated, false);
  });

  it('没有标点的超长句按字数硬切（hardSplit=true）', () => {
    const text = '字'.repeat(500);
    const result = splitTextForSegments(text, opts);
    assert.equal(result.hardSplit, true);
    assert.equal(result.segments.length, 3); // 180 + 180 + 140
    assert.deepEqual(
      result.segments.map((segment) => chars(segment)),
      [180, 180, 140],
    );
    assert.equal(result.segments.join(''), text);
  });

  it('超过 maxSegments 时截断尾部，报告 droppedChars', () => {
    const sentence = `${'字'.repeat(100)}。`;
    const text = sentence.repeat(10); // 10 段
    const result = splitTextForSegments(text, opts);
    assert.equal(result.segments.length, 4);
    assert.equal(result.truncated, true);
    assert.ok(result.droppedChars > 0);
    for (const segment of result.segments) assert.ok(chars(segment) <= 180);
  });

  it('按码点计数，不切坏 emoji/代理对', () => {
    const emojiText = '😀😀😀😀😀';
    const result = splitTextForSegments(emojiText, { maxCharsPerSegment: 2, maxSegments: 10 });
    assert.deepEqual(result.segments, ['😀😀', '😀😀', '😀']);
    for (const segment of result.segments) assert.ok(Array.from(segment).length <= 2);
  });

  it('自定义 maxCharsPerSegment / maxSegments 生效', () => {
    const text = '一二三四五六七八九十。'.repeat(3);
    const result = splitTextForSegments(text, { maxCharsPerSegment: 12, maxSegments: 2 });
    assert.equal(result.segments.length, 2);
    for (const segment of result.segments) assert.ok(chars(segment) <= 12);
    assert.equal(result.truncated, true);
  });

  it('换行作为句边界', () => {
    const text = `${'甲'.repeat(100)}\n${'乙'.repeat(100)}`;
    const result = splitTextForSegments(text, opts);
    assert.equal(result.segments.length, 2);
    assert.equal(result.segments[0]?.startsWith('甲'), true);
    assert.equal(result.segments[1]?.startsWith('乙'), true);
  });
});
