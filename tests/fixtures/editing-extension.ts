import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai';
import { getAgentDir } from '@earendil-works/pi-coding-agent';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

interface Edit {
  path: string;
  content: string;
}

const SKILL: Edit = {
  path: 'skills/a/SKILL.md',
  content: '---\nname: a\ndescription: x\n---\nx',
};
const BROKEN: Edit = {
  path: 'extensions/a.ts',
  content: 'export default () => { throw new Error("no config"); };\n',
};

const HELPED: Array<Edit> = [
  {
    path: 'extensions/b.ts',
    content: 'import "../lib/h.ts";\nexport default () => {};\n',
  },
  { path: 'lib/h.ts', content: 'export {};\n' },
];

const EDITS: Record<string, Array<Edit>> = {
  helper: [{ path: 'lib/h.ts', content: 'export const a = 1;\n' }],
  brokenHelper: [
    { path: 'lib/h.ts', content: 'throw new Error("bad helper");\n' },
  ],
  skill: [SKILL],
  working: [{ path: 'extensions/a.ts', content: 'export default () => {};\n' }],
  broken: [BROKEN],
  mixed: [SKILL, BROKEN],
};

const done = () => fauxAssistantMessage([fauxText('done')]);

export default function editingExtension(pi: ExtensionAPI): void {
  const faux = fauxProvider();
  pi.registerProvider(faux.provider);

  const run = (calls: Array<ReturnType<typeof fauxToolCall>>) => {
    faux.setResponses([
      fauxAssistantMessage(calls, { stopReason: 'toolUse' }),
      done(),
      done(),
    ]);
    pi.sendUserMessage('go');
  };

  pi.registerCommand('edit', {
    handler: async (name) => {
      const edits = EDITS[name];
      if (!edits) {
        throw new Error(`no edits ${name}`);
      }
      if (edits.some((edit) => edit.path === 'lib/h.ts')) {
        for (const { path, content } of HELPED) {
          const target = join(getAgentDir(), path);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, content);
        }
      }
      run(
        edits.map(({ path, content }) =>
          fauxToolCall('write', { path: join(getAgentDir(), path), content }),
        ),
      );
    },
  });

  pi.registerCommand('shell', {
    handler: async () => {
      const dir = join(getAgentDir(), 'skills', 'a');
      const command = `mkdir -p '${dir}' && printf '%s' '${SKILL.content}' > '${join(dir, 'SKILL.md')}'`;
      run([fauxToolCall('bash', { command })]);
    },
  });

  pi.on('session_start', ({ reason }, ctx) => {
    ctx.ui.notify(`started: ${reason}`);
  });
  pi.on('before_agent_start', (event, ctx) => {
    if (event.messageType === 'user') {
      ctx.ui.notify(`prompt: ${event.prompt}`);
    }
  });
  pi.on('agent_settled', (_event, ctx) => {
    ctx.ui.notify('settled');
  });
}
