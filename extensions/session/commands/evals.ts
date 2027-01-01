import { UsageError } from '../../commands.ts';
import {
  describeEvalPlan,
  foldersThatRunCode,
  planEvals,
  runEvals,
} from '../../evals.ts';
import { withCancel } from './cancel.ts';
import { requireUi } from './command.ts';
import type { SlashCommand } from './command.ts';

export const evalsCommand: SlashCommand = {
  name: 'evals',
  description:
    '<skill...>: compare its evals/tasks.json with and without the skill, on the current model',
  run: async ({ ctx, args, bench: { cwd, pi }, askToRun }) => {
    requireUi(ctx, 'evals');
    const { model, ui } = ctx;
    if (!model) {
      throw new UsageError('Choose a model first, with /model');
    }
    const name = `${model.provider}/${model.id}`;
    const plan = planEvals(cwd, args);
    const accepted = await ui.confirm(
      'Start the evals?',
      describeEvalPlan(plan, name),
    );
    if (!accepted) {
      return { text: 'No request was sent.' };
    }
    for (const dir of foldersThatRunCode(plan)) {
      if (!(await askToRun(dir))) {
        throw new UsageError(
          `The evals in ${dir} run commands or give the model bash, and you have not allowed code from there. Use /trust. No request was sent.`,
        );
      }
    }
    return withCancel(ctx, 'Running evals…', (signal) =>
      runEvals(plan, pi.launcher, {
        model: name,
        ...(signal && { signal }),
      }),
    );
  },
};
