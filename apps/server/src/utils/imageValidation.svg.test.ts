import { describe, expect, it } from 'vitest';
import { validateImage } from './imageValidation';

function svg(content: string): Buffer {
  return Buffer.from(content, 'utf8');
}

describe('validateImage · SVG 上传', () => {
  it('从 width / height 解析尺寸，返回 svg 扩展名与 mime', () => {
    expect(validateImage(svg('<svg xmlns="http://www.w3.org/2000/svg" width="360" height="600"/>'), 'bg.svg'))
      .toMatchObject({ extension: 'svg', mime: 'image/svg+xml', width: 360, height: 600 });
    expect(validateImage(svg('<svg width="1080px" height="1920px"/>'), 'bg.svg'))
      .toMatchObject({ width: 1080, height: 1920 });
  });

  it('只有 viewBox 时按其宽高解析，百分比宽高交给 viewBox 兜底', () => {
    expect(validateImage(svg('<svg viewBox="0 0 320 180"/>'), 'sofa.svg'))
      .toMatchObject({ width: 320, height: 180 });
    expect(validateImage(svg('<svg width="100%" height="100%" viewBox="10 20 400.5 200.5"/>'), 'sofa.svg'))
      .toMatchObject({ width: 401, height: 201 });
  });

  it('兼容 XML 声明、注释、DOCTYPE、BOM 与单引号属性', () => {
    const content = '\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n<!-- 背景 -->\n<!DOCTYPE svg>\n<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'200\' height=\'100\'><rect width="10" height="10"/></svg>';
    expect(validateImage(svg(content), 'bg.svg')).toMatchObject({ width: 200, height: 100 });
  });

  it('物理单位按 96dpi 折算', () => {
    expect(validateImage(svg('<svg width="72pt" height="2in"/>'), 'bg.svg'))
      .toMatchObject({ width: 96, height: 192 });
  });

  it('无法解析宽高时明确报错，不猜测尺寸', () => {
    expect(() => validateImage(svg('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'bg.svg'))
      .toThrow(/缺少可解析的宽高/);
    expect(() => validateImage(svg('<svg width="100%" height="100%"/>'), 'bg.svg'))
      .toThrow(/缺少可解析的宽高/);
  });

  it('伪装成 svg 的非图片内容按不支持格式拒绝', () => {
    expect(() => validateImage(Buffer.from('hello world'), 'bg.svg')).toThrow(/不支持的图片格式/);
    expect(() => validateImage(svg('<html><body/></html>'), 'bg.svg')).toThrow(/不支持的图片格式/);
  });

  it('扩展名必须与真实格式一致，文件名与大小限制同样生效', () => {
    expect(() => validateImage(svg('<svg width="10" height="10"/>'), 'bg.png'))
      .toThrow(/扩展名与图片实际格式不符/);
    expect(() => validateImage(svg('<svg width="10" height="10"/>'), '../evil.svg'))
      .toThrow(/文件名不合法/);
    expect(() => validateImage(Buffer.alloc(11 * 1024 * 1024, 0x20), 'big.svg'))
      .toThrow(/超过大小限制/);
  });
});
