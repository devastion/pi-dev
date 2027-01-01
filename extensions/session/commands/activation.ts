import type { SlashCall, SlashCommand } from './command.ts';

const turn = async (
  { ctx, activation }: SlashCall,
  active: boolean,
): Promise<undefined> => {
  activation.set(active);
  ctx.ui.notify(`pi-dev is ${active ? 'on' : 'off'} for this session.`);
  await ctx.waitForIdle();
  activation.showTools(ctx);
  return undefined;
};

export const onCommand: SlashCommand = {
  name: 'on',
  description: 'Use pi-dev in this session',
  run: (call) => turn(call, true),
};

export const offCommand: SlashCommand = {
  name: 'off',
  description: 'Stop using pi-dev in this session',
  run: (call) => turn(call, false),
};

export const reloadCommand: SlashCommand = {
  name: 'reload',
  description: 'Reload pi once the agent is idle',
  run: async ({ ctx }) => {
    await ctx.waitForIdle();
    await ctx.reload();
    return undefined;
  },
};
