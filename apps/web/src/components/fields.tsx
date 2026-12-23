import { useEffect, useRef, useState, type ReactNode } from 'react';
import { imageFileFilter } from '../lib/files';

interface FieldProps {
  label?: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}

/** 表单字段容器：label 用 div 而不是 <label>，避免包裹按钮/复选组时触发错误行为。 */
export function Field({ label, hint, className = '', children }: FieldProps) {
  return (
    <div className={className}>
      {label && <span className="field-label">{label}</span>}
      {children}
      {hint && <p className="mt-1 text-[11px] leading-4 text-muted">{hint}</p>}
    </div>
  );
}

function formatNumberValue(value: number): string {
  if (!Number.isFinite(value)) return '';
  return String(value);
}

interface NumberFieldProps {
  label?: string;
  hint?: string;
  className?: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  testId?: string;
}

/** 数字输入：允许中间态文本（如 "-"、空），焦点离开时钳制/回退，合法输入即时回调。 */
export function NumberField({
  label,
  hint,
  className,
  value,
  onChange,
  min,
  max,
  step = 1,
  disabled,
  testId,
}: NumberFieldProps) {
  const [text, setText] = useState(formatNumberValue(value));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setText(formatNumberValue(value));
  }, [value]);

  const clamp = (input: number): number => {
    let next = input;
    if (min !== undefined && next < min) next = min;
    if (max !== undefined && next > max) next = max;
    return next;
  };

  return (
    <Field label={label} hint={hint} className={className}>
      <input
        type="number"
        data-testid={testId}
        className="field-input"
        value={text}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        aria-label={label}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onChange={(event) => {
          const raw = event.target.value;
          setText(raw);
          if (raw.trim() === '') return;
          const parsed = Number(raw);
          if (Number.isFinite(parsed)) onChange(clamp(parsed));
        }}
        onBlur={(event) => {
          focusedRef.current = false;
          const raw = event.target.value;
          const parsed = Number(raw);
          if (raw.trim() === '' || !Number.isFinite(parsed)) {
            setText(formatNumberValue(value));
            return;
          }
          const next = clamp(parsed);
          setText(formatNumberValue(next));
          if (next !== value) onChange(next);
        }}
      />
    </Field>
  );
}

interface OptionalNumberFieldProps {
  label?: string;
  hint?: string;
  className?: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  placeholder?: string;
}

/** 可选数字输入：清空表示不覆盖（如 RigPose 的骨骼覆盖项）。 */
export function OptionalNumberField({
  label,
  hint,
  className,
  value,
  onChange,
  min,
  max,
  step = 1,
  disabled,
  placeholder = '继承',
}: OptionalNumberFieldProps) {
  const [text, setText] = useState(value === undefined ? '' : formatNumberValue(value));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setText(value === undefined ? '' : formatNumberValue(value));
  }, [value]);

  return (
    <Field label={label} hint={hint} className={className}>
      <input
        type="number"
        className="field-input"
        value={text}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={label}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onChange={(event) => {
          const raw = event.target.value;
          setText(raw);
          if (raw.trim() === '') {
            onChange(undefined);
            return;
          }
          const parsed = Number(raw);
          if (Number.isFinite(parsed)) onChange(parsed);
        }}
        onBlur={() => {
          focusedRef.current = false;
          setText(value === undefined ? '' : formatNumberValue(value));
        }}
      />
    </Field>
  );
}

interface SelectFieldProps {
  label?: string;
  hint?: string;
  className?: string;
  value: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<{ value: string; label: string }>;
  disabled?: boolean;
  testId?: string;
}

