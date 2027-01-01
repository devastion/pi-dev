import { UsageError } from '../../commands.ts';
import {
  describePlan,
  planTriggerTests,
  runTriggerTests,
} from '../../trigger-tests.ts';
import { requireUi } from './command.ts';
import { withCancel } from './cancel.ts';
import type { SlashCommand } from './command.ts';

export const triggersCommand: SlashCommand = {
  name: 'triggers',
  description:
    '<skill...>: test with the current model whether it opens the skill',
  run: async ({ ctx, args, bench: { cwd, pi } }) => {
    requireUi(ctx, 'triggers');
    const { model, ui } = ctx;
    if (!model) {
      throw new UsageError('Choose a model first, with /model');
    }
    const name = `${model.provider}/${model.id}`;
    const plan = planTriggerTests(cwd, args);
    const accepted = await ui.confirm(
      'Start the trigger tests?',
      describePlan(plan, name),
    );
    if (!accepted) {
      return { text: 'No request was sent.' };
    }
    return withCancel(ctx, 'Testing skill triggers…', (signal) =>
      runTriggerTests(plan, pi.launcher, {
        model: name,
        ...(signal && { signal }),
      }),
    );
  },
};
