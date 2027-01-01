import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export const REQUEST_LIMIT_VARIABLE = 'PI_DEV_REQUEST_LIMIT';
export const REQUEST_SENT = 'pi-dev:request';
export const REQUEST_REFUSED = 'pi-dev:request-refused';

export default function requestLimit(pi: ExtensionAPI): void {
  const limit = Number(process.env[REQUEST_LIMIT_VARIABLE]) || 0;
  let requests = 0;

  pi.on('before_provider_headers', async () => {
    requests += 1;
    const isAllowed = requests <= limit;
    process.stderr.write(`\n${isAllowed ? REQUEST_SENT : REQUEST_REFUSED}\n`);
    if (!isAllowed) {
      await new Promise<never>(() => {});
    }
  });
  pi.on('session_before_compact', () => ({ cancel: true }));
  pi.on('cache_warming_decision', () => ({ action: 'stop' }));
}
