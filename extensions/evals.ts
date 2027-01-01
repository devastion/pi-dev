import { dirname } from 'node:path';
import { clean } from './audit/text.ts';
import { UsageError } from './commands.ts';
import type { CommandResult } from './commands.ts';
import { readTasks, TASKS_FILE } from './eval-tasks.ts';
import type { EvalTask } from './eval-tasks.ts';
import { evalRun } from './runtime/eval-run.ts';
import type { EvalRun, EvalRunOptions } from './runtime/eval-run.ts';
import type { PiLauncher } from './runtime/running-pi.ts';
import { findUsableSkills, requireRuns, skillName } from './trigger-tests.ts';

const PARALLEL = 2;
const FAILURE_CHARACTERS = 300;
const WILL_REPEAT =
  /\b40[1-4]\b|api.?key|unauthori[sz]ed|forbidden|authentication|permission|quota|billing|credit|insufficient|payment|model.*(?:not found|does not exist|not supported)/i;

export interface EvalPlan {
  tasks: Array<EvalTask>;
  runs: number;
}

interface PlannedRun {
  task: EvalTask;
  withSkill: boolean;
  number: number;
}

type FinishedRun = PlannedRun & EvalRun;

export function planEvals(
  cwd: string,
  paths: Array<string>,
  runs = 1,
): EvalPlan {
  requireRuns(runs);
  const tasks = findUsableSkills(cwd, paths, 'evals').flatMap(readTasks);
  if (tasks.length === 0) {
    throw new UsageError(
      `No tasks found. Write ${TASKS_FILE} next to SKILL.md: [{ "name": "short", "prompt": "what a user types", "checks": [{ "file": "out.txt", "contains": "text" }] }]`,
    );
  }
  return { tasks, runs };
}

export function foldersThatRunCode({ tasks }: EvalPlan): Array<string> {
  return [
    ...new Set(
      tasks
        .filter(
          ({ bash, checks }) =>
            bash || checks.some(({ kind }) => kind === 'command'),
        )
        .map(({ skill }) => dirname(skill)),
    ),
  ];
}

export function describeEvalPlan(
  { tasks, runs }: EvalPlan,
  model: string,
): string {
  const runCount = tasks.length * runs * 2;
  const requests =
    tasks.reduce((total, { maxRequests }) => total + maxRequests, 0) * runs * 2;
  const withBash = tasks.filter(({ bash }) => bash).map(labelOf);
  const commands = tasks.flatMap((task) =>
    task.checks.flatMap((check) =>
      check.kind === 'command'
        ? [`- ${labelOf(task)}: ${JSON.stringify(check.command)}`]
        : [],
    ),
  );
  return [
    `${plural(tasks.length, 'task')}, ${plural(runs, 'run')} each with and without the skill: ${String(runCount)} runs on ${model}, at most ${String(requests)} model requests by pi; a provider may resend a failed one.`,
    "The model's tools run with your permissions, in a temporary folder that is not a sandbox.",
    ...(withBash.length > 0
      ? [
          `Tasks that give the model bash: ${withBash.join(', ')}. What the model runs there is neither counted nor contained.`,
        ]
      : []),
    ...(commands.length > 0
      ? [
          'After a run, these commands from tasks.json run in the folder the model worked in, on whatever it wrote there:',
          ...commands,
        ]
      : []),
  ].join('\n');
}

export async function runEvals(
  { tasks, runs }: EvalPlan,
  launcher: PiLauncher,
  options: EvalRunOptions,
): Promise<CommandResult> {
  const queue: Array<PlannedRun> = Array.from(
    { length: runs },
    (_, index) => index + 1,
  ).flatMap((number) =>
    tasks.flatMap((task) =>
      [true, false].map((withSkill) => ({ task, withSkill, number })),
    ),
  );
  const planned = queue.length;
  const done: Array<FinishedRun> = [];
  const giveUp = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, giveUp.signal])
    : giveUp.signal;
  let reason: string | undefined;
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      if (signal.aborted) {
        return;
      }
      const run = await evalRun(next.task, next.withSkill, launcher, {
        ...options,
        signal,
      }).catch((error: unknown) => {
        giveUp.abort();
        throw error;
      });
      done.push({ ...next, ...run });
      const [failure = ''] = run.failures;
      if (
        run.end === 'failed' &&
        (run.requests === 0 || WILL_REPEAT.test(failure))
      ) {
        reason ??= clean(failure, FAILURE_CHARACTERS);
        giveUp.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, work));
  const finished = done.filter(({ end }) => end !== 'stopped').length;
  const stopped = options.signal?.aborted
    ? 'Stopped by you'
    : reason && `Stopped early, because this would repeat: ${reason}`;
  return report(tasks, runs, done, {
    stopped:
      stopped &&
      `${stopped}. ${String(finished)} of ${String(planned)} runs ran.`,
  });
}

