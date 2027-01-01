import { UsageError } from '../commands.ts';
import {
  describePlan,
  planTriggerTests,
  runTriggerTests,
} from '../trigger-tests.ts';
import { untilInterrupted } from '../runtime/child-processes.ts';
import type { CliCommand } from './command.ts';

export const triggersCommand: CliCommand = {
  name: 'triggers',
  usage: 'triggers <skill...> --model <provider/id> [--runs <n>] [--yes]',
  description:
    "Ask a real model each query in the skill's evals/triggers.json and see whether it opens the skill. pi makes at most one model request per case and run, and a provider may resend a failed one; without --yes it only prints how many",
  options: {
    model: { type: 'string' },
    runs: { type: 'string' },
    yes: { type: 'boolean' },
  },
  run: async ({ cwd, args, text, flag, findPi }) => {
    const plan = planTriggerTests(cwd, args, Number(text('runs') ?? 1));
    const model = text('model');
    if (!model) {
      throw new UsageError(
        'triggers needs --model <provider/id>. Models from extensions do not work here.',
      );
    }
    if (!flag('yes')) {
      throw new UsageError(
        `${describePlan(plan, model)}\nAdd --yes to start them.`,
      );
    }
    const { launcher } = await findPi();
    return untilInterrupted((signal) =>
      runTriggerTests(plan, launcher, { model, signal }),
    );
  },
};