export function SelectField({
  label,
  hint,
  className,
  value,
  onChange,
  options,
  disabled,
  testId,
}: SelectFieldProps) {
  return (
    <Field label={label} hint={hint} className={className}>
      <select
        className="field-input"
        value={value}
        disabled={disabled}
        data-testid={testId}
        aria-label={label}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

interface CheckboxFieldProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}

export function CheckboxField({ label, checked, onChange, disabled, className = '' }: CheckboxFieldProps) {
  return (
    <label className={`flex cursor-pointer items-center gap-2 text-xs text-ink ${disabled ? 'cursor-not-allowed opacity-60' : ''} ${className}`}>
      <input
        type="checkbox"
        className="h-3.5 w-3.5 accent-[color:var(--color-accent)]"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

interface TagsFieldProps {
  label?: string;
  tags: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
  className?: string;
}

/** 标签编辑：中英文逗号/顿号分隔。 */
export function TagsField({ label = '标签', tags, onChange, placeholder = '用逗号分隔，例如：主角, 少年', className }: TagsFieldProps) {
  const joined = tags.join('，');
  const [text, setText] = useState(joined);
  const lastJoinedRef = useRef(joined);

  useEffect(() => {
    if (joined !== lastJoinedRef.current) {
      lastJoinedRef.current = joined;
      setText(joined);
    }
  }, [joined]);

  return (
    <Field label={label} className={className}>
      <input
        className="field-input"
        value={text}
        placeholder={placeholder}
        onChange={(event) => {
          const raw = event.target.value;
          setText(raw);
          const next = raw
            .split(/[,，、]/)
            .map((item) => item.trim())
            .filter((item) => item.length > 0)
            .slice(0, 20);
          lastJoinedRef.current = next.join('，');
          onChange(next);
        }}
      />
    </Field>
  );
}

interface FilePickButtonProps {
  label: string;
  onPick: (file: File) => void | Promise<void>;
  accept?: string;
  disabled?: boolean;
  className?: string;
  title?: string;
}

/** 隐藏 file input 的按钮封装：选择后立即清空 input，允许重复选择同一文件。 */
export function FilePickButton({
  label,
  onPick,
  accept = imageFileFilter(),
  disabled = false,
  className = '',
  title,
}: FilePickButtonProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        title={title}
        onClick={() => inputRef.current?.click()}
        className={`inline-flex h-7 shrink-0 items-center justify-center whitespace-nowrap rounded border border-line bg-subtle px-2 text-[11px] text-ink hover:border-accent disabled:cursor-not-allowed disabled:opacity-45 ${className}`}
      >
        {label}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void onPick(file);
        }}
      />
    </>
  );
}

interface MultiFilePickButtonProps {
  label: string;
  onPick: (files: File[]) => void | Promise<void>;
  accept?: string;
  disabled?: boolean;
  className?: string;
  title?: string;
  testId?: string;
}

/** 多文件选择按钮（批量上传帧图片等）：每次选择后清空 input，回调按选择顺序提供全部文件。 */
export function MultiFilePickButton({
  label,
  onPick,
  accept = imageFileFilter(),
  disabled = false,
  className = '',
  title,
  testId,
}: MultiFilePickButtonProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        title={title}
        data-testid={testId}
        onClick={() => inputRef.current?.click()}
        className={`inline-flex h-7 shrink-0 items-center justify-center whitespace-nowrap rounded border border-line bg-subtle px-2 text-[11px] text-ink hover:border-accent disabled:cursor-not-allowed disabled:opacity-45 ${className}`}
      >
        {label}
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={accept}
        className="hidden"
        onChange={(event) => {
          const files = event.target.files ? Array.from(event.target.files) : [];
          event.target.value = '';
          if (files.length > 0) void onPick(files);
        }}
      />
    </>
  );
}

interface ErrorBannerProps {
  message: string | null | undefined;
  onClose?: () => void;
  className?: string;
}

export function ErrorBanner({ message, onClose, className = '' }: ErrorBannerProps) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className={`flex items-start gap-2 rounded border border-danger/50 bg-danger/10 px-3 py-2 text-xs leading-5 text-danger ${className}`}
    >
      <span className="min-w-0 flex-1 break-words">{message}</span>
      {onClose && (
        <button type="button" onClick={onClose} className="shrink-0 text-danger/80 hover:text-danger" aria-label="关闭错误提示">
          ×
        </button>
      )}
    </div>
  );
}

interface NoticeBannerProps {
  tone?: 'info' | 'success' | 'warning';
  children: ReactNode;
  className?: string;
}

export function NoticeBanner({ tone = 'info', children, className = '' }: NoticeBannerProps) {
  const tones: Record<NonNullable<NoticeBannerProps['tone']>, string> = {
    info: 'border-accent/40 bg-accent/10 text-ink',
    success: 'border-success/40 bg-success/10 text-success',
    warning: 'border-warning/40 bg-warning/10 text-warning',
  };
  return (
    <div className={`rounded border px-3 py-2 text-xs leading-5 ${tones[tone]} ${className}`}>{children}</div>
  );
}
