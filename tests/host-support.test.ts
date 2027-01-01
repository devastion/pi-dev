import { expect, test } from 'vite-plus/test';
import { readHostSupport } from '../extensions/host-support.ts';
import { runningPi } from '../extensions/runtime/running-pi.ts';
import { createWorkspace } from './support/workspace.ts';

test('events and API members come from the docs of the given pi', () => {
  const { events, documents } = readHostSupport(runningPi().packageDir);

  expect([...events]).toEqual(
    expect.arrayContaining(['session_start', 'tool_call', 'agent_settled']),
  );
  expect(events.has('agent_ended')).toBe(false);
  expect(documents('ExtensionAPI', 'registerTool')).toBe(true);
  expect(documents('ExtensionAPI', 'registerToool')).toBe(false);
  expect(documents('ExtensionContext', 'registerTool')).toBe(false);
  expect(documents('ExtensionUIContext', 'notify')).toBe(true);
  expect(documents('ExtensionAPI', 'ui')).toBe(false);
  expect(documents('ExtensionCommandContext', 'waitForIdle')).toBe(true);
  expect(documents('Theme', 'notify')).toBe(false);
});

test('an API that only this build documents is supported', () => {
  const { project, write } = createWorkspace();
  write(
    'docs/extensions.md',
    '## Events\n\n#### only_here\n\n## Methods\n\n### pi.onlyHere(value)\n',
  );
  const { events, documents } = readHostSupport(project);

  expect([...events]).toEqual(['only_here']);
  expect(documents('ExtensionAPI', 'onlyHere')).toBe(true);
});

test('a pi without docs supports nothing for certain', () => {
  const { events, documents } = readHostSupport(createWorkspace().project);

  expect(events.size).toBe(0);
  expect(documents('ExtensionAPI', 'registerTool')).toBe(false);
});
