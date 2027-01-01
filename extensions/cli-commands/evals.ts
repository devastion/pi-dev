import { realpathSync } from 'node:fs';
import { UsageError } from '../commands.ts';
import { projectTrust } from '../describe-setup.ts';
import {
  describeEvalPlan,
  foldersThatRunCode,
  planEvals,
  runEvals,
} from '../evals.ts';
import { agentDir, isWithin } from '../paths.ts';
import { untilInterrupted } from '../runtime/child-processes.ts';
import type { CliCommand } from './command.ts';

export const evalsCommand: CliCommand = {
  name: 'evals',
  usage: 'evals <skill...> --model <provider/id> [--runs <n>] [--yes]',
  description:
    "Run each task in the skill's evals/tasks.json with a real model, with and without the skill, and compare. The model's tools run with your permissions, without a sandbox; without --yes it only prints the plan",
  options: {
    model: { type: 'string' },
    runs: { type: 'string' },
    yes: { type: 'boolean' },
  },
  run: async ({ cwd, args, text, flag, findPi }) => {
    const plan = planEvals(cwd, args, Number(text('runs') ?? 1));
    const model = text('model');
    if (!model) {
      throw new UsageError(
        'evals needs --model <provider/id>. Models from extensions do not work here.',
      );
    }
    if (!flag('yes')) {
      throw new UsageError(
        `${describeEvalPlan(plan, model)}\nAdd --yes to start them.`,
      );
    }
    const untrusted = flag('approve')
      ? []
      : foldersThatRunCode(plan).filter((dir) => !isTrusted(dir));
    if (untrusted.length > 0) {
      throw new UsageError(
        `The evals in ${untrusted.join(', ')} run commands or give the model bash, and that folder is not trusted. Pass --approve for one run, or trust it in pi.`,
      );
    }
    const { launcher } = await findPi();
    return untilInterrupted((signal) =>
      runEvals(plan, launcher, { model, signal }),
    );
  },
};

function isTrusted(dir: string): boolean {
  const user = agentDir();
  return (
    isWithin(user, dir) ||
    isWithin(user, realpathSync(dir)) ||
    projectTrust(dir) === true
  );
}
