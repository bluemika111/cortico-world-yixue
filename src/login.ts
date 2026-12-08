/**
 * 自动登录：拉起一个独立的 Edge/Chrome 窗口（远程调试端口 + 专用 profile），
 * 用户在窗口里扫码或输入账号完成登录后，从调试协议里读出目标站点的 Cookie。
 * Cookie 只写进账号存储，不进日志。雨课堂与学习通共用这一套。
 */
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

export interface LoginTarget {
  /** profile 目录名与回调里的键，如服务器 key 或 'chaoxing'。 */
  key: string;
  /** 打开的登录页。 */
  url: string;
  /** 收集哪些域名下的 Cookie（后缀匹配）。 */
  cookieDomains: string[];
  /** Cookie 里出现这个名字就算登录成功。 */
  sessionCookie: string;
  /** 日志与文案用的名字。 */
  label: string;
  /** 窗口里给用户的提示。 */
  hint?: string;
}

const LOGIN_TIMEOUT_MS = 5 * 60_000;
const POLL_MS = 700;
const CDP_START_TIMEOUT_MS = 30_000;

export type LoginPhase = 'idle' | 'waiting' | 'done' | 'failed';

export interface LoginSnapshot {
  state: LoginPhase;
  message?: string;
}

interface WsLike {
  addEventListener(type: string, callback: (event: { data?: unknown }) => void): void;
  send(data: string): void;
  close(): void;
}

interface CdpResponse {
  id?: number;
  result?: { cookies?: CookieRow[]; webSocketDebuggerUrl?: string };
  error?: { message?: string };
}

interface CookieRow {
  name: string;
  value: string;
  domain: string;
  path?: string;
}

interface ActiveLogin extends LoginSnapshot {
  target: LoginTarget;
  child?: ChildProcess;
  cdp?: Cdp;
  stopped?: boolean;
  profileDir?: string;
  timer?: NodeJS.Timeout;
}

export interface BrowserLoginOptions {
  /** 登录窗口的专用 profile 放在它下面。 */
  dataDir: string;
  onCookie: (serverKey: string, cookie: string) => void;
  log?: { warn(message: string, meta?: Record<string, unknown>): void };
}

