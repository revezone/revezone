import type { BlockNoteDocument } from './blockNoteLegacy';
import type { NotePartialBlock } from './drawingBlockSchema';

type InlineContent = Extract<NotePartialBlock, { type?: 'heading' }>['content'];

function inlineText(content: InlineContent): string {
  if (typeof content === 'string') return content;
  return (
    content
      ?.map((run) => {
        if (typeof run === 'string') return run;
        if (run.type === 'link') return inlineText(run.content);
        return run.text;
      })
      .join('') ?? ''
  );
}

export function normalizeLegacyNoteTitle(document: BlockNoteDocument): BlockNoteDocument {
  const { title, blocks } = document;
  if (!title) return document;
  if (!title.trim()) return { title: '', blocks };

  const first = blocks.find(
    (block) =>
      block.type !== 'paragraph' || block.children?.length || inlineText(block.content).trim()
  );
  if (
    first?.type === 'heading' &&
    (first.props?.level ?? 1) === 1 &&
    inlineText(first.content) === title
  ) {
    return { title: '', blocks };
  }

  function containsId(blocks: NotePartialBlock[], id: string): boolean {
    return blocks.some((block) => block.id === id || containsId(block.children ?? [], id));
  }
  let id = crypto.randomUUID();
  while (containsId(blocks, id)) id = crypto.randomUUID();
  return {
    title: '',
    blocks: [{ id, type: 'heading', props: { level: 1 }, content: title }, ...blocks]
  };
}
