export type BoardMirrors = Record<string, string>;

export type StoragePathChangeResult =
  | { status: 'changed'; path: string }
  | { status: 'cancelled' }
  | { status: 'conflict' | 'missing'; path: string }
  | { status: 'failed' };
