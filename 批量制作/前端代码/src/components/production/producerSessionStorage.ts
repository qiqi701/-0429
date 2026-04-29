/** 与 VideoProducer 的本地持久化一致；主「制作」页沿用无前缀 key，多开用后缀区分 */
const PROD_BASE_KEY = 'novelVideo:producerSettings:v1';

export function getProducerStorageKey(instanceId: string): string {
  if (instanceId === 'production' || !instanceId) return PROD_BASE_KEY;
  return `${PROD_BASE_KEY}:${instanceId.replace(/[^a-zA-Z0-9._-]+/g, '_')}`;
}
