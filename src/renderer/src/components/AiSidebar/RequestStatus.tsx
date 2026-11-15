import { useEffect, useState } from 'react';
import type { AiRequestStage } from '../../../../shared/ai';
import type { AiStrings } from './strings';

export type RequestStage = AiRequestStage | 'preparing' | 'applying' | 'stopping';

export type RequestProgress = {
  docId: string;
  id: string;
  startedAt: number;
  stage: RequestStage;
  canStop: boolean;
};

export default function RequestStatus({
  progress,
  strings,
  inOtherDocument,
  onStop
}: {
  progress: RequestProgress;
  strings: AiStrings;
  inOtherDocument: boolean;
  onStop(): void;
}) {
  const { startedAt, stage, canStop } = progress;
  const elapsed = () => Math.max(0, Math.floor((performance.now() - startedAt) / 1_000));
  const [seconds, setSeconds] = useState(elapsed);
  useEffect(() => {
    const timer = setInterval(() => {
      setSeconds(Math.max(0, Math.floor((performance.now() - startedAt) / 1_000)));
    }, 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);
  const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');

  return (
    <div className="rz-ai-request-status" data-testid="ai-request-status" data-stage={stage}>
      <span role="status" data-testid="ai-request-stage">
        {inOtherDocument ? strings.requestOtherDocument : strings.requestStages[stage]}
      </span>
      <time
        aria-label={strings.requestElapsed(time)}
        className="rz-ai-request-elapsed"
        data-testid="ai-request-elapsed"
        dateTime={`PT${seconds}S`}
      >
        {time}
      </time>
      {canStop && (
        <button
          type="button"
          className="rz-ai-request-stop"
          data-testid="ai-request-stop"
          disabled={stage === 'stopping'}
          onClick={onStop}
        >
          {strings.requestStop}
        </button>
      )}
    </div>
  );
}
