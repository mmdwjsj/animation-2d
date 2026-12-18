import { describe, expect, it } from 'vitest';
import { parseScript } from './parseScript';

/**
 * V1.2.1 泰语最小改造：剧本固定语法关键字、角色分隔与旧姿态别名的中泰双语回归。
 * 解析器仍是确定性纯逻辑模块，不调用 LLM、不做语言猜测。
 */

const ZH_SCRIPT = [
  '# 场景：客厅',
  '# 角色：老王、小李',
  '老王（坐着）：你回来了？',
  '小李（站着）：我的蛋糕呢？',
  '老王：我不知道啊。',
].join('\n');

describe('剧本语法中泰双语关键字', () => {
  it('泰文关键字、泰文角色名与泰文台词可确定性解析', () => {
    const text = [
      '# ฉาก：ห้องนั่งเล่น',
      '# ตัวละคร：สมชาย, สมหญิง',
      'สมชาย（ยืน）：สวัสดีครับ',
      'สมหญิง（นั่ง）：สวัสดีค่ะ',
      'สมชาย：ไปไหนมา',
    ].join('\n');
    const draft = parseScript(text);
    expect(draft.errors).toEqual([]);
    expect(draft.scenes).toHaveLength(1);
    expect(draft.scenes[0].name).toBe('ห้องนั่งเล่น');
    expect(draft.scenes[0].characters.map((item) => item.name)).toEqual(['สมชาย', 'สมหญิง']);
    expect(draft.scenes[0].dialogues.map((item) => item.text)).toEqual([
      'สวัสดีครับ',
      'สวัสดีค่ะ',
      'ไปไหนมา',
    ]);
    expect(draft.scenes[0].dialogues.map((item) => item.posture)).toEqual([
      'standing',
      'sitting',
      'standing',
    ]);
    expect(draft.scenes[0].dialogues.map((item) => item.poseId)).toEqual([
      'standing',
      'sitting',
      'standing',
    ]);
    expect(draft.scenes[0].characters[0].initialPosture).toBe('standing');
  });

  it('中泰关键字可混用，空白分隔角色名按泰语列举习惯生效', () => {
    const text = [
      '# 场景：客厅',
      '# ตัวละคร：老王 สมหญิง',
      '老王（ยืน）：你好',
      'สมหญิง（坐着）：สวัสดี',
    ].join('\n');
    const draft = parseScript(text);
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].characters.map((item) => item.name)).toEqual(['老王', 'สมหญิง']);
    expect(draft.scenes[0].dialogues.map((item) => item.posture)).toEqual(['standing', 'sitting']);
    expect(draft.scenes[0].dialogues.map((item) => item.poseId)).toEqual(['standing', 'sitting']);
  });

  it('中文剧本行为零回归', () => {
    const draft = parseScript(ZH_SCRIPT);
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].name).toBe('客厅');
    expect(draft.scenes[0].characters.map((item) => item.name)).toEqual(['老王', '小李']);
    expect(draft.scenes[0].dialogues.map((item) => item.posture)).toEqual([
      'sitting',
      'standing',
      'sitting',
    ]);
  });

  it('未知泰文姿态明确报错，提示同时给出泰文别名，不静默回退', () => {
    const text = ['# ฉาก：ห้อง', '# ตัวละคร：สมชาย', 'สมชาย（กระโดด）：สวัสดี'].join('\n');
    const draft = parseScript(text);
    expect(draft.errors).toHaveLength(1);
    expect(draft.errors[0].type).toBe('posture');
    expect(draft.errors[0].message).toContain('ยืน');
    // 草稿保留该对白供用户查看，但不写入悬空 poseId；解析错误会阻断导入。
    expect(draft.scenes[0].dialogues).toHaveLength(1);
    expect(draft.scenes[0].dialogues[0].poseId).toBeUndefined();
  });
});
