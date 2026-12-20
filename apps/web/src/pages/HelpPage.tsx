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
  { id: 'script', label: '剧本编辑' },
  { id: 'library', label: '素材组与素材库' },
  { id: 'poses', label: '人物与姿态' },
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
            从写剧本到导出 MP4 的完整操作说明。左侧目录可跳转到对应章节，各功能页标题旁的「? 使用说明」也会直接定位到相关章节。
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
          <Section id="start" title="一、快速上手：从剧本到视频">
            <p>建议按下面顺序操作，每一步都有对应页面：</p>
            <Bullets items={[
              <>① <span className="text-ink">项目首页</span>：点「＋ 新建项目」，填名称并选项目语言（中文 / 泰语 / 英文）。新项目自动关联「默认素材组」，需要别的素材就到素材组管理里追加关联。</>,
              <>② <span className="text-ink">素材组与素材库</span>：在已关联的组里准备人物、场景、道具素材；人物名、场景名要与剧本里的名字一字不差。剧本、草稿、画布、导出只认这些组里的素材。</>,
              <>③ <span className="text-ink">剧本编辑</span>：按固定语法写台词，点「解析」检查右侧预览与错误，再点「创建动画草稿」并确认影响对比。</>,
              <>④ <span className="text-ink">动画工作台</span>：调整人物姿态、位置、时间轴，点「预览」看效果，可随时 Ctrl+S 保存。</>,
              <>⑤ 点「生成配音」选择引擎和音色，确认后按音频真实时长回写时间轴。</>,
              <>⑥ 点「导出视频」查看导出前检查，通过后启动任务，完成后在项目的 renders 目录取 MP4。</>,
            ]} />
            <Note>修改剧本或解析草稿都不会覆盖已确认的动画数据；只有在「创建动画草稿」的弹窗里确认后才会整体替换舞台数据。</Note>
          </Section>

          <Section id="script" title="二、剧本编辑：固定语法（中文 / 泰语 / 英文）">
            <SubTitle>三种指令行</SubTitle>
            <Line label="声明场景">以 <code className="text-ink"># 场景：</code> 开头，其后对白归属该场景，直到下一个场景声明。泰文写 <code className="text-ink"># ฉาก：</code>，英文写 <code className="text-ink"># Scene:</code>（大小写不敏感）。</Line>
            <Line label="声明角色">以 <code className="text-ink"># 角色：</code> 开头，泰文 <code className="text-ink"># ตัวละคร：</code>，英文 <code className="text-ink"># Characters:</code>（也支持 <code className="text-ink"># Character:</code>）。多个角色用顿号、逗号或空格分隔，名称去重去空格，每场景最多 4 人。</Line>
            <Line label="一句对白"><code className="text-ink">角色名（姿态）：台词内容</code>。括号可省略；省略姿态时继承该角色最近一次姿态，首次出现默认站着。冒号支持中英文，括号支持全角半角。</Line>
            <Code>{`# 场景：客厅
# 角色：老王、小李
老王（坐着）：你回来了？
小李（站着）：我的蛋糕呢？
老王：我不知道啊。`}</Code>
            <SubTitle>姿态怎么写</SubTitle>
            <Bullets items={[
              <>无姿态目录时可用别名：中文「站着 / 站立 / 坐着 / 坐姿」，泰文「ยืน / นั่ง」，英文「standing / sitting」。</>,
              <>素材库里给人物配置过动态姿态后，括号里可直接写姿态显示名称或姿态 ID（例如「自然站立」「crouch_observe」），也可写泰文、英文姿态名。</>,
              <>姿态名称写错会明确报错并给出可用姿态列表，不会静默回退到站立；有解析错误时不能创建动画草稿。</>,
            ]} />
            <SubTitle>操作要点</SubTitle>
            <Bullets items={[
              <>空行和首尾空格会被忽略；不要写叙述文字、动作指令、位置坐标或多人同时说话。</>,
              <>右侧预览显示解析出的场景、角色、对白与素材匹配结果；底部错误 / 警告可展开，点击错误能定位到原文行号。</>,
              <>「载入示例」可放入标准验收剧本；上传 .txt 剧本后会自动解析。</>,
              <>素材匹配按名称精确匹配：场景名 = 背景素材名，角色名 = 人物素材名。未匹配的角色会列在「待处理事项」里。</>,
            ]} />
            <Note>如果角色名和素材库里的名字不一致，该角色不会生成人物实例，但台词仍会导入，之后导出检查会提示「对白引用了不存在的人物」。先在素材组与素材库建同名人物即可解决。</Note>
          </Section>

          <Section id="library" title="三、素材组与素材库：人物 / 场景 / 道具">
            <span id="groups" className="block scroll-mt-6" />
            <SubTitle>素材组管理（V1.2.2）</SubTitle>
            <Bullets items={[
              <>所有人物、场景、道具都属于一个素材组，组有稳定 groupId；改名、排序不改变 ID，也不破坏项目引用。</>,
              <>在「素材组管理」页可新建、编辑、复制、删除、排序组，并可查看组内素材数与引用项目；复制组会同时复制组内素材为独立副本。</>,
              <>点组的「查看组内素材」进入组内素材页，页面左上角「← 返回素材组管理」或侧栏「素材组管理」都能回去；进入素材编辑器后返回会回到同一组。</>,
              <>同一个组可以被多个项目关联；在页面下方选择项目即可关联 / 解除关联。解除关联只移除引用，不删除组和素材。</>,
              <>删除组前会检查项目关联与素材引用；通过后组内素材转移到默认组，图片文件不丢失。</>,
              <>编辑被多个项目引用的共享素材前，会显示所属组、引用项目数量与名称，需确认后才进入编辑器；只想改一个项目时请复制素材到另一个组。</>,
            ]} />
            <Line label="三个页签">人物、场景、道具。卡片显示名称、分类、健康状态（完整 / 部分 / 未配置 / 文件错误）与版本；顶部可切换查看某个素材组。</Line>
            <Line label="编辑器布局">人物 / 场景 / 道具三个编辑器统一为「左侧选择、中间预览、右侧详情编辑」：左侧卡片和缩略图只负责选中或添加，右侧属性面板随选中项切换成唯一编辑入口；删除、停用、移除图片等破坏性操作都收进「更多操作」，不会在两处重复出现。点缩略图即可把该张图放到中间大图查看，被选中的槽位会高亮。</Line>
            <Line label="场景编辑器">左侧点背景缩略图或画布中的道具 / 锚点，右侧即可改名称、位置、尺寸、适配方式、图层与图片；「更换背景 / 替换图片」在右侧，删除背景 / 道具 / 锚点在各自的「更多操作」里。点左侧背景缩略图或右侧「在中间查看…原图」会切到原图视图（显示上传文件本身，不受画布缩放与适配方式影响），点「返回画布」即可继续编辑。</Line>
            <Line label="道具编辑器">左侧是主图与封面两个缩略图槽，点哪个槽中间大图就显示哪张（默认主图）；每槽只有一个「上传 / 替换」入口，删除放进槽内的「⋯」菜单；右侧是基本属性与跨场景复用（含同步新版本到过时场景）。</Line>
            <Line label="素材组与项目">项目只使用已关联素材组中的素材；剧本角色 / 场景名称匹配、姿态目录、工作台画布人物清单与导出检查都以这组关联为边界。未关联组里的素材不会出现在剧本匹配结果里，待处理事项会提示「不在项目已关联的素材组中」。项目通过稳定素材 ID + 版本引用资源，组里更新素材不会偷偷改动已有项目；项目内实例的位置、姿态、图层独立保存。</Line>
            <SubTitle>常用操作</SubTitle>
            <Bullets items={[
              <>「新增人物 / 场景 / 道具」创建素材，点卡片进入对应编辑器上传图片、改名称与分类。</>,
              <>「导入 ZIP」是两段式：先「分析」查看识别出的候选、缺失文件与映射角色，再「确认」导入；可手动调整每个文件映射的角色，也可重命名避免重名。</>,
              <>支持包内 <code className="text-ink">poses/&lt;姿态ID&gt;/</code>、<code className="text-ink">shared/</code> 目录与 <code className="text-ink">character.json</code> 配置；旧的 standing / sitting 目录仍兼容。</>,
              <>批量配嘴型整图：可在 <code className="text-ink">character.json</code> 的 <code className="text-ink">poses[].assets.mouthImages</code> 声明，或用 <code className="text-ink">poses/&lt;姿态ID&gt;/mouth_full_closed.png</code> 这类文件名（open_small / open_large 同理）；尺寸必须与主图一致，人物编辑器导出的素材包已自动包含。</>,
              <>人物编辑器里的「导出素材包」会生成含配置与真实图片的 ZIP，可再导入还原。</>,
              <>「备份与恢复」可创建数据备份、查看备份并恢复；恢复会替换项目目录并同步项目索引。</>,
              <>被项目引用的素材不能直接删除，删除保护会先列出引用位置；版本升级会生成快照，可回到固定版本。</>,
            ]} />
            <Note>图片支持 PNG / JPG / JPEG / WebP / SVG，单张最大 10 MB；上传时会检查文件头并解析宽高。SVG 需带可解析的 width / height 或 viewBox（百分比宽高按 viewBox 兜底），否则会提示无法解码；文件名支持中文、泰文、英文（泰文元音与声调符号也保留）。ZIP 内路径同样支持 Unicode。</Note>
          </Section>

          <Section id="poses" title="四、人物与姿态：完整图片 / 分层素材">
            <Line label="两种模式">完整图片模式：每个姿态上传一张完整人物图；分层模式：每个姿态由身体、眼睛、嘴巴等图层叠加。</Line>
            <SubTitle>姿态管理器</SubTitle>
            <Bullets items={[
              <>左侧姿态卡片只用来选中（顺带切换中间预览）与上下排序；顶部「+ 新增姿态」「类别管理」「默认姿态」是列表级设置，姿态数量上限 100。</>,
              <>右侧「选中姿态」是唯一编辑入口：名称、类别、锚点、主图、3 个嘴型槽都在这里；「更多操作」里是「编辑姿态信息 / 复制为新姿态 / 用其他姿态的图 / 停用姿态 / 移除图片 / 删除姿态」，删除姿态前会检查引用。</>,
              <>详情里的「嘴型图」是 3 个并排缩略槽：闭嘴 / 小张嘴 / 大张嘴各传一张完整人物图（只有嘴部不同），每槽一个「上传 / 替换」，移除在该槽的「⋯」菜单里。点击主图槽或任一嘴型缩略图，中间大图就切换成该张并显示来源标签，方便核对上传了什么；切换姿态会自动回到该姿态主图。说话时按音频包络逐帧切换，不说话自动回到闭嘴；没配变体的嘴型沿用主图。</>,
              <>嘴型图必须与主图同画布尺寸（服务端强制校验，不一致会拒绝），并共用该姿态的锚点；切换时只换图片、不改位置与大小，所以人物不会漂移、嘴也不会对歪。删主图会一并清掉该姿态的嘴型图。</>,
              <>standing / sitting 是兼容旧项目的保留姿态，不能删除（删了也会被兼容层补回）；可用「更多操作 → 停用姿态」把它们排除，再用「+ 新增姿态」建自己的姿态，名称、锚点、图片都能改。</>,
              <>分层模式下可用「姿态专属层」覆盖，也可用「人物共享层」复用；规则是姿态专属层优先于共享层。</>,
              <>「姿态锚点」用于标定点位，切换姿态时人物在画布上的逻辑位置保持稳定，不会漂移。</>,
            ]} />
            <Line label="剧本联动">在剧本括号里写姿态名称或 ID、在工作台用「姿态选择器」切换，最终都会记录为稳定的 poseId 并写入时间轴。</Line>
            <Line label="素材节点视图">「高级：旧版素材节点」是旧版兼容视图，默认完全隐藏；只有在设置页打开「显示素材管理（V1.0）」开关后才会出现，供主动排查或维护分层素材。人物里存有历史节点数据也不会把它露出来。新增姿态、改名、锚点与默认姿态都在「姿态管理」与右侧「选中姿态」里操作。</Line>
          </Section>

          <Section id="workbench" title="五、动画工作台：布局、时间轴与实例">
            <Line label="顶部工具栏">项目语言下拉、「预览」「生成配音」「导出视频」，以及撤销 / 重做 / 保存。项目名称可直接点输入框修改。</Line>
            <Line label="快捷键">Ctrl+S 保存；Ctrl+Z 撤销；Ctrl+Shift+Z 重做。在输入框里打字时 Ctrl+Z 交给浏览器撤销文字。</Line>
            <SubTitle>主要功能</SubTitle>
            <Bullets items={[
              <>左侧场景列表可切换、新增、删除场景；删除后其余场景自动前移，全局时间轴与导出顺序同步变化。</>,
              <>中间画布可拖动人物、缩放视口；右侧属性面板可改位置、大小、姿态、眼神与嘴型状态。</>,
              <>左侧「人物」页签同时列出 V1.0 分层人物与素材组与素材库导入的完整图片人物；后者可直接点「添加」或拖到画布。</>,
              <>「姿态选择器」列出该人物真实可用的姿态，不可用的会标明原因（停用 / 素材缺失）。素材库人物按稳定 poseId 切换整图，预览与导出视频一致。</>,
              <>「管理」入口在新标签页打开素材组与素材库，工作台不会卸载；项目实例的修改只影响当前项目，不改原始素材。</>,
              <>底部时间轴按帧展示对白与音频，播放预览按确定性帧状态求值（含嘴型与字幕）。</>,
            ]} />
          </Section>

          <Section id="tts" title="六、配音、语言与字幕">
            <Line label="语言">项目语言支持中文 / 泰语 / 英文，决定配音引擎与音色的默认选择；同一项目里混排台词时，服务端按文字字符构成给单句台词标注语言，不会把英文台词塞进中文引擎。</Line>
            <Line label="内置引擎">Kokoro（泰语·本地）、Windows SAPI（中文·本地）、VoxCPM2（中/泰·本地）、Edge TTS（中/泰/英·在线），以及始终可用的离线兜底「本地音色」。</Line>
            <SubTitle>生成配音</SubTitle>
            <Bullets items={[
              <>点「生成配音」先看只读的影响预览（会更新哪些对白），确认后再生成；可按角色、按语言分别指定音色与语速。</>,
              <>生成的 WAV 有真实时长与振幅包络，时间轴会按音频真实时长回写；单句可重新生成，不留下悬空引用。</>,
              <>在线引擎需要本机安装依赖并可联网；未启动的服务会给出不可用原因，可回退到离线音色验证流程。</>,
            ]} />
            <Line label="嘴型与字幕">嘴型由音频振幅包络驱动；字幕按台词文字自动判断排版语言：泰文按字素簇（不拆元音/声调）、中文按字、英文按词断行，字体与行高自动切换。</Line>
          </Section>

          <Section id="export" title="七、导出视频（MP4）">
            <SubTitle>导出前检查</SubTitle>
            <Bullets items={[
              <>阻断项：项目数据、场景与人物素材、对白、时间轴。任一项不通过就不能启动导出，并会列出具体原因。</>,
              <>提示项：配音音频缺失只警告不阻断，导出后对应片段无声音。</>,
            ]} />
            <Line label="启动任务">检查通过后创建导出任务，可查看 preparing / rendering / muxing 进度与失败原因；成品为 H.264 + AAC 的 MP4，落在项目 renders 目录。</Line>
            <Note>真实编码需要 Remotion / Chrome 与 FFmpeg 环境；入口或浏览器缺失时任务会如实标记失败，不会伪造成功。失败原因可在任务详情里查看。</Note>
          </Section>

          <Section id="settings" title="八、设置与数据位置">
            <Line label="设置页">可开关「素材管理（V1.0）」菜单，默认隐藏，打开后侧栏才会显示；同一个开关也是人物编辑器「高级：旧版素材节点」视图的唯一入口，关闭后旧版视图完全隐藏。界面显示偏好只保存在当前浏览器；运行配置信息来自当前服务。</Line>
            <Line label="磁盘数据">项目数据在 data/projects，全局素材在 data/global-assets，项目索引是 data/workbench.sqlite。备份恢复入口在素材组与素材库。</Line>
            <Line label="自动保存">工作台的项目名称与舞台布局各自防抖自动保存，也可以随时点「保存」或按 Ctrl+S。</Line>
            <Note>剧本、素材、工作台的界面与提示文案均为中文；语言设置只影响台词解析后的配音路由与字幕排版，不做界面翻译。</Note>
          </Section>

          <Section id="faq" title="九、常见问题">
            <SubTitle>剧本解析报「不支持的指令行」</SubTitle>
            <p>只认三类行：场景声明、角色声明、对白行。检查是否漏写 <code className="text-ink">#</code>、冒号是否误用、是否混入叙述文字。英文关键字也可写成 <code className="text-ink"># Scene:</code> / <code className="text-ink"># Characters:</code>。</p>
            <SubTitle>提示「角色未匹配到人物素材」</SubTitle>
            <p>素材按名称精确匹配，且只查项目已关联的素材组。先到「素材组管理」把素材所在的组关联到项目，再确认组内人物素材名称与剧本角色名完全一致（或同名新建人物），最后重新解析并创建动画草稿。</p>
            <SubTitle>导出检查提示「对白引用了不存在的人物」</SubTitle>
            <p>原因同上：未匹配的角色不生成实例但台词仍会导入。补齐同名素材后重新导入剧本草稿即可。</p>
            <SubTitle>提示「支持某语言的 TTS 引擎都不可用」</SubTitle>
            <p>启动对应的本地服务（Kokoro / VoxCPM2）或安装 Edge TTS 依赖；也可以在配音弹窗里显式选择「本地音色（离线）」兜底验证流程。</p>
            <SubTitle>泰文 / 英文文件名导入后乱码或失败</SubTitle>
            <p>请用支持 UTF-8 文件名的 ZIP 工具打包；本系统导出的素材包已正确标记 UTF-8 文件名，中泰英路径都可直接往返导入。</p>
            <SubTitle>导入素材库人物后在工作台选不到</SubTitle>
            <p>素材库人物需要在工作台加载时读取渲染目录；刚导入完请刷新或重新进入工作台，再到左侧「人物」页签查看。它也会按名称参与剧本角色匹配，剧本里写同名角色即可自动放到画布上。</p>
            <SubTitle>素材删不掉</SubTitle>
            <p>被项目或实例引用的素材受删除保护，先在引用位置解除绑定，或按弹窗提示处理引用记录。</p>
          </Section>
        </div>
      </div>
    </div>
  );
}
