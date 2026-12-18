import {
  libraryPoseOf,
  MAX_CHARACTERS_PER_SCENE,
  MAX_STAGE_OBJECTS,
  type Asset,
  type AssetKind,
  type CharacterAsset,
  type LibraryCharacterRender,
  type ProjectInstance,
} from '@animation/shared';
import Button from '../../components/Button';
import { assetFileUrl, characterAssetUrl } from '../../lib/api';
import { instancePreviewUrl } from '../workbench/ResourceSelector';
import CharacterPreview from './CharacterPreview';
import { ASSET_DRAG_MIME } from './constants';

export type ResourceTab = 'scene' | 'character' | 'prop';

interface ResourcePanelProps {
  activeTab: ResourceTab;
  onTabChange: (tab: ResourceTab) => void;
  sceneAssets: Asset[];
  propAssets: Asset[];
  characterAssets: CharacterAsset[];
  /** V1.2.2：素材库完整图片人物，与 V1.0 分层人物并列可添加。 */
  libraryCharacters: LibraryCharacterRender[];
  currentBackgroundId: string | null;
  onSetBackground: (assetId: string | null) => void;
  onAddProp: (assetId: string) => void;
  onAddCharacter: (assetId: string) => void;
  objectCount: number;
  characterCount: number;
  limitNotice: string | null;
  onClearLimitNotice: () => void;
  /** 阶段六：项目实例层、资源入口与选择器。 */
  projectId: string;
  instances: ProjectInstance[];
  onOpenSelector: () => void;
  onOpenManage: () => void;
  onEditInstance: (instance: ProjectInstance) => void;
  onRemoveInstance: (instance: ProjectInstance) => void;
  onUpdateVersion: (instance: ProjectInstance) => void;
}

const TABS: { key: ResourceTab; label: string }[] = [
  { key: 'scene', label: '场景' },
  { key: 'character', label: '人物' },
  { key: 'prop', label: '道具' },
];

const KIND_OF_TAB: Record<ResourceTab, AssetKind> = {
  scene: 'scene',
  character: 'character',
  prop: 'prop',
};

