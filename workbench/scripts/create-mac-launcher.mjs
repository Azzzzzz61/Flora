#!/usr/bin/env node
/**
 * 生成 macOS 原生双击启动器：Flora Studio.app
 * 使用系统原生 osacompile 生成真正的 Mach-O 应用包并嵌入 Flora 官方图标；
 * 双击后在后台静默拉起本地工作台（若已运行则直接复用），并在默认浏览器打开网页。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');

function resolveAppDir() {
  if (process.env.FLORA_LAUNCHER_DIR && process.env.FLORA_LAUNCHER_DIR.trim()) {
    return path.join(path.resolve(process.env.FLORA_LAUNCHER_DIR.trim()), 'Flora Studio.app');
  }
  try {
    fs.accessSync('/Applications', fs.constants.W_OK);
    return path.join('/Applications', 'Flora Studio.app');
  } catch {
    const userApps = path.join(os.homedir(), 'Applications');
    fs.mkdirSync(userApps, { recursive: true });
    return path.join(userApps, 'Flora Studio.app');
  }
}

const APP_DIR = resolveAppDir();
const CONTENTS_DIR = path.join(APP_DIR, 'Contents');
const RESOURCES_DIR = path.join(CONTENTS_DIR, 'Resources');
const ICON_SRC = path.join(ROOT, 'miniprogram', 'assets', 'brand', 'flora-icon.png');
const NODE_BIN = process.execPath;
const NODE_DIR = path.dirname(NODE_BIN);

function buildIcns(srcPng, outIcns) {
  if (!fs.existsSync(srcPng)) return false;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-icns-'));
  const iconset = path.join(tmp, 'AppIcon.iconset');
  fs.mkdirSync(iconset, { recursive: true });
  const sizes = [
    ['icon_16x16.png', 16],
    ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32],
    ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128],
    ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256],
    ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512],
    ['icon_512x512@2x.png', 1024],
  ];
  try {
    for (const [name, px] of sizes) {
      execFileSync('/usr/bin/sips', ['-z', String(px), String(px), srcPng, '--out', path.join(iconset, name)], {
        stdio: 'ignore',
      });
    }
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', outIcns], { stdio: 'ignore' });
    return fs.existsSync(outIcns);
  } catch {
    return false;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

fs.rmSync(APP_DIR, { recursive: true, force: true });

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flora-applet-'));
const appleScriptPath = path.join(tmpDir, 'main.applescript');
const launchShPath = path.join(RESOURCES_DIR, 'launch.sh');

const appleScript = `on run
  set scriptPath to POSIX path of (path to resource "launch.sh")
  do shell script "/bin/bash " & quoted form of scriptPath
end run
`;

try {
  fs.writeFileSync(appleScriptPath, appleScript, 'utf8');
  execFileSync('/usr/bin/osacompile', ['-o', APP_DIR, appleScriptPath], { stdio: 'inherit' });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

const launcherScript = `#!/bin/bash
set -u

export PATH="${NODE_DIR}:\${HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
PROJECT_DIR="${ROOT}"
NODE_BIN="${NODE_BIN}"
if [ ! -x "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node || true)"
fi

if [ -z "$NODE_BIN" ]; then
  /usr/bin/osascript -e 'display alert "未找到 Node.js" message "请先安装 Node.js 22+ 后再打开 Flora Studio。" as critical'
  exit 1
fi

PORT="4321"
ENV_FILE="$PROJECT_DIR/workbench/.env.local"
if [ -f "$ENV_FILE" ]; then
  CUSTOM_PORT="$(grep -E '^STUDIO_PORT=' "$ENV_FILE" | tail -n 1 | cut -d'=' -f2 | tr -cd '0-9')"
  if [ -n "$CUSTOM_PORT" ]; then
    PORT="$CUSTOM_PORT"
  fi
fi

URL="http://127.0.0.1:\${PORT}"
STATUS_URL="\${URL}/api/status"

if /usr/bin/curl -sf --max-time 1 "$STATUS_URL" >/dev/null 2>&1; then
  /usr/bin/open "$URL"
  exit 0
fi

DATA_DIR="$("$NODE_BIN" --input-type=module -e '
  import { pathToFileURL } from "node:url";
  const { loadConfig } = await import(pathToFileURL(process.argv[1]).href);
  process.stdout.write(loadConfig().dataDir);
' "$PROJECT_DIR/workbench/server/env.mjs" 2>/dev/null || true)"
if [ -z "$DATA_DIR" ]; then
  if [ -n "\${FLORA_STUDIO_DATA_DIR:-}" ]; then
    DATA_DIR="$FLORA_STUDIO_DATA_DIR"
  elif [ -n "\${FLORA_WORKBENCH_DATA_DIR:-}" ]; then
    DATA_DIR="$FLORA_WORKBENCH_DATA_DIR"
  else
    EXTERNAL_DATA_DIR="\${HOME}/Library/Application Support/Flora-Studio/data"
    LEGACY_DATA_DIR="$PROJECT_DIR/workbench/data"
    if [ -d "$EXTERNAL_DATA_DIR" ] || [ ! -d "$LEGACY_DATA_DIR" ]; then
      DATA_DIR="$EXTERNAL_DATA_DIR"
    else
      DATA_DIR="$LEGACY_DATA_DIR"
    fi
  fi
fi
mkdir -p "$DATA_DIR"
LOG_FILE="$DATA_DIR/studio.log"
PID_FILE="$DATA_DIR/studio.pid"

cd "$PROJECT_DIR" || exit 1
/usr/bin/nohup "$NODE_BIN" "$PROJECT_DIR/workbench/server/start.mjs" >>"$LOG_FILE" 2>&1 </dev/null &
SERVER_PID=$!
echo "$SERVER_PID" >"$PID_FILE"

for _ in $(seq 1 30); do
  if /usr/bin/curl -sf --max-time 1 "$STATUS_URL" >/dev/null 2>&1; then
    /usr/bin/open "$URL"
    exit 0
  fi
  sleep 0.25
done

/usr/bin/osascript -e "display alert \\"Flora Studio 启动超时\\" message \\"请检查日志：\${LOG_FILE}\\" as critical"
exit 1
`;

fs.writeFileSync(launchShPath, launcherScript, { encoding: 'utf8', mode: 0o755 });
fs.chmodSync(launchShPath, 0o755);

const hasIcon = buildIcns(ICON_SRC, path.join(RESOURCES_DIR, 'applet.icns'));

// 设为后台辅助启动器（不在 Dock 残留跳动图标）
try {
  execFileSync('/usr/bin/defaults', ['write', path.join(CONTENTS_DIR, 'Info.plist'), 'LSUIElement', '-bool', 'true']);
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', path.join(CONTENTS_DIR, 'Info.plist')]);
} catch {}

// Ad-hoc 签名并刷新 Finder 图标缓存
try {
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', APP_DIR], { stdio: 'ignore' });
  execFileSync('/usr/bin/touch', [APP_DIR], { stdio: 'ignore' });
} catch {}

console.log(`✓ 已生成 macOS 原生双击应用：${APP_DIR}`);
console.log(`  图标状态：${hasIcon ? '已嵌入 Flora 官方图标' : '默认系统图标'}`);
console.log(`  Node 路径：${NODE_BIN}`);
