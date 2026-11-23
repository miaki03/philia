/**
 * ID 生成（契约目录里的唯一"实现"：全链路共用一份，避免各处自己造 id）。
 *
 * 用 ULID：26 字符、Crockford Base32、按时间有序，日志/文件里人眼可读，
 * 也方便 `sort` 出生成顺序。不引第三方依赖（需求只有"唯一 + 有序 + 字符串"）。
 *
 * 契约：任何跨模块传递的 id（事件、信封、echo、死信、记忆条目）都用 `ulid()`。
 */

import { randomBytes } from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RANDOM_BYTES = 10;

let lastTime = -1;
let lastRandom: Uint8Array = randomBytes(RANDOM_BYTES);

function encodeTime(ms: number): string {
  let value = ms;
  let out = '';
  for (let i = 0; i < 10; i += 1) {
    out = CROCKFORD[value % 32]! + out;
    value = Math.floor(value / 32);
  }
  return out;
}

function encodeRandom(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let out = '';
  for (let i = 0; i < 16; i += 1) {
    out = CROCKFORD[Number(value & 31n)]! + out;
    value >>= 5n;
  }
  return out;
}

function incrementRandom(bytes: Uint8Array): void {
  for (let i = bytes.length - 1; i >= 0; i -= 1) {
    const current = bytes[i] ?? 0;
    if (current === 0xff) {
      bytes[i] = 0;
      continue;
    }
    bytes[i] = current + 1;
    return;
  }
  // 80 bit 全 1 的溢出：重抽（概率可忽略）
  bytes.set(randomBytes(RANDOM_BYTES));
}

/**
 * 生成一个 26 字符 ULID。
 * 同毫秒内递增随机段，保证唯一；时钟回拨时沿用上次时间戳的随机段并递增，
 * 因此仍唯一（顺序可能略乱，但不会重复）。
 */
export function ulid(now: number = Date.now()): string {
  if (now === lastTime) {
    incrementRandom(lastRandom);
  } else if (now > lastTime) {
    lastTime = now;
    lastRandom = randomBytes(RANDOM_BYTES);
  } else {
    incrementRandom(lastRandom);
  }
  return encodeTime(now) + encodeRandom(lastRandom);
}

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function isUlid(value: string): boolean {
  return ULID_RE.test(value);
}

/** 取 ULID 内嵌的毫秒时间戳；非法返回 undefined。 */
export function ulidTime(value: string): number | undefined {
  if (!isUlid(value)) return undefined;
  let time = 0;
  for (let i = 0; i < 10; i += 1) time = time * 32 + CROCKFORD.indexOf(value[i]!);
  return time;
}
