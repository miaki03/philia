import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MessageSegment } from '../../../src/contracts/index.js';
import {
  arrayToCq,
  arrayToSegments,
  escapeCq,
  extractPlainText,
  findSegment,
  parseCqString,
  segmentFromRaw,
  segmentToRaw,
  segmentsToArray,
  segmentsToCq,
  unescapeCq,
} from '../../../src/channel/onebot11/cq.js';
import type { OneBot11RawSegment } from '../../../src/channel/onebot11/types.js';

describe('CQ 码解析', () => {
  it('无 CQ 码的纯文本整段成为 text', () => {
    assert.deepEqual(parseCqString('在吗'), [{ type: 'text', text: '在吗' }]);
  });

  it('解析 at/reply 段并保留两侧文本', () => {
    const segments = parseCqString('[CQ:at,qq=10000] 早[&amp;]好[CQ:reply,id=456]');
    assert.deepEqual(segments, [
      { type: 'at', qq: '10000' },
      { type: 'text', text: ' 早[&]好' },
      { type: 'reply', messageId: '456' },
    ]);
  });

  it('解析 image 的 url / sub_type 参数', () => {
    const segments = parseCqString('[CQ:image,file=abc.jpg,url=http://example.com/a.jpg,sub_type=1]');
    assert.deepEqual(segments, [
      { type: 'image', file: 'abc.jpg', url: 'http://example.com/a.jpg', subType: 1 },
    ]);
  });

  it('未知 CQ 类型降级为 other 并保留原始 data', () => {
    const segments = parseCqString('[CQ:poke,id=7,type=1]');
    assert.deepEqual(segments, [{ type: 'other', originalType: 'poke', data: { id: '7', type: '1' } }]);
  });

  it('空字符串解析为空数组（可往返）', () => {
    assert.deepEqual(parseCqString(''), []);
    assert.equal(segmentsToCq(parseCqString('')), '');
  });

  it('非法 CQ 片段按普通文本处理，不炸', () => {
    const segments = parseCqString('[CQ:]坏码');
    assert.deepEqual(segments, [{ type: 'text', text: '[CQ:]坏码' }]);
  });
});

describe('CQ 码序列化', () => {
  it('文本转义 & [ ] ,', () => {
    assert.equal(escapeCq('a,b[c]&d'), 'a&#44;b&#91;c&#93;&amp;d');
    assert.equal(unescapeCq('a&#44;b&#91;c&#93;&amp;d'), 'a,b[c]&d');
  });

  it('文本段往返不丢字符', () => {
    const text = '逗号,方括号[&]都转义';
    const cq = segmentsToCq([{ type: 'text', text }]);
    assert.deepEqual(parseCqString(cq), [{ type: 'text', text }]);
  });

  it('数组格式段 → CQ 字符串带参数', () => {
    assert.equal(
      segmentsToCq([
        { type: 'at', qq: '10000' },
        { type: 'image', file: 'a.jpg', url: 'http://x/a.jpg', subType: 1 },
        { type: 'text', text: ' 看图' },
      ]),
      '[CQ:at,qq=10000][CQ:image,file=a.jpg,url=http://x/a.jpg,sub_type=1] 看图',
    );
  });

  it('other 段按原始类型序列化', () => {
    assert.equal(
      segmentsToCq([{ type: 'other', originalType: 'poke', data: { id: '7' } }]),
      '[CQ:poke,id=7]',
    );
  });
});

describe('数组格式段转换', () => {
  it('覆盖所有标准段类型', () => {
    const raw: OneBot11RawSegment[] = [
      { type: 'text', data: { text: 'hi' } },
      { type: 'at', data: { qq: 'all' } },
      { type: 'face', data: { id: '13' } },
      { type: 'image', data: { file: 'f.jpg', url: 'http://x', sub_type: 0 } },
      { type: 'reply', data: { id: '42' } },
      { type: 'record', data: { file: 'r.amr', url: 'http://r' } },
      { type: 'video', data: { file: 'v.mp4', url: 'http://v' } },
      { type: 'file', data: { file: 'd.bin', name: '资料.bin' } },
      { type: 'json', data: { data: '{"k":1}' } },
      { type: 'xml', data: { data: '<xml/>' } },
      { type: 'forward', data: { id: '777' } },
      { type: 'mystery', data: { foo: 'bar' } },
    ];
    const segments = arrayToSegments(raw);
    assert.deepEqual(segments, [
      { type: 'text', text: 'hi' },
      { type: 'at', qq: 'all' },
      { type: 'face', id: '13' },
      { type: 'image', file: 'f.jpg', url: 'http://x', subType: 0 },
      { type: 'reply', messageId: '42' },
      { type: 'record', file: 'r.amr', url: 'http://r' },
      { type: 'video', file: 'v.mp4', url: 'http://v' },
      { type: 'file', file: 'd.bin', name: '资料.bin' },
      { type: 'json', data: '{"k":1}' },
      { type: 'xml', data: '<xml/>' },
      { type: 'forward', id: '777' },
      { type: 'other', originalType: 'mystery', data: { foo: 'bar' } },
    ]);
  });

  it('json 段 data 是对象时转成字符串（不丢信息）', () => {
    const segments = arrayToSegments([{ type: 'json', data: { data: { app: 'x' } } }]);
    assert.deepEqual(segments, [{ type: 'json', data: '{"app":"x"}' }]);
  });

  it('标准化段 → 数组格式 → 标准化段往返一致', () => {
    const segments: MessageSegment[] = [
      { type: 'text', text: '你好' },
      { type: 'at', qq: '10000' },
      { type: 'image', file: 'a.jpg' },
      { type: 'other', originalType: 'poke', data: { id: '7' } },
    ];
    assert.deepEqual(arrayToSegments(segmentsToArray(segments)), segments);
  });

  it('segmentFromRaw / segmentToRaw 对未知类型对称', () => {
    const raw: OneBot11RawSegment = { type: 'markdown', data: { text: '# hi' } };
    const segment = segmentFromRaw(raw);
    assert.deepEqual(segment, { type: 'other', originalType: 'markdown', data: { text: '# hi' } });
    assert.deepEqual(segmentToRaw(segment), raw);
  });

  it('arrayToCq 是数组段 → CQ 的快捷方式', () => {
    assert.equal(arrayToCq([{ type: 'at', data: { qq: '1' } }, { type: 'text', data: { text: '你' } }]), '[CQ:at,qq=1]你');
  });
});

describe('plainText 提取', () => {
  it('文本保留，媒体/at 用可读占位符', () => {
    const plain = extractPlainText([
      { type: 'text', text: '早' },
      { type: 'at', qq: 'all' },
      { type: 'image', file: 'a.jpg' },
      { type: 'face', id: '1' },
      { type: 'reply', messageId: '9' },
      { type: 'other', originalType: 'poke', data: {} },
    ]);
    assert.equal(plain, '早@全体成员[图片][表情][poke]');
  });
});

describe('findSegment', () => {
  it('按类型找第一个段', () => {
    const segments: MessageSegment[] = [
      { type: 'text', text: 'x' },
      { type: 'reply', messageId: '1' },
      { type: 'reply', messageId: '2' },
    ];
    assert.deepEqual(findSegment(segments, 'reply'), { type: 'reply', messageId: '1' });
    assert.equal(findSegment(segments, 'at'), undefined);
  });
});
