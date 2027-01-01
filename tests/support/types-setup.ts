import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  downloadPiTypes,
  findPiTypes,
} from '../../extensions/runtime/pi-types.ts';
import { runningPi } from '../../extensions/runtime/running-pi.ts';

export default async function setup(): Promise<void> {
  process.env.PI_DEV_CACHE_DIR = join(tmpdir(), 'pi-dev-test-cache');
  const { version } = runningPi();
  if (!findPiTypes(version, tmpdir())) {
    await downloadPiTypes(version);
  }
}
