import type { AiTimelineExample } from '../../shared/ai';
import { withRequestTimeout } from './requestSignal';

const REFERENCE_TIMEOUT_MS = 7_000;

// These are publisher-maintained examples, with descriptions of what their layouts show.
const TIMELINE_EXAMPLES: readonly (AiTimelineExample & { imageType?: string })[] = [
  {
    id: 'codrops-vertical',
    title: 'Codrops · Vertical Timeline',
    description: 'Dates sit beside a vertical spine, with icons and alternating event panels.',
    url: 'https://github.com/codrops/Blueprint-VerticalTimeline',
    imageUrl: 'https://tympanus.net/codrops/wp-content/uploads/2013/05/Blueprint_TimelineStyle.jpg',
    imageType: 'image/jpeg'
  },
  {
    id: 'knight-lab-timelinejs',
    title: 'Knight Lab · TimelineJS',
    description:
      'A date rail keeps the chronology visible while the selected event gets a full panel.',
    url: 'https://timeline.knightlab.com/',
    imageUrl: 'https://cdn.knightlab.com/libs/orangeline/latest/assets/screenshot-timeline.png',
    imageType: 'image/png'
  },
  {
    id: 'computer-history-museum',
    title: 'Computer History Museum · Networking & the Web',
    description: 'Year headings group illustrated milestones, with navigation by topic or year.',
    url: 'https://www.computerhistory.org/timeline/networking-the-web/'
  }
];

async function isReachable(url: string, mediaType: string, signal: AbortSignal) {
  try {
    const response = await fetch(url, {
      headers: { Accept: mediaType, 'User-Agent': 'Revezone public timeline examples' },
      redirect: 'error',
      signal
    });
    const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    await response.body?.cancel().catch(() => undefined);
    return response.ok && contentType === mediaType;
  } catch {
    return false;
  }
}

export async function findTimelineDesignReferences(
  signal: AbortSignal
): Promise<AiTimelineExample[]> {
  const results = await withRequestTimeout(signal, REFERENCE_TIMEOUT_MS, (requestSignal) =>
    Promise.all(
      TIMELINE_EXAMPLES.map(async ({ imageUrl, imageType, ...example }) => {
        const [pageAvailable, imageAvailable] = await Promise.all([
          isReachable(example.url, 'text/html', requestSignal),
          imageUrl && imageType ? isReachable(imageUrl, imageType, requestSignal) : false
        ]);
        if (!pageAvailable) return undefined;
        return imageUrl && imageAvailable ? { ...example, imageUrl } : example;
      })
    )
  );
  signal.throwIfAborted();
  return results.filter((example): example is AiTimelineExample => example !== undefined);
}
