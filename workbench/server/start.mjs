import { pathToFileURL } from 'node:url';
import { getPublicStatus, loadConfig } from './env.mjs';
import { startServer } from './index.mjs';

export async function main() {
  const config = loadConfig();
  const app = await startServer({ config });
  const status = getPublicStatus(app.config);
  // 仅打印可公开状态，绝不输出 API Key / Base URL
  process.stdout.write(
    `Flora Studio Workbench 已启动：${app.url}\n` +
      `模式：${status.mode} · 识花：${status.visionProvider} (${status.visionModel}) · 出图：${status.imageProvider} (${status.imageModel})\n` +
      `数据目录：${app.dataDir}\n` +
      `导出目录：${app.distDir}\n`,
  );
  const shutdown = async () => {
    try {
      await app.close();
    } finally {
      process.exit(0);
    }
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return app;
}

const isDirectRun =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectRun) {
  main().catch((error) => {
    process.stderr.write(`Flora Studio 启动失败：${error.message}\n`);
    process.exit(1);
  });
}
