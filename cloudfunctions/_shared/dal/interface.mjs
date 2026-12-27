import { ERROR_CODES, FloraError } from '../errors.mjs';

export const SUPPORTED_DRIVERS = Object.freeze(['memory', 'document', 'postgres']);
export const SUPPORTED_DOC_KINDS = Object.freeze(['classic', 'pgdoc']);

export function assertVerifiedDriverConfig(config = {}) {
  const driver = config.driver;
  if (!SUPPORTED_DRIVERS.includes(driver)) {
    throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:driver');
  }
  if (driver === 'document') {
    const docKind = config.docKind || 'classic';
    if (!SUPPORTED_DOC_KINDS.includes(docKind)) {
      throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:docKind');
    }
    if (!config.dbClient) {
      throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:dbClient');
    }
  }
  if (driver === 'postgres') {
    if (!config.pgPool) {
      throw new FloraError(ERROR_CODES.SERVICE_UNAVAILABLE, '服务配置未就绪', 'CONFIG_UNVERIFIED:pgPool');
    }
  }
}

export { normalizeIsoNow } from './time.mjs';