/** 极简 CDP 客户端：只用到 Browser.close 与 Storage.getCookies。 */
class Cdp {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: CdpResponse) => void; reject: (error: Error) => void }>();

  private constructor(private readonly ws: WsLike) {
    ws.addEventListener('message', (event) => {
      let message: CdpResponse;
      try {
        message = JSON.parse(String(event.data ?? '')) as CdpResponse;
      } catch {
        return;
      }
      const id = message.id;
      if (typeof id !== 'number') return;
      const waiter = this.pending.get(id);
      if (!waiter) return;
      this.pending.delete(id);
      if (message.error) waiter.reject(new Error(message.error.message ?? 'CDP 调用失败'));
      else waiter.resolve(message);
    });
  }

  static async connect(url: string): Promise<Cdp> {
    const WebSocketCtor = (globalThis as { WebSocket?: new (url: string) => WsLike }).WebSocket;
    if (!WebSocketCtor) throw new Error('当前 Node 没有 WebSocket，无法连接浏览器调试端口');
    const ws = new WebSocketCtor(url);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接浏览器调试端口超时')), 8_000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('连接浏览器调试端口失败'));
      });
    });
    return new Cdp(ws);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<CdpResponse> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 超时`));
      }, 10_000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // 已经断开就算了。
    }
  }
}

export class BrowserLogin {
  private readonly active = new Map<string, ActiveLogin>();

  constructor(private readonly opts: BrowserLoginOptions) {}

  status(serverKey: string): LoginSnapshot {
    const entry = this.active.get(serverKey);
    return entry ? { state: entry.state, ...(entry.message ? { message: entry.message } : {}) } : { state: 'idle' };
  }

  start(target: LoginTarget): LoginSnapshot {
    const current = this.active.get(target.key);
    if (current?.state === 'waiting') return this.status(target.key);
    const entry: ActiveLogin = { target, state: 'waiting', message: '正在打开登录窗口…' };
    this.active.set(target.key, entry);
    void this.run(target, entry).catch((error: unknown) => this.fail(entry, error));
    return this.status(target.key);
  }

  stop(serverKey: string): void {
    const entry = this.active.get(serverKey);
    if (!entry) return;
    entry.stopped = true;
    entry.state = 'idle';
    entry.message = undefined;
    void this.closeBrowser(entry);
  }

  stopAll(): void {
    for (const key of this.active.keys()) this.stop(key);
  }

  /** 退出登录时连同专用 profile 一起删掉，下次登录需要重新扫码。 */
  clearProfile(serverKey: string): void {
    this.stop(serverKey);
    removeDirWithRetry(join(this.opts.dataDir, 'login-profiles', serverKey), this.opts.log);
  }

  private fail(entry: ActiveLogin, error: unknown): void {
    entry.state = 'failed';
    entry.message = error instanceof Error ? error.message : String(error);
    this.opts.log?.warn(`${entry.target.label}登录窗口失败`, { error: entry.message });
    void this.closeBrowser(entry);
  }

  private async run(target: LoginTarget, entry: ActiveLogin): Promise<void> {
    const browser = findBrowser();
    if (!browser) {
      throw new Error('没有找到 Edge 或 Chrome；可以用环境变量 YIXUE_BROWSER 指定浏览器程序。');
    }
    const port = await freePort();
    const profileDir = join(this.opts.dataDir, 'login-profiles', target.key);
    // 退出登录留下的延迟删除还排着队的话必须取消，否则会把刚要起来的窗口连 profile 一起删掉。
    cancelPendingRemoval(profileDir);
    // 同一个专用 profile 还开着旧窗口时，新启动的 Edge 会并进旧实例、调试端口永远不开。
    killProfileBrowsers(profileDir);
    await sleep(250);
    mkdirSync(profileDir, { recursive: true });

    const child = spawn(
      browser,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-sync',
        '--window-size=1000,760',
        '--app=' + target.url,
      ],
      { stdio: 'ignore', windowsHide: false },
    );
    entry.child = child;
    entry.profileDir = profileDir;
    // Edge 的启动进程常常把请求转交给新进程后自己退出（exit 0），窗口其实还活着；
    // 所以不拿子进程退出判窗口关闭，一律以调试端口为准。

    const wsUrl = await waitForDebugger(port, entry).catch(() => null);
    if (!wsUrl) {
      throw new Error('登录窗口的调试端口没有就绪；请关掉这个窗口后再点一次登录。');
    }
    const cdp = await Cdp.connect(wsUrl);
    entry.cdp = cdp;
    entry.message = target.hint ?? '请在窗口里完成登录；登录成功后会自动保存。';

    const started = Date.now();
    let misses = 0;
    while (!entry.stopped) {
      if (entry.state !== 'waiting') return;
      if (Date.now() - started > LOGIN_TIMEOUT_MS) throw new Error('登录窗口等待超时（5 分钟）。');
      await sleep(POLL_MS);
      const response = await cdp.send('Storage.getCookies', {}).catch(() => null);
      if (!response) {
        // 调试连接断开：窗口大概被关了。Cookie 可能已经落盘，补读一次。
        misses += 1;
        if (misses < 2) continue;
        entry.cdp = undefined;
        cdp.close();
        await this.captureFromProfile(target, entry, profileDir);
        return;
      }
      misses = 0;
      const cookie = cookieHeader(response.result?.cookies ?? [], target.cookieDomains);
      if (cookie && hasCookie(cookie, target.sessionCookie)) {
        this.opts.onCookie(target.key, cookie);
        entry.state = 'done';
        entry.message = '已登录，Cookie 已保存。';
        await this.closeBrowser(entry);
        return;
      }
    }
  }

  /**
   * 窗口已经关了，但 Cookie 已落盘在专用 profile 里：用无头模式再开一次同 profile 读出来。
   * 这样「扫完码顺手关窗」也能登录成功。
   */
  private async captureFromProfile(target: LoginTarget, entry: ActiveLogin, profileDir: string): Promise<void> {
    const browser = findBrowser();
    if (!browser) throw new Error('没有找到 Edge 或 Chrome；可以用环境变量 YIXUE_BROWSER 指定浏览器程序。');
    const port = await freePort();
    cancelPendingRemoval(profileDir);
    killProfileBrowsers(profileDir);
    await sleep(250);
    const child = spawn(
      browser,
      [
        '--headless=new',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-sync',
        'about:blank',
      ],
      { stdio: 'ignore', windowsHide: true },
    );
    let cdp: Cdp | undefined;
    try {
      const wsUrl = await waitForDebugger(port, entry);
      cdp = await Cdp.connect(wsUrl);
      const response = await cdp.send('Storage.getCookies', {}).catch(() => null);
      const cookie = cookieHeader(response?.result?.cookies ?? [], target.cookieDomains);
      if (!cookie || !hasCookie(cookie, target.sessionCookie)) {
        throw new Error('登录窗口已经关了，没读到登录态；请重新点登录，看到「已登录」提示再关窗口。');
      }
      this.opts.onCookie(target.key, cookie);
      entry.state = 'done';
      entry.message = '已登录，Cookie 已保存。';
    } finally {
      if (cdp) {
        await cdp.send('Browser.close', {}).catch(() => null);
        cdp.close();
      }
      if (child.exitCode === null) {
        child.kill();
        if (child.pid) setTimeout(() => execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {}), 1500).unref?.();
      }
    }
  }

  private async closeBrowser(entry: ActiveLogin): Promise<void> {
    if (entry.timer) clearTimeout(entry.timer);
    const cdp = entry.cdp;
    entry.cdp = undefined;
    if (cdp) {
      await cdp.send('Browser.close', {}).catch(() => null);
      cdp.close();
    }
    const child = entry.child;
    entry.child = undefined;
    if (child && child.exitCode === null) {
      const pid = child.pid;
      child.kill();
      if (pid) {
        // Edge 是多进程的，父进程退了子进程可能还在；按进程树收一次。
        setTimeout(() => {
          execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => {});
        }, 1500).unref?.();
      }
    }
    // 启动进程可能早就转交退出了，真正的浏览器窗口不一定是我们的子进程；
    // 没有 CDP 可关的时候，按 profile 把剩下的窗口收掉。
    if (!cdp && entry.profileDir) killProfileBrowsers(entry.profileDir);
  }
}

function cookieHeader(cookies: CookieRow[], domains: string[]): string {
  const parts: string[] = [];
  for (const cookie of cookies) {
    const domain = (cookie.domain ?? '').replace(/^\./, '');
    if (!domains.some((suffix) => domain === suffix || domain.endsWith(`.${suffix}`))) continue;
    if (!cookie.name || typeof cookie.value !== 'string') continue;
    parts.push(`${cookie.name}=${cookie.value}`);
  }
  return parts.join('; ');
}

function hasCookie(header: string, name: string): boolean {
  return new RegExp(`(?:^|;\\s*)${name}=`).test(header);
}

/**
 * 关掉仍在使用这个专用 profile 的浏览器进程。
 * Edge/Chrome 发现同 profile 已有实例时会把新进程并进去，忽略 --remote-debugging-port，
 * 登录窗口就会变成「已经登录的旧窗口」而读不到调试端口。
 */
function killProfileBrowsers(profileDir: string): void {
  if (process.platform !== 'win32') return;
  // Chromium 的进程命令行里是反斜杠路径；照它统一一下再匹配。
  const escaped = profileDir.replace(/\//g, '\\').replace(/'/g, "''");
  const script =
    `Get-CimInstance Win32_Process -Filter "Name='msedge.exe' or Name='chrome.exe'" | ` +
    `Where-Object { $_.CommandLine.Replace('/','\\') -like '*${escaped}*' } | ` +
    `ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: 'ignore',
      timeout: 20_000,
      windowsHide: true,
    });
  } catch {
    // 清理失败就交给调试端口超时去兜底。
  }
}

