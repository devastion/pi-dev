import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { checkMarkdown } from './checks/frontmatter.ts';
import { UsageError } from './commands.ts';
import type { CommandResult } from './commands.ts';
import { error, formatFindings } from './findings.ts';
import type { Finding } from './findings.ts';
import { resolveUserPath } from './paths.ts';
import { createRunFolder, runLimitedPi } from './runtime/limited-run.ts';
import type { PiResponse } from './runtime/limited-run.ts';
import type { PiLauncher } from './runtime/running-pi.ts';

const CASES_FILE = join('evals', 'triggers.json');
const PARALLEL = 4;
const MAX_RUNS = 20;

const Cases = Type.Array(
  Type.Object({ query: Type.String(), should_trigger: Type.Boolean() }),
  { minItems: 1 },
);

const ReadArguments = Type.Object({ path: Type.String() });

interface TriggerCase {
  skill: string;
  query: string;
  shouldTrigger: boolean;
}

export interface TriggerPlan {
  skills: Array<string>;
  cases: Array<TriggerCase>;
  runs: number;
  requests: number;
}

interface Outcome {
  read: Array<string>;
  cost: number;
  failure?: string;
}

export function planTriggerTests(
  cwd: string,
  paths: Array<string>,
  runs = 1,
): TriggerPlan {
  requireRuns(runs);
  const skills = findUsableSkills(cwd, paths, 'triggers');
  const cases = skills.flatMap(readCases);
  if (cases.length === 0) {
    throw new UsageError(
      `No cases found. Write ${CASES_FILE} next to SKILL.md: [{ "query": "what a user types", "should_trigger": true }]`,
    );
  }
  return { skills, cases, runs, requests: cases.length * runs };
}

export function requireRuns(runs: number): void {
  if (!Number.isInteger(runs) || runs < 1 || runs > MAX_RUNS) {
    throw new UsageError(
      `The number of runs must be between 1 and ${String(MAX_RUNS)}`,
    );
  }
}

export function findUsableSkills(
  cwd: string,
  paths: Array<string>,
  command: string,
): Array<string> {
  const skills = [
    ...new Map(
      paths
        .flatMap((path) => findSkills(resolveUserPath(cwd, path)))
        .map((skill) => [realpathSync(skill), skill]),
    ).values(),
  ];
  if (skills.length === 0) {
    throw new UsageError(
      `${command} needs at least one skill, as a folder with SKILL.md or a folder of such folders`,
    );
  }
  const unusable = skills.flatMap(findingsThatHideSkill);
  if (unusable.length > 0) {
    throw new UsageError(formatFindings(unusable));
  }
  return skills;
}

export function describePlan(
  { skills, cases, runs, requests }: TriggerPlan,
  model: string,
): string {
  return `${String(cases.length)} cases for ${String(skills.length)} skill${skills.length === 1 ? '' : 's'}, ${String(runs)} run${runs === 1 ? '' : 's'} each, on ${model}: at most ${String(requests)} model requests by pi; a provider may resend a failed one.`;
}

export async function runTriggerTests(
  { skills, cases, runs }: TriggerPlan,
  launcher: PiLauncher,
  options: { model: string; timeoutMs?: number; signal?: AbortSignal },
): Promise<CommandResult> {
  const queue = cases.flatMap((triggerCase) =>
    Array.from({ length: runs }, () => triggerCase),
  );
  const outcomes = new Map<TriggerCase, Array<Outcome>>(
    cases.map((triggerCase) => [triggerCase, []]),
  );
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      options.signal?.throwIfAborted();
      const outcome = await ask(next.query, skills, launcher, options);
      outcomes.get(next)?.push(outcome);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, work));
  options.signal?.throwIfAborted();
  return report(outcomes, runs);
}

