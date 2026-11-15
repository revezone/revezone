import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AiTimelineExample } from '../../../../shared/ai';
import './timelineExamples.css';

const descriptions: Record<string, string> = {
  'codrops-vertical': '左侧对齐日期和节点，右侧用整宽卡片呈现事件。',
  'knight-lab-timelinejs': '下方用时间刻度导航，上方展开当前事件。',
  'computer-history-museum': '按年份编排图文条目，并提供年份索引跳转。'
};

export default function TimelineExamples({ examples }: { examples: AiTimelineExample[] }) {
  const { i18n } = useTranslation();
  return (
    <ul className="ai-timeline-examples">
      {examples.map(({ id, title, description, url, imageUrl }) => (
        <li key={id}>
          <a className="ai-timeline-example" href={url} target="_blank" rel="noreferrer">
            {imageUrl && (
              <img
                src={imageUrl}
                alt=""
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={(event) => (event.currentTarget.hidden = true)}
              />
            )}
            <div className="ai-timeline-example-description">
              <strong>{title}</strong>
              <ExternalLink aria-hidden="true" size={13} />
              <span>
                {i18n.language.startsWith('zh') ? descriptions[id] ?? description : description}
              </span>
            </div>
          </a>
        </li>
      ))}
    </ul>
  );
}
