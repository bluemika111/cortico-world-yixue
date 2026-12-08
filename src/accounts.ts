/** 多服务器登录态：`accounts.json` 按服务器键存 Cookie。 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ACCOUNTS_FILE = 'accounts.json';

export interface AccountRecord {
  cookie: string;
  savedAt: number;
}

interface AccountsFile {
  version: 1;
  accounts: Record<string, AccountRecord>;
  /** 部署 `.env` 里的旧 Cookie 是否已经导入过；导入过一次就不再读环境变量。 */
  legacyImported?: boolean;
}

export class AccountStore {
  private state: AccountsFile = { version: 1, accounts: {}, legacyImported: false };
  private loaded = false;

  constructor(
    private readonly dir: string,
    private readonly log?: { warn(message: string, meta?: Record<string, unknown>): void },
    private readonly fileName: string = ACCOUNTS_FILE,
  ) {}

  private file(): string {
    return join(this.dir, this.fileName);
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    const file = this.file();
    if (!existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<AccountsFile>;
      if (raw && typeof raw === 'object' && raw.accounts && typeof raw.accounts === 'object') {
        const accounts: Record<string, AccountRecord> = {};
        for (const [key, value] of Object.entries(raw.accounts)) {
          if (value && typeof value === 'object' && typeof value.cookie === 'string' && value.cookie.trim()) {
            accounts[key] = { cookie: value.cookie.trim(), savedAt: Number(value.savedAt) || 0 };
          }
        }
        this.state = { version: 1, accounts, legacyImported: raw.legacyImported === true };
      }
    } catch (error) {
      this.log?.warn('读取雨课堂账号文件失败，按空处理', { error: String(error) });
    }
  }

  private save(): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      const file = this.file();
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
      renameSync(tmp, file);
    } catch (error) {
      this.log?.warn('写入雨课堂账号文件失败', { error: String(error) });
    }
  }

  list(): Record<string, AccountRecord> {
    this.load();
    return { ...this.state.accounts };
  }

  get(key: string): AccountRecord | null {
    this.load();
    return this.state.accounts[key] ?? null;
  }

  set(key: string, cookie: string): void {
    this.load();
    const trimmed = cookie.trim();
    if (!trimmed) return;
    this.state.accounts[key] = { cookie: trimmed, savedAt: Date.now() };
    this.save();
  }

  remove(key: string): void {
    this.load();
    if (!(key in this.state.accounts)) return;
    delete this.state.accounts[key];
    this.save();
  }

  legacyAlreadyImported(): boolean {
    this.load();
    return this.state.legacyImported === true;
  }

  /** 把部署 `.env` 里的旧 Cookie 导入一次；之后退出登录不会被它重新带回登录态。 */
  importLegacyCookie(cookie: string): void {
    this.load();
    if (this.state.legacyImported === true) return;
    this.state.legacyImported = true;
    const trimmed = cookie.trim();
    if (trimmed && !this.state.accounts.changjiang) {
      this.state.accounts.changjiang = { cookie: trimmed, savedAt: Date.now() };
    }
    this.save();
  }
}
