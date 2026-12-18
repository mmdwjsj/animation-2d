import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // 集成测试用真实文件 IO、SQLite 与 Remotion 打包，高负载机器上 5s 默认值过紧。
    testTimeout: 15000,
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts'],
    reporters: 'default',
  },
});
