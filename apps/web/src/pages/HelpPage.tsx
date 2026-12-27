import { useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';

/**
 * 使用帮助（操作说明中心）。
 *
 * 纯静态中文说明，不调用接口、不改动数据；界面文案不做国际化。
 * 各功能页标题旁的「使用说明」链接按章节锚点跳转到这里。
 */

const SECTIONS = [
  { id: 'start', label: '快速上手' },
  { id: 'script', label: '剧本与匹配' },
  { id: 'library', label: '素材组与素材库' },
  { id: 'poses', label: '素材编辑器' },
  { id: 'workbench', label: '动画工作台' },
  { id: 'tts', label: '配音与字幕' },
  { id: 'export', label: '导出视频' },
  { id: 'settings', label: '设置与数据' },
  { id: 'faq', label: '常见问题' },
] as const;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-6 border-b border-line pb-8 pt-2 last:border-b-0">
      <h2 className="text-base font-semibold text-ink">{title}</h2>
      <div className="mt-3 space-y-3 text-sm leading-6 text-muted">{children}</div>
    </section>
  );
}

function SubTitle({ children }: { children: ReactNode }) {
  return <h3 className="pt-1 text-sm font-semibold text-ink">{children}</h3>;
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <p>
      <span className="font-medium text-ink">{label}：</span>
      {children}
    </p>
  );
}

function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <ul className="list-disc space-y-1 pl-5">
      {items.map((item, index) => <li key={index}>{item}</li>)}
    </ul>
  );
}

function Code({ children }: { children: ReactNode }) {
  return (
    <pre className="overflow-x-auto rounded border border-line bg-page p-3 text-xs leading-6 text-ink">{children}</pre>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div className="rounded border border-line bg-subtle px-3 py-2 text-xs leading-5 text-ink">
      {children}
    </div>
  );
}

