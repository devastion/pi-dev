import { asObject, isObject } from '../json.ts';
import type { JsonObject, JsonValue } from '../json.ts';
import { closest } from './closest.ts';

export interface UnknownKey {
  at: string;
  suggestion?: string;
}

export function unknownKeys(
  document: JsonObject,
  value: JsonValue,
): Array<UnknownKey> {
  return unknownKeysAt(document, value, document, '');
}

function unknownKeysAt(
  schema: JsonObject,
  value: JsonValue | undefined,
  document: JsonObject,
  at: string,
): Array<UnknownKey> {
  const branches = resolveBranches(schema, document);
  if (Array.isArray(value)) {
    const items = branches.flatMap((branch) =>
      isObject(branch.items) ? [branch.items] : [],
    );
    return items.length === 0
      ? []
      : value.flatMap((item, index) =>
          unknownKeysAt(
            { anyOf: items },
            item,
            document,
            `${at}/${String(index)}`,
          ),
        );
  }
  if (!isObject(value)) {
    return [];
  }
  const objects = branches.filter(
    (branch) => branch.properties ?? branch.patternProperties,
  );
  if (objects.length === 0) {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) => {
    const path = `${at}/${key}`;
    const children = objects.flatMap((branch) => childSchemas(branch, key));
    if (children.length > 0) {
      return unknownKeysAt({ anyOf: children }, child, document, path);
    }
    const isReportedElsewhere = objects.some(
      ({ additionalProperties }) =>
        additionalProperties === false ||
        typeof additionalProperties === 'object',
    );
    if (isReportedElsewhere && !/^(?:app|tui)\./.test(key)) {
      return [];
    }
    const known = objects.flatMap((branch) =>
      Object.keys(asObject(branch.properties)),
    );
    const suggestion = closest(key, known);
    return [suggestion ? { at: path, suggestion } : { at: path }];
  });
}

function resolveBranches(
  schema: JsonObject,
  document: JsonObject,
): Array<JsonObject> {
  if (typeof schema.$ref === 'string') {
    const target = asObject(document.$defs)[
      schema.$ref.replace('#/$defs/', '')
    ];
    return isObject(target) ? resolveBranches(target, document) : [];
  }
  return Array.isArray(schema.anyOf)
    ? schema.anyOf.flatMap((branch) =>
        resolveBranches(asObject(branch), document),
      )
    : [schema];
}

function childSchemas(schema: JsonObject, key: string): Array<JsonObject> {
  const named = asObject(schema.properties)[key];
  if (isObject(named)) {
    return [named];
  }
  return Object.entries(asObject(schema.patternProperties)).flatMap(
    ([pattern, child]) =>
      isObject(child) && new RegExp(pattern).test(key) ? [child] : [],
  );
}
