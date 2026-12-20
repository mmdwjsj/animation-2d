import type { ReactNode } from 'react';

interface InspectorSectionProps {
  title: string;
  description?: string;
  /** 标题右侧的常驻操作，例如「更多操作」。 */
  right?: ReactNode;
  children: ReactNode;
  testId?: string;
}

/** 右侧详情面板的分区容器：同一编辑器里所有编辑入口都长这样。 */
export default function InspectorSection({
  title,
  description,
  right,
  children,
  testId,
}: InspectorSectionProps) {
  return (
    <section className="border-b border-line px-4 py-4" data-testid={testId}>
      <div className="mb-3 flex items-center gap-2">
        <h2 className="min-w-0 flex-1 text-sm font-medium text-ink">{title}</h2>
        {right}
      </div>
      {description && <p className="-mt-1 mb-3 text-xs leading-5 text-muted">{description}</p>}
      {children}
    </section>
  );
}
