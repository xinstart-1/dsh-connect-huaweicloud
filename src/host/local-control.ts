/**
 * OfficeAce 本机控制面的只读 HTTPS 请求。
 *
 * 控制面只监听回环且使用客户端自签证书；集中在这里保证额度、倍率与模型目录的
 * 连接边界一致，调用失败一律退化为 undefined，不能影响模型路由。
 * @module dsh-connect-huaweicloud/host/local-control
 */

import { request } from 'node:https';
import { SESSION_COOKIE_NAME } from '../constants.ts';

const REQUEST_TIMEOUT_MS = 5_000;

/**
 * 发一次本机控制面请求；非 2xx、超时或无效 JSON 都不向上抛出。
 *
 * @param port - 控制面端口（`LOCAL_CONTROL_PORTS` 里逐个试）。
 * @param path - 请求路径，如 `/api/subscription/model-token-rates`。
 * @param cookieValue - `session.cookie` 解出来的会话值。
 * @param options - 可选方法与请求体（目录查询是 POST）。
 * @returns 解析后的 JSON；任何失败都返回 `undefined`。
 */
export function requestLocalJson(
  port: number,
  path: string,
  cookieValue: string,
  options: { method?: 'GET' | 'POST'; body?: unknown } = {},
): Promise<unknown> {
  const method = options.method ?? 'GET';
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Cookie: SESSION_COOKIE_NAME + '=' + cookieValue,
  };
  if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = String(Buffer.byteLength(payload));
  }
  return new Promise((resolve) => {
    const req = request(
      { host: '127.0.0.1', port, path, method, headers, rejectUnauthorized: false, timeout: REQUEST_TIMEOUT_MS },
      (res) => {
        const status = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          if (status < 200 || status >= 300) return resolve(undefined);
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            resolve(undefined);
          }
        });
        res.on('error', () => resolve(undefined));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(undefined);
    });
    req.on('error', () => resolve(undefined));
    req.end(payload);
  });
}

/** 发一次本机控制面 GET。 */
export function getLocalJson(port: number, path: string, cookieValue: string): Promise<unknown> {
  return requestLocalJson(port, path, cookieValue);
}