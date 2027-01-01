import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { UsageError } from './commands.ts';
import { isWithin } from './paths.ts';

export const TASKS_FILE = join('evals', 'tasks.json');
const DEFAULT_MAX_REQUESTS = 10;

const TaskSchema = Type.Object(
  {
    name: Type.String({ minLength: 1 }),
    prompt: Type.String({ pattern: String.raw`\S` }),
    files: Type.Optional(Type.String({ minLength: 1 })),
    maxRequests: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    bash: Type.Optional(Type.Boolean()),
    checks: Type.Array(Type.Unknown(), { minItems: 1 }),
  },
  { additionalProperties: false },
);

const FileCheck = Type.Object(
  {
    file: Type.String({ minLength: 1 }),
    contains: Type.Optional(Type.String({ minLength: 1 })),
  },
  { additionalProperties: false },
);
const AnswerCheck = Type.Object(
  { answer: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);
const CommandCheck = Type.Object(
  { command: Type.Array(Type.String(), { minItems: 1 }) },
  { additionalProperties: false },
);

export type EvalCheck =
  | { kind: 'file'; file: string; contains?: string }
  | { kind: 'answer'; answer: string }
  | { kind: 'command'; command: [program: string, ...args: Array<string>] };

export interface EvalTask {
  skill: string;
  name: string;
  prompt: string;
  files?: string;
  maxRequests: number;
  bash: boolean;
  checks: Array<EvalCheck>;
}

export function readTasks(skill: string): Array<EvalTask> {
  const path = join(dirname(skill), TASKS_FILE);
  if (!existsSync(path)) {
    return [];
  }
  let tasks: unknown;
  try {
    tasks = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new UsageError(`${path} is not valid JSON`);
  }
  if (!Array.isArray(tasks)) {
    throw new UsageError(`${path} must be a list of tasks`);
  }
  const parsed = tasks.map((task: unknown, index) =>
    parseTask(task, skill, path, `${path}: task ${String(index + 1)}`),
  );
  const names = parsed.map(({ name }) => name);
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated !== undefined) {
    throw new UsageError(`${path} has two tasks named "${repeated}"`);
  }
  return parsed;
}

function parseTask(
  given: unknown,
  skill: string,
  path: string,
  label: string,
): EvalTask {
  if (!Value.Check(TaskSchema, given)) {
    throw new UsageError(
      `${label}: ${taskProblem(given)}. A task is { "name", "prompt", "files"?, "maxRequests"?: 1 to 100, "bash"?: true, "checks": [at least one] }`,
    );
  }
  const { name, prompt, files, maxRequests, bash, checks } = given;
  return {
    skill,
    name,
    prompt,
    ...(files !== undefined && {
      files: taskFiles(dirname(path), files, label),
    }),
    maxRequests: maxRequests ?? DEFAULT_MAX_REQUESTS,
    bash: bash === true,
    checks: checks.map((check, index) =>
      parseCheck(check, `${label}, check ${String(index + 1)}`),
    ),
  };
}

function taskProblem(given: unknown): string {
  const unknownKey =
    typeof given === 'object' && given !== null && !Array.isArray(given)
      ? Object.keys(given).find(
          (key) => !Object.hasOwn(TaskSchema.properties, key),
        )
      : undefined;
  if (unknownKey !== undefined) {
    return `unknown key "${unknownKey}"`;
  }
  const [problem] = Value.Errors(TaskSchema, given);
  return `${problem?.instancePath.slice(1) || 'it'} ${problem?.message ?? 'is not a task'}`;
}

function parseCheck(given: unknown, label: string): EvalCheck {
  if (Value.Check(FileCheck, given)) {
    const path = normalize(given.file);
    if (
      isAbsolute(path) ||
      path === '.' ||
      path === '..' ||
      path.startsWith(`..${sep}`)
    ) {
      throw new UsageError(
        `${label}: "file" must be a relative path inside the working folder, not ${given.file}`,
      );
    }
    return { kind: 'file', ...given };
  }
  if (Value.Check(AnswerCheck, given)) {
    return { kind: 'answer', ...given };
  }
  if (Value.Check(CommandCheck, given)) {
    const [program, ...args] = given.command;
    if (program) {
      return { kind: 'command', command: [program, ...args] };
    }
  }
  throw new UsageError(
    `${label} must be { "file", "contains"? }, { "answer" } or { "command": [program, ...args] }`,
  );
}

function taskFiles(evalsDir: string, given: string, label: string): string {
  const path = resolve(evalsDir, given);
  const isFolder = existsSync(path) && statSync(path).isDirectory();
  const real = isFolder ? realpathSync(path) : path;
  const evals = realpathSync(evalsDir);
  if (!isFolder || real === evals || !isWithin(evals, real)) {
    throw new UsageError(
      `${label}: "files" must name a folder inside evals/, next to tasks.json`,
    );
  }
  requirePlainFiles(real, label);
  return real;
}

function requirePlainFiles(dir: string, label: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.name.toLowerCase() === '.pi') {
      throw new UsageError(
        `${label}: "files" contains .pi, which would change how pi runs the task: ${path}`,
      );
    }
    if (entry.isDirectory()) {
      requirePlainFiles(path, label);
    } else if (!entry.isFile()) {
      throw new UsageError(
        `${label}: ${path} is a link or a special file; "files" may hold only files and folders, so that nothing leaves the working folder`,
      );
    }
  }
}