async function ask(
  query: string,
  skills: Array<string>,
  launcher: PiLauncher,
  {
    model,
    timeoutMs = 120_000,
    signal,
  }: { model: string; timeoutMs?: number; signal?: AbortSignal },
): Promise<Outcome> {
  const folder = createRunFolder();
  try {
    const { responses, end, diagnostics } = await runLimitedPi(
      folder,
      launcher,
      {
        args: [
          '--tools',
          'read',
          ...skills.flatMap((skill) => ['--skill', dirname(skill)]),
        ],
        prompt: query,
        model,
        maxRequests: 1,
        timeoutMs,
        signal,
      },
    );
    const [response] = responses;
    if (response) {
      return outcomeOf(response, folder.work);
    }
    const failure =
      end === 'timeout'
        ? `no response within ${String(timeoutMs / 1000)}s`
        : diagnostics.trim().slice(0, 300) || 'pi ended without a response';
    return { read: [], cost: 0, failure };
  } finally {
    folder.remove();
  }
}

function outcomeOf(
  { stopReason, errorMessage, content, usage }: PiResponse,
  cwd: string,
): Outcome {
  const cost = usage.cost.total;
  if (stopReason === 'error' || stopReason === 'aborted') {
    return { read: [], cost, failure: errorMessage ?? stopReason };
  }
  return {
    cost,
    read: content.flatMap(({ name, arguments: given }) =>
      name === 'read' && Value.Check(ReadArguments, given)
        ? [realPath(resolveUserPath(cwd, given.path))]
        : [],
    ),
  };
}

function report(
  outcomes: Map<TriggerCase, Array<Outcome>>,
  runs: number,
): CommandResult {
  const results = [...outcomes].map(([triggerCase, all]) => {
    const { skill, shouldTrigger } = triggerCase;
    const passed = all.filter(
      ({ failure, read }) =>
        failure === undefined &&
        read.includes(realpathSync(skill)) === shouldTrigger,
    ).length;
    return { ...triggerCase, all, passed };
  });
  const failed = results.filter(({ passed }) => passed < runs);
  const cost = results
    .flatMap(({ all }) => all)
    .reduce((total, outcome) => total + outcome.cost, 0);
  return {
    text: [
      `${String(results.length - failed.length)} of ${String(results.length)} cases passed. Cost as pi reports it: $${cost.toFixed(4)}.`,
      ...failed.map(({ skill, query, shouldTrigger, all, passed }) => {
        const failures = all.flatMap(({ failure }) => failure ?? []);
        const read = all.flatMap((outcome) =>
          outcome.read.map((path) =>
            basename(path) === 'SKILL.md' ? skillName(path) : path,
          ),
        );
        const details = [
          `${String(passed)} of ${String(runs)} passed`,
          `it opened ${[...new Set(read)].join(', ') || 'nothing'}`,
          ...new Set(failures.map((reason) => `request failed: ${reason}`)),
        ];
        return `- ${skillName(skill)} ${shouldTrigger ? 'should open' : 'should stay closed'} for "${query}": ${details.join('; ')}`;
      }),
    ].join('\n'),
    failed: failed.length > 0,
  };
}

function findSkills(path: string): Array<string> {
  if (!existsSync(path)) {
    throw new UsageError(`${path} does not exist`);
  }
  if (!statSync(path).isDirectory()) {
    return basename(path) === 'SKILL.md' ? [path] : [];
  }
  const own = join(path, 'SKILL.md');
  return existsSync(own)
    ? [own]
    : readdirSync(path)
        .map((name) => join(path, name, 'SKILL.md'))
        .filter((file) => existsSync(file));
}

function findingsThatHideSkill(skill: string): Array<Finding> {
  return checkMarkdown(skill, ({ frontmatter }) =>
    frontmatter['disable-model-invocation'] === true
      ? [
          error(
            'skill-hidden',
            skill,
            'disable-model-invocation hides this skill from the model, so it never opens it',
          ),
        ]
      : [],
  );
}

function readCases(skill: string): Array<TriggerCase> {
  const path = join(dirname(skill), CASES_FILE);
  if (!existsSync(path)) {
    return [];
  }
  let cases: unknown;
  try {
    cases = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new UsageError(`${path} is not valid JSON`);
  }
  if (!Value.Check(Cases, cases)) {
    throw new UsageError(
      `${path} must be a list of { "query": "text", "should_trigger": true or false }`,
    );
  }
  return cases.map(({ query, should_trigger: shouldTrigger }) => ({
    skill,
    query,
    shouldTrigger,
  }));
}

export const skillName = (skill: string): string => basename(dirname(skill));

const realPath = (path: string): string =>
  existsSync(path) ? realpathSync(path) : resolve(path);
