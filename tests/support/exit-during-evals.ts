import { existsSync, readFileSync } from 'node:fs';
import { planEvals, runEvals } from '../../extensions/evals.ts';

const [project = '', pidFile = '', command = '', ...args] =
  process.argv.slice(2);

setInterval(() => {
  if (
    existsSync(pidFile) &&
    readFileSync(pidFile, 'utf8').split('\n').length > 2
  ) {
    process.exit(0);
  }
}, 100);

await runEvals(
  planEvals(project, ['skills']),
  { command, args },
  { model: 'local/m' },
);
