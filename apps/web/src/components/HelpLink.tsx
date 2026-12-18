import { Link } from 'react-router-dom';

interface HelpLinkProps {
  /** 帮助页中的章节锚点，例如 script、library。 */
  section: string;
  label?: string;
}

/** 各功能页标题旁的轻量说明入口，统一指向帮助中心的对应章节。 */
export default function HelpLink({ section, label = '使用说明' }: HelpLinkProps) {
  return (
    <Link
      to={`/help#${section}`}
      className="shrink-0 rounded border border-line px-2 py-1 text-xs text-muted hover:bg-subtle hover:text-ink"
      title={`查看「${label}」：本功能的操作说明`}
      data-testid={`help-link-${section}`}
    >
      ? {label}
    </Link>
  );
}