/** 左侧资源面板（PRD 7.3 / 11.1）。V1.0 素材来自真实索引，V1.2 实例来自 instances.json。 */
export default function ResourcePanel({
  activeTab,
  onTabChange,
  sceneAssets,
  propAssets,
  characterAssets,
  libraryCharacters,
  currentBackgroundId,
  onSetBackground,
  onAddProp,
  onAddCharacter,
  objectCount,
  characterCount,
  limitNotice,
  onClearLimitNotice,
  projectId,
  instances,
  onOpenSelector,
  onOpenManage,
  onEditInstance,
  onRemoveInstance,
  onUpdateVersion,
}: ResourcePanelProps) {
  const atLimit = objectCount >= MAX_STAGE_OBJECTS;
  const atCharacterLimit = characterCount >= MAX_CHARACTERS_PER_SCENE;
  const kind = KIND_OF_TAB[activeTab];
  const tabInstances = instances.filter((item) => item.kind === kind);

  return (
    <aside className="flex w-[240px] shrink-0 flex-col border-r border-line bg-panel">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line px-2">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            data-testid={`resource-tab-${tab.key}`}
            onClick={() => onTabChange(tab.key)}
            aria-pressed={activeTab === tab.key}
            className={`h-7 rounded px-2 text-xs ${
              activeTab === tab.key
                ? 'bg-elevated text-ink'
                : 'text-muted hover:bg-subtle hover:text-ink'
            }`}
          >
            {tab.label}
          </button>
        ))}
        <button
          type="button"
          data-testid="resource-add"
          aria-label="添加资源"
          title="打开资源选择器（全局 / 项目 / 新建 / 导入）"
          onClick={onOpenSelector}
          className="ml-auto flex h-7 w-7 shrink-0 items-center justify-center rounded border border-accent text-base leading-none text-ink hover:bg-subtle"
        >
          +
        </button>
        <button
          type="button"
          data-testid="resource-manage"
          title="在新标签页打开素材资源库（工作台状态保留）"
          onClick={onOpenManage}
          className="flex h-7 shrink-0 items-center rounded border border-line px-1.5 text-[10px] text-muted hover:text-ink"
        >
          管理
        </button>
      </div>

      <div className="shrink-0 border-b border-line px-3 py-2" data-testid="instance-section">
        <div className="flex items-center justify-between">
          <p className="section-title">项目资源（V1.2）</p>
          <span className="text-[10px] text-muted">{tabInstances.length} 个实例</span>
        </div>
        {tabInstances.length === 0 ? (
          <p className="mt-1.5 text-[11px] leading-5 text-muted">
            尚未添加{TABS.find((item) => item.key === activeTab)?.label ?? ''}实例，点击上方「+」从素材库添加。
          </p>
        ) : (
          <div className="mt-2 space-y-1.5" data-testid="instance-list">
            {tabInstances.map((instance) => (
              <InstanceRow
                key={instance.instanceId}
                instance={instance}
                url={instancePreviewUrl(projectId, instance)}
                onEdit={() => onEditInstance(instance)}
                onRemove={() => onRemoveInstance(instance)}
                onUpdateVersion={() => onUpdateVersion(instance)}
              />
            ))}
          </div>
        )}
        {tabInstances.length > 0 && (
          <div className="mt-2 rounded border border-line bg-page p-1.5">
            <p className="mb-1 text-[10px] leading-4 text-muted">实例预览 · 真实坐标 / 尺寸 / 图层 / 显示状态</p>
            <div className="relative mx-auto h-[190px] w-[107px] overflow-hidden rounded bg-subtle" data-testid="instance-preview">
              {tabInstances
                .filter((item) => item.visible)
                .slice()
                .sort((a, b) => a.zIndex - b.zIndex)
                .map((item) => (
                  <img
                    key={item.instanceId}
                    src={instancePreviewUrl(projectId, item)}
                    alt={item.name}
                    data-testid={`instance-preview-img-${item.instanceId}`}
                    className="object-contain"
                    style={{
                      position: 'absolute',
                      left: `${(item.x / 1080) * 100}%`,
                      top: `${(item.y / 1920) * 100}%`,
                      width: `${(item.width * item.scale / 1080) * 100}%`,
                      height: `${(item.height * item.scale / 1920) * 100}%`,
                      transform: `translate(-50%, -100%) rotate(${item.rotation}deg)`,
                      zIndex: item.zIndex,
                      pointerEvents: 'none',
                    }}
                    onError={(event) => { event.currentTarget.style.visibility = 'hidden'; }}
                  />
                ))}
            </div>
          </div>
        )}
      </div>

      {activeTab === 'scene' && (
        <div className="flex-1 overflow-auto px-3 py-3">
          <p className="mb-2 text-[11px] leading-5 text-muted">
            点击背景素材仅替换当前场景的背景；切换场景请使用上方场景栏。
          </p>
          <button
            type="button"
            onClick={() => onSetBackground(null)}
            className={`mb-3 flex h-9 w-full items-center justify-center rounded border text-xs ${
              currentBackgroundId === null
                ? 'border-accent bg-elevated text-ink'
                : 'border-line bg-page text-muted hover:text-ink'
            }`}
          >
            无背景（纯色画布）
          </button>
          <div className="grid grid-cols-2 gap-2">
            {sceneAssets.map((asset) => (
              <button
                key={asset.id}
                type="button"
                onClick={() => onSetBackground(asset.id)}
                title={`${asset.name} · ${asset.width} × ${asset.height}`}
                className={`rounded border p-1.5 text-left ${
                  currentBackgroundId === asset.id
                    ? 'border-accent bg-elevated'
                    : 'border-line bg-page hover:border-accent'
                }`}
              >
                <div className="flex h-[92px] items-center justify-center overflow-hidden rounded bg-subtle">
                  <img
                    src={assetFileUrl(asset.id)}
                    alt={asset.name}
                    className="h-[92px] w-[52px] object-contain"
                  />
                </div>
                <p className="mt-1.5 truncate text-xs text-ink">{asset.name}</p>
                <p className="text-[10px] text-muted">{asset.width} × {asset.height}</p>
              </button>
            ))}
          </div>
          {sceneAssets.length === 0 && (
            <p className="mt-4 text-center text-xs text-muted">暂无场景素材</p>
          )}
        </div>
      )}

      {activeTab === 'character' && (
        <div className="flex-1 overflow-auto px-3 py-3">
          <p className="mb-2 text-[11px] leading-5 text-muted">
            点击「添加」或拖到画布。已添加 {characterCount} / {MAX_CHARACTERS_PER_SCENE} 个角色。
          </p>
          {(limitNotice || atCharacterLimit) && (
            <div className="mb-2 flex items-start gap-2 rounded border border-warning bg-elevated px-2 py-1.5 text-[11px] leading-5 text-warning">
              <span className="flex-1">
                {limitNotice ??
                  `已达到每场景 ${MAX_CHARACTERS_PER_SCENE} 个角色上限，请先移除一个角色。`}
              </span>
              {limitNotice && (
                <button
                  type="button"
                  aria-label="关闭提示"
                  onClick={onClearLimitNotice}
                  className="shrink-0 text-ink"
                >
                  ×
                </button>
              )}
            </div>
          )}
          <div className="space-y-2">
            {characterAssets.map((asset) => (
              <div
                key={asset.id}
                draggable={!atCharacterLimit}
                onDragStart={(event) => {
                  event.dataTransfer.setData(ASSET_DRAG_MIME, asset.id);
                  event.dataTransfer.effectAllowed = 'copy';
                }}
                className={`flex items-center gap-2 rounded border border-line bg-page p-2 ${
                  atCharacterLimit
                    ? 'opacity-60'
                    : 'cursor-grab hover:border-accent active:cursor-grabbing'
                }`}
              >
                <div className="flex h-16 w-12 shrink-0 items-start justify-center overflow-hidden rounded bg-subtle">
                  <CharacterPreview character={asset} className="w-[38px]" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs text-ink">{asset.name}</p>
                  <p className="text-[10px] text-muted">站立 / 坐着</p>
                  <p className="text-[10px] text-muted">
                    {asset.descriptor.postures.standing.layers.length} 层素材
                  </p>
                </div>
                <Button
                  className="h-7 shrink-0 px-2 text-xs"
                  aria-label={`添加${asset.name}`}
                  disabled={atCharacterLimit}
                  onClick={() => onAddCharacter(asset.id)}
                >
                  添加
                </Button>
              </div>
            ))}
            {libraryCharacters.map((item) => {
              const pose = libraryPoseOf(item);
              return (
                <div
                  key={item.assetId}
                  draggable={!atCharacterLimit}
                  onDragStart={(event) => {
                    event.dataTransfer.setData(ASSET_DRAG_MIME, item.assetId);
                    event.dataTransfer.effectAllowed = 'copy';
                  }}
                  className={`flex items-center gap-2 rounded border border-line bg-page p-2 ${
                    atCharacterLimit
                      ? 'opacity-60'
                      : 'cursor-grab hover:border-accent active:cursor-grabbing'
                  }`}
                >
                  <div className="flex h-16 w-12 shrink-0 items-start justify-center overflow-hidden rounded bg-subtle">
                    {pose && (
                      <img
                        src={characterAssetUrl(item.assetId, pose.file)}
                        alt={item.name}
                        className="h-16 w-12 object-contain"
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs text-ink">{item.name}</p>
                    <p className="text-[10px] text-muted">素材库 · {item.poses.length} 种姿态</p>
                  </div>
                  <Button
                    className="h-7 shrink-0 px-2 text-xs"
                    aria-label={`添加${item.name}`}
                    disabled={atCharacterLimit}
                    onClick={() => onAddCharacter(item.assetId)}
                  >
                    添加
                  </Button>
                </div>
              );
            })}
          </div>
          {characterAssets.length === 0 && libraryCharacters.length === 0 && (
            <p className="mt-4 text-center text-xs leading-6 text-muted">
              暂无可用人物素材
              <br />
              请检查 assets/characters 下的描述文件或导入素材库人物
            </p>
          )}
        </div>
      )}

      {activeTab === 'prop' && (
        <div className="flex-1 overflow-auto px-3 py-3">
          <p className="mb-2 text-[11px] leading-5 text-muted">
            点击「添加」或直接拖到画布。已放置 {objectCount} / {MAX_STAGE_OBJECTS} 个对象。
          </p>
          {atLimit && (
            <p className="mb-2 rounded border border-warning bg-elevated px-2 py-1.5 text-[11px] text-warning">
              已达到单场景对象上限，请先删除部分对象。
            </p>
          )}
          <div className="space-y-2">
            {propAssets.map((asset) => (
              <div
                key={asset.id}
                draggable={!atLimit}
                onDragStart={(event) => {
                  event.dataTransfer.setData(ASSET_DRAG_MIME, asset.id);
                  event.dataTransfer.effectAllowed = 'copy';
                }}
                className={`flex items-center gap-2 rounded border border-line bg-page p-2 ${
                  atLimit ? 'opacity-60' : 'cursor-grab hover:border-accent active:cursor-grabbing'
                }`}
              >
                <div className="flex h-12 w-14 shrink-0 items-center justify-center overflow-hidden rounded bg-subtle">
                  <img
                    src={assetFileUrl(asset.id)}
                    alt={asset.name}
                    className="max-h-10 w-12 object-contain"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs text-ink">{asset.name}</p>
                  <p className="text-[10px] text-muted">{asset.width} × {asset.height}</p>
                </div>
                <Button
                  className="h-7 shrink-0 px-2 text-xs"
                  aria-label={`添加${asset.name}`}
                  disabled={atLimit}
                  onClick={() => onAddProp(asset.id)}
                >
                  添加
                </Button>
              </div>
            ))}
          </div>
          {propAssets.length === 0 && (
            <p className="mt-4 text-center text-xs text-muted">暂无道具素材</p>
          )}
        </div>
      )}
    </aside>
  );
}

