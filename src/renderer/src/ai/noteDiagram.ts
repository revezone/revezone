import {
  convertToExcalidrawElements,
  exportToBlob,
  exportToCanvas,
  FONT_FAMILY,
  ROUNDNESS
} from '@excalidraw/excalidraw';
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform';
import type { ExcalidrawLinearElement } from '@excalidraw/excalidraw/element/types';
import type { AiDiagramOperation } from '../../../shared/ai';

type DiagramNode = AiDiagramOperation['nodes'][number];
type Point = [number, number];
type Box = { id: string; x: number; y: number; width: number; height: number; row: number };
type NodeCard = { id: string; card: ExcalidrawElementSkeleton; width: number; height: number };

const DIAGRAM_WIDTH = 624;
const SIDE_GUTTER = 32;
const ROW_GAP = 58;
const INK = '#21324b';
const CONNECTOR = '#4d6780';
const PAPER = '#fffcf5';
const ACCENTS = [
  { stroke: '#346e78', fill: '#e4f4ef' },
  { stroke: '#475d9e', fill: '#ebf0ff' },
  { stroke: '#936622', fill: '#fff1d6' }
];

function textCard(
  id: string,
  text: string,
  width: number,
  fontSize: number,
  seed: number,
  accent?: (typeof ACCENTS)[number],
  compact = false
): ExcalidrawElementSkeleton {
  const label = {
    id: `${id}-label`,
    text: compact
      ? text.trim().replace(/^(\d{4}(?:\s*[—–-]\s*\d{4})?)\s*[｜|：:·]\s*/u, '$1\n')
      : text.trim().replace(/\s+/gu, ' '),
    strokeColor: INK,
    fontFamily: FONT_FAMILY.Excalifont,
    fontSize,
    textAlign: accent && !compact ? ('center' as const) : ('left' as const),
    seed: seed + 200
  };
  return {
    type: 'rectangle',
    id,
    x: 0,
    y: 0,
    width,
    height: accent ? (compact ? 42 : 64) : 45,
    seed,
    roundness: { type: ROUNDNESS.ADAPTIVE_RADIUS },
    roughness: 1,
    strokeColor: accent?.stroke ?? 'transparent',
    backgroundColor: accent?.fill ?? 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    label
  };
}

function path(
  id: string,
  type: 'line' | 'arrow',
  stops: Point[],
  seed: number,
  bindings?: { start: { id: string }; end: { id: string } }
): ExcalidrawElementSkeleton {
  const [[x, y]] = stops;
  const points = stops.map(([px, py]) => [px - x, py - y]) as ExcalidrawLinearElement['points'];
  return {
    id,
    type,
    x,
    y,
    points,
    seed,
    roughness: 1,
    strokeColor: CONNECTOR,
    strokeWidth: 2,
    ...(type === 'arrow' ? { endArrowhead: 'arrow', ...bindings } : {})
  };
}

function diagramRows(nodes: DiagramNode[], edges: AiDiagramOperation['edges'], flow: boolean) {
  const pending = new Set(nodes.map(({ id }) => id));
  const rows: string[][] = [];
  while (pending.size) {
    const ordered = [...pending];
    const stage = flow
      ? ordered.filter((id) => !edges.some(({ from, to }) => to === id && pending.has(from)))
      : ordered;
    // A loop has no first node. Continue from the supplied order and keep the loop's arrows.
    const batch = stage.length ? stage : ordered.slice(0, 1);
    for (let index = 0; index < batch.length; index += 2) {
      rows.push(batch.slice(index, index + 2));
    }
    batch.forEach((id) => pending.delete(id));
  }
  return rows;
}

function edgeStops(from: Box, to: Box, index: number): Point[] {
  const fromX = from.x + from.width / 2;
  const toX = to.x + to.width / 2;
  if (from.row === to.row) {
    const forward = fromX < toX;
    return [
      [forward ? from.x + from.width + 4 : from.x - 4, from.y + from.height / 2],
      [forward ? to.x - 5 : to.x + to.width + 5, to.y + to.height / 2]
    ];
  }
  const down = from.row < to.row;
  const startY = down ? from.y + from.height + 4 : from.y - 4;
  const endY = down ? to.y - 5 : to.y + to.height + 5;
  if (Math.abs(from.row - to.row) === 1) {
    if (fromX === toX)
      return [
        [fromX, startY],
        [toX, endY]
      ];
    const middleY = (startY + endY) / 2;
    return [
      [fromX, startY],
      [fromX, middleY],
      [toX, middleY],
      [toX, endY]
    ];
  }
  const left = fromX + toX <= DIAGRAM_WIDTH;
  const lane = 8 + (index % 3) * 7;
  const gutterX = left ? lane : DIAGRAM_WIDTH - lane;
  const fromTurn = startY + (down ? 15 : -15);
  const toTurn = endY + (down ? -15 : 15);
  return [
    [fromX, startY],
    [fromX, fromTurn],
    [gutterX, fromTurn],
    [gutterX, toTurn],
    [toX, toTurn],
    [toX, endY]
  ];
}