function report(
  tasks: Array<EvalTask>,
  runs: number,
  done: Array<FinishedRun>,
  { stopped }: { stopped: string | undefined },
): CommandResult {
  const cost = done.reduce((total, run) => total + run.cost, 0);
  const passedWithSkill = done.filter(
    (run) => run.withSkill && hasPassed(run),
  ).length;
  return {
    text: [
      `${plural(tasks.length, 'task')}, ${plural(runs, 'run')} per side. Cost as pi reports it: ${dollars(cost)}.`,
      ...(stopped === undefined ? [] : [stopped]),
      ...tasks.map((task) =>
        describeTask(
          task,
          runs,
          done
            .filter((run) => run.task === task)
            .sort((a, b) => a.number - b.number),
        ),
      ),
    ].join('\n\n'),
    failed: passedWithSkill < tasks.length * runs,
  };
}

function describeTask(
  task: EvalTask,
  runs: number,
  done: Array<FinishedRun>,
): string {
  const withSkill = done.filter((run) => run.withSkill);
  const without = done.filter((run) => !run.withSkill);
  const passed = (side: Array<FinishedRun>) => side.filter(hasPassed).length;
  const opened = withSkill.filter((run) => run.opened).length;
  const usage = (side: Array<FinishedRun>) =>
    `${plural(
      side.reduce((total, run) => total + run.requests, 0),
      'request',
    )}, ${String(side.reduce((total, run) => total + run.tokens, 0))} tokens, ${dollars(side.reduce((total, run) => total + run.cost, 0))}`;
  const isComplete =
    done.length === runs * 2 &&
    done.every(({ end }) => end === 'finished' || end === 'limit');
  return [
    `${labelOf(task)}: with the skill ${String(passed(withSkill))} of ${String(runs)} passed, without it ${String(passed(without))} of ${String(runs)}.`,
    `  ${verdict(task, isComplete, opened, passed(withSkill) - passed(without), runs)}`,
    `  With: ${usage(withSkill)}; it opened the skill in ${String(opened)} of ${String(withSkill.length)} runs.`,
    `  Without: ${usage(without)}.`,
    ...done.flatMap((run) =>
      run.failures.map(
        (failure) =>
          `  - ${run.withSkill ? 'with' : 'without'} the skill, run ${String(run.number)}: ${clean(failure, FAILURE_CHARACTERS)}`,
      ),
    ),
  ].join('\n');
}

function verdict(
  { bash }: EvalTask,
  isComplete: boolean,
  opened: number,
  difference: number,
  runs: number,
): string {
  if (!isComplete) {
    return 'No verdict: not every run finished.';
  }
  if (opened === 0) {
    return bash
      ? 'No verdict: the model was not seen to open the skill. It had bash, so it may have read it in another way.'
      : 'No verdict: the model never opened the skill, so both sides ran without its text.';
  }
  const effect =
    difference > 0
      ? 'The skill does better here'
      : difference < 0
        ? 'The skill makes it worse here'
        : 'The skill makes no difference here';
  return `${effect} (${plural(runs, 'run')} per side; so few runs prove little).`;
}

const hasPassed = ({ end, failures }: EvalRun): boolean =>
  end === 'finished' && failures.length === 0;

const labelOf = ({ skill, name }: EvalTask): string =>
  `${skillName(skill)} / ${clean(name)}`;

const plural = (count: number, noun: string): string =>
  `${String(count)} ${noun}${count === 1 ? '' : 's'}`;

const dollars = (cost: number): string => `$${cost.toFixed(4)}`;
