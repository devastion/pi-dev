import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { Value } from 'typebox/value';

const ENTRY_TYPE = 'pi-dev-active';
const Decision = Type.Object({ active: Type.Boolean() });

export interface ActivationOptions {
  isPiWork: (cwd: string) => boolean;
  toolNames: Array<string>;
}

export interface Activation {
  isActive: (ctx: ExtensionContext) => boolean;
  set: (active: boolean) => void;
  showTools: (ctx: ExtensionContext) => void;
}

export function registerActivation(
  pi: ExtensionAPI,
  { isPiWork, toolNames }: ActivationOptions,
): Activation {
  const isActive = ({ cwd, sessionManager }: ExtensionContext): boolean => {
    const decision = sessionManager
      .getEntries()
      .findLast(
        (entry) => entry.type === 'custom' && entry.customType === ENTRY_TYPE,
      );
    return decision?.type === 'custom' && Value.Check(Decision, decision.data)
      ? decision.data.active
      : isPiWork(cwd);
  };

  const showTools = (ctx: ExtensionContext) => {
    const current = pi.getActiveTools();
    const others = current.filter((name) => !toolNames.includes(name));
    const wanted = isActive(ctx) ? [...others, ...toolNames] : others;
    if (wanted.length !== current.length) {
      pi.setActiveTools(wanted);
    }
  };

  pi.on('session_start', (_event, ctx) => {
    showTools(ctx);
  });

  pi.on('session_tree', (_event, ctx) => {
    showTools(ctx);
  });

  return {
    isActive,
    showTools,
    set: (active) => {
      pi.appendEntry(ENTRY_TYPE, { active });
    },
  };
}
