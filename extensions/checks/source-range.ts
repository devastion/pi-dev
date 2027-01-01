export interface SourceRange {
  start: number;
  end: number;
}

export function lineAt(source: string, offset: number): number {
  return source.slice(0, offset).split('\n').length;
}
