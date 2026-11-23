/**
 * OneBot 11 通道适配器入口（T2）。
 *
 * 用法（T5 装配）：
 *   const channel = createOneBot11Channel(config.channel, { logger });
 *   channel.onEvent((event) => bus.publish('inbound.event', event, { ... }));
 *   await channel.connect();
 */

export type {
  OneBot11RawEvent,
  OneBot11RawSegment,
  OneBot11Sender,
  OneBot11Status,
  OneBot11ActionRequest,
  OneBot11ActionResponse,
  OneBot11MessageField,
} from './types.js';

export {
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
} from './cq.js';

export {
  isMessagePostType,
  isSupportedMessageType,
  parseMessageField,
  toInboundEvent,
} from './translate.js';
export type { TranslateContext } from './translate.js';

export { OneBot11Channel, createOneBot11Channel, toApiId } from './client.js';
export type {
  OneBot11ChannelOptions,
  ReconnectConfig,
  CreateOneBot11ChannelDeps,
} from './client.js';

export { NoopEscalation, createNoopEscalation } from './escalation.js';
