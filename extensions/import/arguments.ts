export interface MappedArguments {
  body: string;
  takesArguments: boolean;
  isRenumbered: boolean;
  hasEscapes: boolean;
  hasPiOnlySyntax: boolean;
  positions: number;
}

const NUMBER_OR_ALL = String.raw`ARGUMENTS\[(\d+)\]|(ARGUMENTS\b)|(\d+)`;

export function mapArguments(
  body: string,
  names: Array<string>,
): MappedArguments {
  const named = names.flatMap((name) => name.replaceAll(/\W/g, '') || []);
  const byLength = named.toSorted((a, b) => b.length - a.length);
  const pattern = new RegExp(
    String.raw`(\\?)\$(?:${NUMBER_OR_ALL}${byLength.map((name) => String.raw`|(${name})(?!\w)`).join('')})`,
    'g',
  );
  const found = {
    takesArguments: false,
    isRenumbered: false,
    hasEscapes: false,
    positions: 0,
  };
  const mapped = body.replaceAll(pattern, (match, ...groups) => {
    const [escape, indexed, all, short, ...matched] = groups.map((group) =>
      typeof group === 'string' ? group : undefined,
    );
    if (escape) {
      found.hasEscapes = true;
      return match;
    }
    found.takesArguments = true;
    if (all) {
      return match;
    }
    const number = indexed ?? short;
    const index =
      number === undefined
        ? named.indexOf(
            byLength[matched.findIndex((name) => name !== undefined)] ?? '',
          )
        : Number(number);
    found.isRenumbered ||= number !== undefined;
    found.positions = Math.max(found.positions, index + 1);
    return `$${String(index + 1)}`;
  });
  return {
    body: mapped,
    ...found,
    hasPiOnlySyntax: /\$@|\$\{(?:@|ARGUMENTS|\d+)(?::[^}]*)?\}/.test(body),
  };
}

export function argumentHint(names: Array<string>, positions: number): string {
  if (names.length > 0) {
    return names.map((name) => `<${name}>`).join(' ');
  }
  return positions === 0
    ? '[arguments]'
    : Array.from(
        { length: positions },
        (_, index) => `<arg${String(index + 1)}>`,
      ).join(' ');
}