function timeline(cards: NodeCard[], top: number) {
  const shapes: ExcalidrawElementSkeleton[] = [];
  const ticks: ExcalidrawElementSkeleton[] = [];
  const axisX = SIDE_GUTTER + 4;
  let y = top;
  cards.forEach(({ card, height }, index) => {
    const center = y + height / 2;
    const cardX = axisX + 32;
    ticks.push(
      path(
        `tick-${index}`,
        'line',
        [
          [axisX, center],
          [cardX, center]
        ],
        50 + index
      )
    );
    shapes.push({
      type: 'ellipse',
      id: `event-${index}`,
      x: axisX - 6,
      y: center - 6,
      width: 12,
      height: 12,
      seed: 70 + index,
      strokeColor: CONNECTOR,
      backgroundColor: PAPER,
      fillStyle: 'solid',
      roughness: 1,
      strokeWidth: 2
    });
    shapes.push({ ...card, x: cardX, y });
    y += height + 20;
  });
  const axis = path(
    'timeline-axis',
    'arrow',
    [
      [axisX, top + 4],
      [axisX, y - 14]
    ],
    4
  );
  return [axis, ...ticks, ...shapes];
}

function graph(operation: AiDiagramOperation, cards: NodeCard[], top: number) {
  const { layout, edges, nodes } = operation;
  const cardsByNodeId = new Map(nodes.map(({ id }, index) => [id, cards[index]]));
  const placements = new Map<string, Box>();
  const shapes: ExcalidrawElementSkeleton[] = [];
  const rows = diagramRows(nodes, edges, layout === 'flow');
  let y = top;
  rows.forEach((row, rowIndex) => {
    const rowCards = row.map((id) => cardsByNodeId.get(id)!);
    const rowHeight = Math.max(...rowCards.map(({ height }) => height));
    rowCards.forEach(({ id, card, width, height }, column) => {
      const x =
        rowCards.length === 1
          ? (DIAGRAM_WIDTH - width) / 2
          : column === 0
          ? SIDE_GUTTER + 12
          : DIAGRAM_WIDTH - width - SIDE_GUTTER - 12;
      const boxY = y + (rowHeight - height) / 2;
      placements.set(row[column], { id, x, y: boxY, width, height, row: rowIndex });
      shapes.push({ ...card, x, y: boxY });
    });
    y += rowHeight + ROW_GAP;
  });
  const arrows = edges.map(({ from, to }, index) => {
    const start = placements.get(from)!;
    const end = placements.get(to)!;
    return path(`edge-${index}`, 'arrow', edgeStops(start, end, index), 100 + index, {
      start: { id: start.id },
      end: { id: end.id }
    });
  });
  return [...arrows, ...shapes];
}

function compactTimeline(cards: NodeCard[], top: number) {
  const shapes: ExcalidrawElementSkeleton[] = [];
  let y = top;
  for (let index = 0; index < cards.length; index += 2) {
    const row = cards.slice(index, index + 2);
    const height = Math.max(...row.map(({ height }) => height));
    for (const [column, { card, width }] of row.entries()) {
      shapes.push({ ...card, x: column ? DIAGRAM_WIDTH - width : 0, y, height });
    }
    y += height + 12;
  }
  return shapes;
}

export async function renderNoteDiagram(operation: AiDiagramOperation): Promise<Blob> {
  const { nodes, layout, title } = operation;
  const compact = layout === 'compactTimeline';
  const heading = textCard('heading', title, DIAGRAM_WIDTH, 34, 1);
  const nodeWidth = compact
    ? (DIAGRAM_WIDTH - 16) / 2
    : layout === 'timeline'
    ? DIAGRAM_WIDTH - 68
    : 236;
  const skeletons = nodes.map(({ label }, index) =>
    textCard(
      `node-${index}`,
      label,
      nodeWidth,
      compact ? 20 : 23,
      10 + index,
      ACCENTS[(compact ? Math.floor(index / 2) : index) % ACCENTS.length],
      compact
    )
  );
  const skeleton = [heading, ...skeletons];
  const options = { regenerateIds: false };

  // Excalidraw registers and loads its Latin and CJK font faces during export. Measure
  // cards again afterwards so wrapping and row heights use the same fonts as the image.
  await exportToCanvas({
    elements: convertToExcalidrawElements(skeleton, options),
    files: null,
    getDimensions: () => ({ width: 1, height: 1 })
  });
  const [measuredHeading, ...measuredNodes] = convertToExcalidrawElements(skeleton, options).filter(
    ({ type }) => type === 'rectangle'
  );
  const cards = measuredNodes.map(({ id, width, height }, index) => {
    const boxHeight = height + (compact ? 8 : 18);
    return {
      id,
      width,
      height: boxHeight,
      card: { ...skeletons[index], width, height: boxHeight }
    };
  });
  const top = measuredHeading.height + (compact ? 14 : 32);
  const body = compact
    ? compactTimeline(cards, top)
    : layout === 'timeline'
    ? timeline(cards, top)
    : graph(operation, cards, top);
  const elements = convertToExcalidrawElements([heading, ...body], options);
  return exportToBlob({
    elements,
    files: null,
    appState: { exportBackground: true, exportEmbedScene: true, viewBackgroundColor: PAPER },
    mimeType: 'image/png',
    exportPadding: 28,
    getDimensions: (width, height) => {
      const scale = Math.min(2, 5600 / Math.max(width, height));
      return { width: Math.ceil(width * scale), height: Math.ceil(height * scale), scale };
    }
  });
}