function findBrowser(): string | null {
  const candidates = [
    process.env.YIXUE_BROWSER,
    process.env.YUKETANG_BROWSER,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].filter((value): value is string => !!value);
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('没有拿到空闲端口'))));
    });
  });
}

async function waitForDebugger(port: number, entry: ActiveLogin): Promise<string> {
  const started = Date.now();
  const url = `http://127.0.0.1:${port}/json/version`;
  while (Date.now() - started < CDP_START_TIMEOUT_MS) {
    if (entry.stopped) throw new Error('登录已取消');
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.ok) {
        const body = (await response.json()) as { webSocketDebuggerUrl?: string };
        if (body.webSocketDebuggerUrl) return body.webSocketDebuggerUrl;
      }
    } catch {
      // 浏览器还没起来，继续等。
    }
    await sleep(500);
  }
  throw new Error('浏览器调试端口没有就绪；可能已有同 profile 的窗口开着，或 Edge 被策略禁用。');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/** 浏览器刚关时文件可能还被占着，隔一会儿再试几次。 */
/** 还没删成功的 profile 目录：重新登录前要取消，免得把新窗口的 profile 删掉。 */
const pendingRemovals = new Map<string, NodeJS.Timeout>();

function cancelPendingRemoval(dir: string): void {
  const timer = pendingRemovals.get(dir);
  if (!timer) return;
  clearTimeout(timer);
  pendingRemovals.delete(dir);
}

function removeDirWithRetry(
  dir: string,
  log?: { warn(message: string, meta?: Record<string, unknown>): void },
  attempts = 4,
): void {
  cancelPendingRemoval(dir);
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    if (attempts <= 1) {
      log?.warn('清理登录 profile 失败', { error: String(error) });
      return;
    }
    const timer = setTimeout(() => {
      pendingRemovals.delete(dir);
      removeDirWithRetry(dir, log, attempts - 1);
    }, 800);
    pendingRemovals.set(dir, timer);
    timer.unref?.();
  }
}
