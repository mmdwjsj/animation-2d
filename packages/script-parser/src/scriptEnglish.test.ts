import { describe, expect, it } from 'vitest';
import { parseScript } from './parseScript';

/**
 * 三语剧本语法回归：英文关键字、角色分隔与姿态别名。
 * 解析器仍是确定性纯逻辑模块，不调用 LLM、不做语言猜测。
 */

const EN_SCRIPT = [
  '# Scene: Living Room',
  '# Characters: Alice, Bob',
  'Alice (sitting): You came back?',
  'Bob (standing): Where is my cake?',
  'Alice: I have no idea.',
].join('\n');

describe('剧本语法中/泰/英三语关键字', () => {
  it('英文关键字、英文角色名与英文台词可确定性解析', () => {
    const draft = parseScript(EN_SCRIPT);
    expect(draft.errors).toEqual([]);
    expect(draft.scenes).toHaveLength(1);
    expect(draft.scenes[0].name).toBe('Living Room');
    expect(draft.scenes[0].characters.map((item) => item.name)).toEqual(['Alice', 'Bob']);
    expect(draft.scenes[0].dialogues.map((item) => item.text)).toEqual([
      'You came back?',
      'Where is my cake?',
      'I have no idea.',
    ]);
    expect(draft.scenes[0].dialogues.map((item) => item.posture)).toEqual([
      'sitting',
      'standing',
      'sitting',
    ]);
    expect(draft.scenes[0].dialogues.map((item) => item.poseId)).toEqual([
      'sitting',
      'standing',
      'sitting',
    ]);
    expect(draft.scenes[0].characters[0].initialPosture).toBe('sitting');
  });

  it('英文关键字忽略大小写，Character 单数写法同样合法', () => {
    const draft = parseScript(
      ['# SCENE: Office', '# character: Alice Bob', 'Alice: Hi', 'Bob: Hello'].join('\n'),
    );
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].name).toBe('Office');
    expect(draft.scenes[0].characters.map((item) => item.name)).toEqual(['Alice', 'Bob']);
  });

  it('中/泰/英三套语法可混用，姿态别名也可跨语言', () => {
    const draft = parseScript(
      [
        '# 场景：客厅',
        '# Characters: Alice, สมชาย',
        'Alice (ยืน): Hello there',
        'สมชาย（sitting）：สวัสดีครับ',
      ].join('\n'),
    );
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].characters.map((item) => item.name)).toEqual(['Alice', 'สมชาย']);
    expect(draft.scenes[0].dialogues.map((item) => item.poseId)).toEqual(['standing', 'sitting']);
  });

  it('英文姿态别名忽略大小写', () => {
    const draft = parseScript(
      ['# Scene: Room', '# Characters: Alice', 'Alice (Sitting): Hi', 'Alice (STANDING): Bye'].join('\n'),
    );
    expect(draft.errors).toEqual([]);
    expect(draft.scenes[0].dialogues.map((item) => item.poseId)).toEqual(['sitting', 'standing']);
  });

  it('未知英文姿态明确报错，提示给出英文别名，不静默回退', () => {
    const draft = parseScript(
      ['# Scene: Room', '# Characters: Alice', 'Alice (jumping): Hello'].join('\n'),
    );
    expect(draft.errors).toHaveLength(1);
    expect(draft.errors[0].type).toBe('posture');
    expect(draft.errors[0].message).toContain('standing');
    expect(draft.scenes[0].dialogues).toHaveLength(1);
    expect(draft.scenes[0].dialogues[0].poseId).toBeUndefined();
  });
});
