/** 雨课堂的各个部署。接口族相同，但版本、租户配置与数据字段不保证一致。 */
export interface YuketangServer {
  key: string;
  name: string;
  host: string;
  color: string;
  /** 没有验证过的部署：抓取按通用结构解析，不保证准确性。 */
  generic: boolean;
}

export const SERVERS: readonly YuketangServer[] = [
  { key: 'rain', name: '雨课堂', host: 'www.yuketang.cn', color: '#2F7CF6', generic: false },
  { key: 'hetang', name: '荷塘雨课堂', host: 'hetang.yuketang.cn', color: '#8B5CF6', generic: true },
  { key: 'changjiang', name: '长江雨课堂', host: 'changjiang.yuketang.cn', color: '#E5484D', generic: false },
  { key: 'huanghe', name: '黄河雨课堂', host: 'huanghe.yuketang.cn', color: '#F5A524', generic: true },
];

export const DEFAULT_SERVER_KEY = 'changjiang';

export function findServer(key: string): YuketangServer | null {
  return SERVERS.find((server) => server.key === key) ?? null;
}

export function baseUrlOf(server: YuketangServer): string {
  return `https://${server.host}`;
}

export function loginUrlOf(server: YuketangServer): string {
  return `${baseUrlOf(server)}/v2/web/index`;
}