/** 单个 V1.2 项目实例：固定版本、坐标、姿态、图层与显示状态均来自真实落盘数据。 */
function InstanceRow({
  instance,
  url,
  onEdit,
  onRemove,
  onUpdateVersion,
}: {
  instance: ProjectInstance;
  url: string;
  onEdit: () => void;
  onRemove: () => void;
  onUpdateVersion: () => void;
}) {
  return (
    <div className="rounded border border-line bg-page px-2 py-1.5" data-testid={`instance-${instance.instanceId}`}>
      <div className="flex items-center gap-2">
        <div className="flex h-9 w-8 shrink-0 items-center justify-center overflow-hidden rounded bg-subtle">
          <img
            src={url}
            alt={instance.name}
            className="h-full w-full object-contain"
            onError={(event) => { event.currentTarget.style.visibility = 'hidden'; }}
          />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[11px] text-ink" title={instance.name}>{instance.name}</p>
          <p className="text-[10px] text-muted">
            v{instance.assetVersion} · {instance.sourceType === 'global' ? '全局' : '项目'} ·{' '}
            {instance.visible ? '显示' : '隐藏'}
          </p>
        </div>
      </div>
      <p className="mt-1 text-[10px] text-muted">
        X {Math.round(instance.x)} / Y {Math.round(instance.y)} · 图层 {instance.zIndex} ·{' '}
        {instance.posture === 'standing' ? '站立' : '坐着'} · 缩放 {instance.scale}
      </p>
      <div className="mt-1 flex gap-1">
        <button type="button" className="rounded border border-line px-1.5 py-0.5 text-[10px] text-muted hover:text-ink" onClick={onEdit}>属性</button>
        <button type="button" className="rounded border border-line px-1.5 py-0.5 text-[10px] text-muted hover:text-ink" onClick={onUpdateVersion}>更新版本</button>
        <button type="button" className="rounded border border-line px-1.5 py-0.5 text-[10px] text-danger hover:text-ink" onClick={onRemove}>移除</button>
      </div>
    </div>
  );
}

