import { defaultBlockSpecs } from '@blocknote/core';
import type {
  Block,
  BlockNoteEditor,
  DefaultBlockSchema,
  PartialBlock,
  Props
} from '@blocknote/core';

export const drawingBlockConfig = {
  type: 'drawing',
  content: 'none',
  propSchema: {
    ...defaultBlockSpecs.image.config.propSchema,
    sceneUrl: { default: '' }
  }
} as const;

type DrawingProps = Props<typeof drawingBlockConfig.propSchema>;
export type DrawingBlockProps = Omit<DrawingProps, 'previewWidth'> & { previewWidth?: number };
export type NoteBlockSchema = DefaultBlockSchema & { drawing: typeof drawingBlockConfig };
export type NoteEditor = BlockNoteEditor<NoteBlockSchema>;
export type NoteBlock = Block<NoteBlockSchema>;
export type NotePartialBlock = PartialBlock<NoteBlockSchema>;

export class DrawingEditError extends Error {}

const drawingSessions = new Map<string, Set<() => Promise<boolean>>>();

export function registerDrawingSession(docId: string, save: () => Promise<boolean>) {
  const sessions = drawingSessions.get(docId) ?? new Set();
  sessions.add(save);
  drawingSessions.set(docId, sessions);
  return () => {
    sessions.delete(save);
    if (!sessions.size) drawingSessions.delete(docId);
  };
}

export async function saveOpenDrawings(docId: string) {
  for (const save of drawingSessions.get(docId) ?? []) {
    if (!(await save())) return false;
  }
  return true;
}
