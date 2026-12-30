import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, redactSecrets } from './env.mjs';

// 只读指定的云端配置，绝不将密钥写入 process.env、Studio 配置或错误信息。
export function createFeedbackClient({ env = process.env, repoRoot = REPO_ROOT, fetchImpl } = {}) {
  async function connect() {
    try {
      const { loadRepoDotEnv, resolveCloudbaseTransportConfig, createCloudbaseAdminTransport } =
        await import('../../tools/asset-pipeline/lib/cloudbase-transport.mjs');
      const envFilePath = path.join(repoRoot, '.env.cloudbase.local');
      const envVars = fs.existsSync(envFilePath) ? loadRepoDotEnv({ baseEnv: env, envFilePath }) : env;
      const cfg = resolveCloudbaseTransportConfig({ envVars });
      if (cfg.adminSecret.length < 32) return null;
      const transport = createCloudbaseAdminTransport({ envVars, fetchImpl });
      return { transport, envVars };
    } catch {
      return null;
    }
  }

  async function request(op, input) {
    const connection = await connect();
    if (!connection) return { ok: false, configured: false, reachable: false, error: '尚未配置反馈收件箱的云端凭据' };
    try {
      const { transport, envVars } = connection;
      const result = await transport.callAdmin(op, { ...input, env: transport.config.envId });
      if (result.code !== 0) {
        const error = result.code === 40401 ? '来信不存在' : result.code === 40301 ? '反馈管理鉴权失败' : '反馈请求失败';
        return { ok: false, configured: true, reachable: true, code: result.code, error };
      }
      const data = JSON.parse(redactSecrets(JSON.stringify(result.data), envVars));
      const payload = op === 'feedback.admin.list'
        ? { items: data.items, total: data.total, hasMore: data.hasMore, counts: data.counts }
        : { item: data };
      return { ok: true, configured: true, reachable: true, ...payload };
    } catch {
      return { ok: false, configured: true, reachable: false, error: '暂时无法连接反馈收件箱，请稍后再试' };
    }
  }

  return {
    async getConfigStatus() { return { configured: Boolean(await connect()) }; },
    listFeedback(query) { return request('feedback.admin.list', query); },
    updateFeedback(id, patch) { return request('feedback.admin.updateStatus', { ...patch, id }); },
  };
}
