import type { JsonValue } from './versionHistory';
import type { CommunityPost, CommunitySource } from './community';

export const AI_CHANNELS = {
  status: 'revezone:ai:status',
  request: 'revezone:ai:request',
  preview: 'revezone:ai:preview',
  progress: 'revezone:ai:progress',
  cancel: 'revezone:ai:cancel'
} as const;

export type AiRequestStage = 'researching' | 'generating' | 'retrying';

export type AiDrawingContext = {
  id: string;
  name?: string;
  labels: { id: string; text: string }[];
};

export type AiContext = {
  kind: 'note' | 'board';
  boardEngine?: 'tldraw';
  items: {
    id: string;
    type: string;
    text?: string;
    parentId?: string;
    [key: string]: JsonValue | undefined;
  }[];
  selection: string[];
  drawings?: AiDrawingContext[];
  truncated?: boolean;
};

export type AiOperation = { type: string; [key: string]: JsonValue };

export const AI_DRAWING_LABEL_LIMIT = 500;

export type AiDrawingLabelOperation = {
  type: 'setDrawingLabel';
  id: string;
  labelId: string;
  label: string;
};

export function isAiDrawingLabelOperation(
  operation: AiOperation
): operation is AiDrawingLabelOperation {
  return (
    operation.type === 'setDrawingLabel' &&
    isDiagramText(operation.id, 160) &&
    isDiagramText(operation.labelId, 160) &&
    isDiagramText(operation.label, AI_DRAWING_LABEL_LIMIT)
  );
}

export const AI_DIAGRAM_LAYOUTS = ['timeline', 'compactTimeline', 'flow', 'relationship'] as const;
export const AI_DIAGRAM_LIMITS = { title: 100, label: 180, id: 40, nodes: 24, edges: 32 };

export type AiDiagramOperation = {
  type: 'appendDiagram';
  title: string;
  layout: (typeof AI_DIAGRAM_LAYOUTS)[number];
  nodes: { id: string; label: string }[];
  edges: { from: string; to: string }[];
};

export type AiDrawingReplacementOperation = Omit<AiDiagramOperation, 'type'> & {
  type: 'replaceDrawing';
  id: string;
};

function isDiagramText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= maxLength &&
    !value.includes('\0')
  );
}

export function isAiDiagramOperation(operation: AiOperation): operation is AiDiagramOperation {
  if (
    operation.type !== 'appendDiagram' ||
    !isDiagramText(operation.title, AI_DIAGRAM_LIMITS.title) ||
    !AI_DIAGRAM_LAYOUTS.some((layout) => layout === operation.layout) ||
    !Array.isArray(operation.nodes) ||
    !operation.nodes.length ||
    operation.nodes.length > AI_DIAGRAM_LIMITS.nodes ||
    !Array.isArray(operation.edges) ||
    operation.edges.length > AI_DIAGRAM_LIMITS.edges ||
    ((operation.layout === 'timeline' || operation.layout === 'compactTimeline') &&
      operation.edges.length > 0)
  ) {
    return false;
  }

  const ids = new Set<string>();
  for (const node of operation.nodes) {
    if (
      !node ||
      typeof node !== 'object' ||
      Array.isArray(node) ||
      !isDiagramText(node.id, AI_DIAGRAM_LIMITS.id) ||
      ids.has(node.id) ||
      !isDiagramText(node.label, AI_DIAGRAM_LIMITS.label)
    ) {
      return false;
    }
    ids.add(node.id);
  }

  const connections = new Set<string>();
  for (const edge of operation.edges) {
    if (
      !edge ||
      typeof edge !== 'object' ||
      Array.isArray(edge) ||
      typeof edge.from !== 'string' ||
      typeof edge.to !== 'string' ||
      edge.from === edge.to ||
      !ids.has(edge.from) ||
      !ids.has(edge.to)
    ) {
      return false;
    }
    const connection = JSON.stringify([edge.from, edge.to]);
    if (connections.has(connection)) return false;
    connections.add(connection);
  }
  return true;
}

export function isAiDrawingReplacementOperation(
  operation: AiOperation
): operation is AiDrawingReplacementOperation {
  return (
    operation.type === 'replaceDrawing' &&
    isDiagramText(operation.id, 160) &&
    isAiDiagramOperation({ ...operation, type: 'appendDiagram' })
  );
}

export type AiTurn = { role: 'user' | 'assistant'; content: string };
export type AiRequest = {
  mode: 'chat' | 'suggest';
  prompt: string;
  previousResearchQuery?: string;
  context: AiContext;
  history: AiTurn[];
};
export type AiResearchManualLink = { source: 'xiaohongshu'; url: string };
export type AiResearch = {
  query: string;
  sources: CommunitySource[];
  posts: CommunityPost[];
  errors: Partial<Record<CommunitySource, string>>;
  summaryStatus: 'summarized' | 'sources-only' | 'no-results';
  manualLinks?: AiResearchManualLink[];
  saveToNote?: boolean;
};
export type AiCodexActivity = {
  webSearches: number;
  webSources: string[];
  mcpCalls: { server: string; tool: string; status: 'completed' | 'failed' }[];
};
export type AiTimelineExample = {
  id: string;
  title: string;
  description: string;
  url: string;
  imageUrl?: string;
};
export type AiResult = {
  intent: 'reply' | 'edit' | 'suggestion';
  message: string;
  operations: AiOperation[];
  research?: AiResearch;
  timelineExamples?: AiTimelineExample[];
  codexActivity?: AiCodexActivity;
};
export type AiStatus = { ready: boolean; local: boolean; model: string; message?: string };
export type AiBridge = {
  status(): Promise<AiStatus>;
  request(
    input: AiRequest,
    onMessage?: (text: string) => void,
    options?: { requestId?: string; onProgress?: (stage: AiRequestStage) => void }
  ): Promise<AiResult>;
  cancel(requestId: string): Promise<boolean>;
};