export default function HelpPage() {
  const { hash } = useLocation();

  useEffect(() => {
    if (!hash) return;
    const target = document.getElementById(hash.slice(1));
    if (target) target.scrollIntoView({ block: 'start' });
  }, [hash]);

  return (
    <div className="mx-auto max-w-[1100px] px-8 py-8">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-ink">使用帮助</h1>
          <p className="mt-2 text-sm text-muted">
            从素材准备、写剧本到导出 MP4 的完整操作说明。左侧目录可跳转到对应章节，各功能页标题旁的「? 使用说明」也会直接定位到相关章节。
          </p>
        </div>
        <Link to="/" className="shrink-0 rounded border border-line px-3 py-1.5 text-xs text-muted hover:bg-subtle hover:text-ink">
          返回项目首页
        </Link>
      </div>

      <div className="mt-7 flex items-start gap-8">
        <nav className="sticky top-6 w-[170px] shrink-0 rounded border border-line bg-panel p-3">
          <p className="px-2 pb-2 section-title">目录</p>
          {SECTIONS.map((item) => (
            <Link
              key={item.id}
              to={`/help#${item.id}`}
              className="block rounded px-2 py-1.5 text-xs text-muted hover:bg-subtle hover:text-ink"
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="min-w-0 flex-1 rounded-lg panel-surface px-6 py-5">
          <Section id="start" title="一、快速上手：从素材到视频">
            <p>系统按「素材库 → 剧本 → 舞台 → 配音 → 导出」组织，建议按下面顺序操作：</p>
            <Bullets items={[
              <>① <span className="text-ink">素材组管理</span>：新建素材组并添加人物、场景、道具素材；每个素材修改后需要「发布」生成新版本，项目按版本策略解析。</>,
              <>② <span className="text-ink">项目首页</span>：点「＋ 新建项目」，填名称并选择项目语言（中文 / 泰语 / 英文）和关联的素材组。新建项目自带一个空舞台。</>,
              <>③ <span className="text-ink">剧本与匹配</span>：在项目左侧进入剧本页，按固定语法写台词，点「解析剧本」查看匹配结果与错误，再点「应用到舞台」生成场景、人物实例与对白 Clip。</>,
              <>④ <span className="text-ink">动画工作台</span>（全屏）：从左侧项目素材加入人物与道具，在舞台画布拖动摆位，在底部时间轴添加姿态 / 序列 / 骨骼动作 / 对白 / 字幕 / 音频 / 交互 Clip，并可随时 Ctrl+S 保存。</>,
              <>⑤ 点顶部「配音」：先看只读影响预览，勾选确认后生成，时间轴按真实音频时长自动回写。</>,
              <>⑥ 点顶部「导出视频」：查看导出前检查，通过后启动任务并下载 MP4。</>,
            ]} />
            <Note>素材修改、舞台自动保存都不会自动改变已发布版本；只有显式「发布」才会产生新版本。导出任务会先把当前舞台固定为不可变快照再渲染。</Note>
          </Section>

          <Section id="script" title="二、剧本编辑与角色 / 场景匹配">
            <SubTitle>三种指令行</SubTitle>
            <Line label="声明场景">以 <code className="text-ink"># 场景：</code> 开头，其后对白归属该场景，直到下一个场景声明。泰文写 <code className="text-ink"># ฉาก：</code>，英文写 <code className="text-ink"># Scene:</code>（大小写不敏感）。</Line>
            <Line label="声明角色">以 <code className="text-ink"># 角色：</code> 开头，泰文 <code className="text-ink"># ตัวละคร：</code>，英文写 <code className="text-ink"># Characters:</code>（也支持 <code className="text-ink"># Character:</code>）。多个角色用顿号、逗号或空格分隔，名称去重去空格，每场景最多 4 人。</Line>
            <Line label="一句对白"><code className="text-ink">角色名（姿态）：台词内容</code>。括号可省略；省略姿态时继承该角色最近一次姿态，首次出现默认站立。</Line>
            <Code>{`# 场景：客厅
# 角色：老王、小李
老王（坐着）：你回来了？
小李（站着）：我的蛋糕呢？
老王：我不知道啊。`}</Code>
            <SubTitle>匹配与导出草稿</SubTitle>
            <Bullets items={[
              <>剧本只匹配项目已关联素材组里的素材：场景名 = 场景素材名，角色名 = 人物素材名，姿态按名称或姿态 ID 匹配。</>,
              <>「解析剧本」只做语法与匹配检查，不会改动舞台；右侧 / 底部会列出错误、警告与待处理事项。</>,
              <>「应用到舞台」会显示影响对比（将新增 / 替换 / 保留哪些场景与对白），确认后才写入当前项目舞台。</>,
              <>空行和首尾空格会被忽略；不要写叙述文字、动作指令或位置坐标。</>,
            ]} />
            <Note>如果角色名与素材库里的名字不一致，该角色不会生成人物实例，但台词仍会导入；补齐同名人物并发布后重新应用即可。</Note>
          </Section>

          <Section id="library" title="三、素材组管理与素材库">
            <SubTitle>素材组</SubTitle>
            <Bullets items={[
              <>所有人物、场景、道具都属于一个素材组，组有稳定 groupId；改名、排序不改变 ID，也不破坏项目引用。</>,
              <>「素材组管理」页可新建、编辑、复制、删除、排序素材组，并可导出 / 导入素材组 ZIP。</>,
              <>同一个组可以被多个项目关联；解除关联只移除引用，不删除组和素材。项目只解析已关联素材组中「已启用」的素材。</>,
              <>素材卡片显示状态：可用、待发布/待确认、缺失；同一素材可被多个项目复用，项目固定版本或跟随最新版本由项目的版本策略决定。</>,
            ]} />
            <SubTitle>素材版本</SubTitle>
            <Bullets items={[
              <>素材编辑器的修改先写入工作副本（自动保存 + 本地草稿兜底），不会影响项目当前解析结果。</>,
              <>点「发布」才会生成新的版本记录并附带发布说明；内容与当前已发布版本一致时不会产生新版本。</>,
              <>项目侧会明确提示哪些素材版本过时或缺失，可在项目首页的素材清单中处理。</>,
            ]} />
            <Note>图片支持 PNG / JPG / JPEG / WebP / SVG，上传时会校验文件头并解析宽高；SVG 需带可解析的 width / height 或 viewBox。</Note>
          </Section>

          <Section id="poses" title="四、素材编辑器：人物 / 场景 / 道具">
            <span id="groups" className="block scroll-mt-6" />
            <Line label="通用布局">三个编辑器统一为顶栏（名称、保存状态、发布）+ 左侧信息区 + 右侧编辑区；顶部有「使用说明」和「返回」入口。</Line>
            <SubTitle>人物编辑器 · 图片模式</SubTitle>
            <Bullets items={[
              <>维护姿态列表：每个姿态一张完整人物图，可设置类别、排序、锚点、语义标签与启用状态，并指定默认姿态。</>,
              <>每个姿态可上传 3 个嘴型变体（闭嘴 / 小张嘴 / 大张嘴），尺寸必须与主图一致；说话时由音频包络逐帧驱动切换。</>,
              <>图片序列：由多帧图片组成循环或单次动画（如眨眼、走路），可指定回退姿态与结束姿态。</>,
              <>「适配」面板把同一姿态适配到不同画幅 / 项目尺寸（缩放、位置、覆盖图等），供导出与预览按项目尺寸解析。</>,
            ]} />
            <SubTitle>人物编辑器 · 骨骼模式</SubTitle>
            <Bullets items={[
              <>由基础图、骨骼、图层与姿态组成：每个姿态记录骨骼变换覆盖与图层可见性；动作（motion）按关键帧驱动骨骼运动。</>,
              <>图片模式与骨骼模式可在人物上同时配置，舞台实例的「默认动画模式」决定优先使用哪一套。</>,
            ]} />
            <SubTitle>场景编辑器</SubTitle>
            <Bullets items={[
              <>上传场景背景图并维护场景元信息；背景会作为工作台场景的背景层参与求值。</>,
              <>场景素材只提供背景图，舞台上的对象、人物与交互实例在项目舞台中独立保存。</>,
            ]} />
            <SubTitle>道具编辑器</SubTitle>
            <Bullets items={[
              <>上传主图，设置默认宽高与主锚点（默认锚点是对象在舞台上的定位点，道具默认锚定在底部中心）。</>,
              <>可添加多个锚点（座位中心、扶手接触点、桌面、枕头中心等角色），供人物与道具的交互实例引用。</>,
              <>可上传前景 / 背景遮挡层图：交互设置为「夹在对象中层」时，人物会被对象前景层部分遮挡。</>,
            ]} />
          </Section>

          <Section id="workbench" title="五、动画工作台：舞台、时间轴与检查器">
            <Line label="布局">顶部工具栏（项目信息、保存状态、撤销 / 重做 / 保存、配音、导出视频）；左侧「项目素材」；中间 Pixi 舞台画布 + 底部时间轴；右侧检查器（场景管理、当前场景设置、选中项属性、交互列表）。</Line>
            <Line label="快捷键">Ctrl+S 保存；Ctrl+Z 撤销；Ctrl+Shift+Z 或 Ctrl+Y 重做；选中 Clip 后按 Delete / Backspace 删除。在输入框内打字时快捷键交给浏览器处理。</Line>
            <SubTitle>舞台与场景</SubTitle>
            <Bullets items={[
              <>左侧「项目素材」列出项目关联组里的人物、场景、道具及其可用状态；可临时停用 / 启用。人物与道具可「加入场景」，场景可「设为背景」。</>,
              <>画布可拖拽平移、滚轮缩放、点「适应窗口」复位；可切换安全区参考框；拖动对象或人物时整段手势合并为一步撤销。</>,
              <>右侧「场景管理」可新建、切换、上移、下移、删除场景；场景按列表顺序拼接导出。除第一个场景外可为每个场景设置「入场转场」（淡化 0.3 秒 / 0.5 秒或自定义帧数）。</>,
              <>舞台上的对象与人物都带有锚点坐标、旋转、缩放、Z 图层、深度与水平翻转；Z 值越大越靠前。深度不为 0 时按 2.5D 伪透视确定性折算：正值靠近镜头（变大、靠下、同层更靠前），负值远离镜头（变小、靠上、同层更靠后）。深度关键帧（「变换」Clip）可让角色或道具在时间轴上连续由远到近 / 由近到远移动，预览与导出共用同一求值结果。</>,
              <>画布实时按当前帧求值渲染，左上角会显示该帧的问题（如素材缺失、引用了不存在的人物 / 姿态等）。</>,
            ]} />
            <SubTitle>时间轴与 Clip</SubTitle>
            <Bullets items={[
              <>时间轴顶部有播放 / 暂停、逐帧与回到起点按钮，显示当前帧时间码；播放头拖动可精确定位。</>,
              <>Clip 类型：姿态、图片序列、骨骼动作、变换、交互、对白、字幕、音频。对白 / 字幕 / 全局音频是全局轨道，其余 Clip 绑定具体人物实例；「变换」Clip 可绑定人物实例或对象实例，用关键帧驱动 x / y / scale / rotation / depth（深度为正靠近镜头），同一目标同一时刻只能有一个变换 Clip，结束后恢复实例基础值。</>,
              <>拖拽 Clip 主体改起始帧，拖拽右缘改时长；也可在右侧属性面板精确修改。三个 Clip 的默认时长来自各自素材。</>,
              <>对白支持绑定配音音频、选择说话姿态、「手动定时」保护（配音时起始帧不动，只延长不缩短）；字幕按语言自动断行并在舞台预览显示，与导出一致。</>,
              <>人物与道具都放入场景后，可在右侧「交互」区新建交互实例，设置对象锚点、锚点角色、保持姿态 / 序列、接触点、偏移、旋转、缩放倍率与 Z 遮挡关系（前 / 后 / 中层），再在时间轴添加「交互」Clip 引用。</>,
            ]} />
            <SubTitle>保存与草稿</SubTitle>
            <Bullets items={[
              <>舞台修改后自动防抖保存（约 1.2 秒），右上角显示保存状态与最近保存时间；也可以随时点「保存」或按 Ctrl+S。</>,
              <>自动保存只是保存工作副本，不会产生素材版本，也不会构建导出快照。</>,
              <>如果本地存在尚未保存到服务器的舞台草稿，重新进入工作台时会提示恢复或丢弃。</>,
            ]} />
            <Note>工作台是项目舞台的权威编辑入口：剧本应用、配音回写都会写入同一个舞台模型，并由同一套求值逻辑驱动预览与导出。</Note>
          </Section>

          <Section id="tts" title="六、配音、语言与字幕">
            <Line label="语言">项目语言支持中文 / 泰语 / 英文；未指定语言的台词会按文字字符构成自动检测语言，避免把英文台词送进中文音色。</Line>
            <Line label="引擎与音色">在动画工作台选中人物后，可在右侧「选中项属性」里为角色设置默认配音引擎、音色与语速；打开顶部「配音」弹窗时，也可以直接选择本次使用的引擎与音色（不先选引擎也能直接选音色，系统会自动带出所属引擎），本次显式选择优先于角色默认设置并实时反映在影响预览中。</Line>
            <Line label="逐句覆盖">配音弹窗会先为每一句对白自动匹配语言、引擎与音色；每一句都可以单独再改语言、引擎与音色，勾选确认影响后，可点该句「重新生成」只生成单句，或点底部「生成配音」批量生成。手动改过的逐句设置会随生成写回该对白，下次打开仍然保留；把该句引擎 / 音色改回「自动」即可恢复自动路由。</Line>
            <Line label="引擎">由服务端配置决定可用引擎（本地引擎与在线 Edge TTS 等）；不可用的引擎会显示原因，并始终提供离线兜底引擎。</Line>
            <SubTitle>生成配音</SubTitle>
            <Bullets items={[
              <>点「配音」先调用只读的「影响预览」（plan）：列出每句对白的语言、路由引擎 / 音色、当前定时、是否手动定时与已有音频，不会改动数据。</>,
              <>勾选确认后才会调用「生成」：服务端逐句合成音频（单句失败只跳过该句），按真实音频时长回写对白 Clip 时长，并自动重排未手动定时的对白。</>,
              <>手动定时的对白只延长不缩短，起始帧保持不变。</>,
              <>选择在线引擎 Edge TTS 时会把台词发送到公网微软语音服务，界面会明确提示，需确认后再生成。</>,
            ]} />
            <Line label="嘴型与字幕">嘴型由音频振幅包络逐帧驱动；字幕按文字自动判断排版语言：泰文按字素簇（不拆元音 / 声调）、中文按字、英文按词断行，字体与行高自动切换。</Line>
          </Section>

          <Section id="export" title="七、导出视频（MP4）">
            <SubTitle>导出配置</SubTitle>
            <Bullets items={[
              <>可设置文件名、分辨率、帧率、画质、导出范围（全部场景 / 当前场景）与输出目录（必须位于项目 renders/ 内）。</>,
              <>右侧实时显示导出前检查结果：阻断项不通过时不能启动；提示项只警告不阻断（如缺少配音音频）。</>,
              <>检查结果同时列出项目总时长、各场景分段时间与转场占用。</>,
            ]} />
            <Line label="快照与渲染">启动导出前工作台会先保存舞台，服务端把当前舞台固定为不可变快照后由 Remotion 渲染；任务进度来自真实渲染回调，不会伪造进度。</Line>
            <Line label="下载成品">任务完成后可在导出弹窗或项目首页的近期任务里下载 MP4；任务在后端继续执行，关闭弹窗不会中断渲染。</Line>
            <Note>真实编码需要 Remotion / Chrome 与 FFmpeg 环境；入口或浏览器缺失时任务会如实标记失败并给出失败原因，不会伪造成功。</Note>
          </Section>

          <Section id="settings" title="八、设置与数据位置">
            <Line label="设置页">显示当前服务的运行配置与运行环境信息（只读），并列出项目数据与素材库的数据根目录位置。</Line>
            <Line label="磁盘数据">所有项目、素材库、导出任务与渲染成品都保存在服务端 data/ 目录下：每个项目独立目录（project.json、stage、剧本、renders 等），素材库存放在全局素材目录。</Line>
            <Line label="自动保存">工作台舞台与各素材编辑器的工作副本均防抖自动保存，并带本地草稿兜底与撤销 / 重做。</Line>
            <Note>界面与提示文案均为中文；语言设置只影响台词的配音路由与字幕排版，不做界面翻译。</Note>
          </Section>

          <Section id="faq" title="九、常见问题">
            <SubTitle>剧本解析报「不支持的指令行」</SubTitle>
            <p>只认三类行：场景声明、角色声明、对白行。检查是否漏写 <code className="text-ink">#</code>、冒号是否误用、是否混入叙述文字。英文关键字也可写成 <code className="text-ink"># Scene:</code> / <code className="text-ink"># Characters:</code>。</p>
            <SubTitle>提示「角色未匹配到人物素材」</SubTitle>
            <p>素材按名称精确匹配，且只查项目已关联素材组中已启用的素材。先到「素材组管理」把素材所在的组关联到项目（并确认已启用、已发布），再确认人物素材名称与剧本角色名完全一致，最后重新解析并应用。</p>
            <SubTitle>素材显示「待发布/待确认」或「缺失」</SubTitle>
            <p>素材改动后需要发布生成版本，项目才能解析到；如果项目固定了某个版本或素材被删除，会出现缺失提示。到素材编辑器发布或在项目首页处理素材版本即可。</p>
            <SubTitle>工作台里人物 / 道具加入按钮是灰的</SubTitle>
            <p>只有状态为「可用」且已启用的素材才能加入场景；另外请先创建或选中一个场景，并注意单场景的人物 / 对象数量上限。</p>
            <SubTitle>创建交互时报错「没有可用姿态」</SubTitle>
            <p>交互实例需要为人物指定保持姿态（holdPoseId），请先在人物素材的图片或骨骼模式里至少配置并启用一个姿态。</p>
            <SubTitle>提示「支持某语言的 TTS 引擎都不可用」</SubTitle>
            <p>启动对应的本地引擎，或在配音弹窗里显式选择离线兜底引擎「本地音色」；如同意使用在线引擎 Edge TTS，请确认已了解相关提示后再生成。</p>
            <SubTitle>导出任务失败怎么排查</SubTitle>
            <p>导出弹窗会显示失败阶段与错误信息；常见原因是本机缺少 Remotion 所需的浏览器或 FFmpeg。修复环境后重新导出即可，之前的工作台数据不受影响。</p>
          </Section>
        </div>
      </div>
    </div>
  );
}
