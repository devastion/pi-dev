import { Type } from 'typebox';
import type {
  InventoryKind,
  InventoryScope,
  InventoryStatus,
  MissingSource,
} from '../inventory.ts';

const oneOf = <Value extends string>(values: Array<Value>) =>
  Type.Unsafe<Value>({ type: 'string', enum: values });

const Kind = oneOf<InventoryKind>([
  'extension',
  'skill',
  'prompt',
  'theme',
  'agent',
  'mcp-server',
  'instructions',
]);

const Scope = oneOf<InventoryScope>([
  'user',
  'project',
  'package',
  'shared',
  'temporary',
]);

export const LoadedSetupSchema = Type.Object({
  items: Type.Array(
    Type.Object({
      kind: Kind,
      name: Type.String(),
      path: Type.String(),
      scope: Scope,
      source: Type.String(),
      status: oneOf<InventoryStatus>([
        'active',
        'disabled',
        'shadowed',
        'untrusted',
      ]),
      shadowedBy: Type.Optional(Type.String()),
      packageRoot: Type.Optional(Type.String()),
    }),
  ),
  missing: Type.Array(
    Type.Object({
      settingsFile: Type.String(),
      setting: oneOf<MissingSource['setting']>([
        'packages',
        'extensions',
        'skills',
        'prompts',
        'themes',
      ]),
      value: Type.String(),
      installedVersion: Type.Optional(Type.String()),
    }),
  ),
  packages: Type.Array(
    Type.Object({
      source: Type.String(),
      root: Type.String(),
      scope: oneOf<'user' | 'project'>(['user', 'project']),
    }),
  ),
  unloadable: Type.Array(
    Type.Object({
      kind: Kind,
      path: Type.String(),
      scope: Scope,
      source: Type.String(),
      packageRoot: Type.Optional(Type.String()),
    }),
  ),
});
