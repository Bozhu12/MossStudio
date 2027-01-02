---
status: current
last-verified: 2027-01-01
code: apps/desktop/src/main/services/account/, apps/desktop/src/shared/account.ts, apps/desktop/src/main/ipc.ts, apps/desktop/src/renderer/src/pages/Login.tsx, apps/desktop/src/renderer/src/pages/Admin.tsx, apps/desktop/src/renderer/src/App.tsx, apps/desktop/src/renderer/src/pages/settings/AccountSection.tsx, apps/desktop/src/renderer/src/components/shell/Rail.tsx, apps/desktop/src/renderer/src/web/main.tsx
---

# Accounts (账号)

Accounts are local to one machine: the account system keeps users, the login session, the admin's allowed-email list and the system config in a single SQLite database under the data root, signs people in with an emailed verification code, and gives every activated account its own project. The machine's owner is the default administrator, can enter without logging in, and manages users, allowed emails, config and guide content on the 管理 page. No Feishu, cloud database or central service is involved.

**First install:** a fresh data root opens on the Login page. Enter with an emailed verification code, or press 本机使用（免登录） to enter the creation page directly as the local owner. The old onboarding guide and its forced first-run wizard are gone; no guide block shows on Login by default, while email-code login and 本机使用（免登录） remain real, working ways in.

## Where the data lives

| Thing | Location |
| --- | --- |
| Account database | `<data root>/account/account.db`, opened through Node's built-in `node:sqlite` (`DatabaseSync`); tables `account_meta` (including `schema.version`), `users`, `allowed_users`, `config`, `guide` |
| Guide images | `<data root>/account/guide/` (PNG, JPG or WEBP, at most 10 MB each) |
| User projects | `<data root>/projects/<projectId>/` |

`<data root>` is the app data folder, the one that holds `settings.json` (`paths.root()` in `apps/desktop/src/main/lib/paths.ts`). The database is created on first use and seeded: `account_meta.owner = 1` makes the person who runs this install the owner, and the `config` table starts with QQ Mail SMTP defaults whose values are placeholders (待填写). Schema changes are versioned through `account_meta['schema.version']` (`migrate()` in `db.ts`): version 1 is the original four tables, version 2 adds `allowed_users`; opening an older database upgrades it in place and keeps every existing row.

## Login with a verification code

1. On 登录 the person types an email and presses 发送验证码. Main checks the mail configuration first: when the sender is not configured, the page shows a Chinese message naming what to fill in under 管理 › 系统配置 instead of sending anything. Administrators see those missing keys and a 去配置 shortcut; ordinary users only see 登录暂不可用，请联系管理员. The login screen also shows the latest enabled guide record read-only (title, image and description, from `account:guide`) when one is enabled; the seeded guide starts disabled, so a fresh login screen has no guide block.
2. Main mails a one-time numeric code (default 6 digits, valid 10 minutes; `code.length` 4–8 and `code.ttlMinutes` 1–120 in config). Codes are held in main-process memory only, allow a limited number of wrong guesses, and re-sending has a cooldown.
3. The person types the code and presses 登录. On success the account becomes `active`, records this machine's code, and opens its own project. The project id is derived from the email (`user-<local part>-<hash>`), so the same email always gets the same project on this machine; signing in from another machine re-binds the account to that machine.

The session is stored in the `account_meta` table and re-checked at startup (`account:status`); a machine-code mismatch or an inactive/disabled account clears it. The `account:logout` channel clears it too, and 设置 › 账号 (also reachable from the Rail 账号 entry) shows the current email or 本机使用（免登录） with a 退出登录 button that returns to the login page. Feishu is not involved anywhere.

## 本机使用（免登录） and the administrator

The owner is the administrator by default. The login page offers the owner 本机使用（免登录）, which enters the app under the fixed `owner-local` project without any mail configuration, and 本机管理设置, which opens 管理 without logging in. Administrator rights come from the local no-login session, the unauthenticated owner-machine entry, or a signed-in email in the `admin.emails` config (comma-separated); a signed-in ordinary email on the owner machine is not an administrator. Only administrators can use the 管理 page (`/admin`).

The 管理 page has two tabs (用户, 系统配置), plus a default-collapsed guide restore section at the bottom of 系统配置:

- 用户 lists every account that has signed in on this machine: status (待验证/已激活/禁用), project, usage (image count and bytes of the project's assets folder) and activation or last-login times. It never shows image content. Each row can be 停用 or 启用 (`admin:user-status`): a disabled account is refused at code request and code login, and its active session is cleared by `account:status`. An administrator cannot disable the account they are currently signed in with.
- 用户 › 授权邮箱 maintains the email allowlist stored in `allowed_users` (`admin:allowed`, `admin:allowed-add`, `admin:allowed-update`, `admin:allowed-delete`). An administrator can add one email or paste many separated by newlines, commas, semicolons or spaces, edit a note, pause or enable an entry, and delete one. Each row shows 已授权 or 已停用, plus 已登录过 when that email has completed a login on this machine.
- 系统配置 edits the key-value config: `smtp.host`, `smtp.port`, `smtp.secure`, `smtp.user`, `smtp.pass`, `smtp.from`, `code.ttlMinutes`, `code.length`, `admin.emails`. Sensitive keys are masked in the editor; saving one empty keeps the old value and says 留空，保持原值. Changes take effect on the next operation that reads config.
- 系统配置 › bottom **引导内容**: collapsed by default; its records are loaded together with 系统配置 when the page opens (`admin:config` and `admin:guide`), and expanding 展开引导内容 shows where the administrator can edit the guide records (title, description, enabled) and upload or replace their picture (PNG, JPG, WEBP, at most 10 MB). Its heading shows the real state: 引导内容（已停用） when no record is enabled, or 引导内容（已启用 N 条） after one is enabled and saved. The database seeds one default record, 登录与首次出片引导, with `enabled = 0`; schema version 3 also turns off an untouched default seed left enabled by an older build, requiring both `created_at = updated_at` **and** the default title/description (and no replaced picture), so an edited record whose timestamp happens to match still keeps its value. The login page displays the latest enabled record again once one is enabled and saved, so restoring the guide is: 管理 › 系统配置 › 展开引导内容 → 启用 → 保存. Directly setting `UPDATE guide SET enabled = 1 WHERE id = 'guide-default'` in `account.db` works as well. With no enabled record (the default) the login page has no guide block.

## The allowed-email list (授权邮箱)

The allowlist is the gate in front of email-code login (`decideAllowedAccess` in `shared/account.ts`, enforced by `AccountService.assertAllowed`):

- **Empty list: no restriction.** When `allowed_users` has no rows, every email can request a code and log in, exactly as before.
- **Non-empty list: only listed and enabled emails.** An email not in the list is refused at 发送验证码 with 该邮箱未获授权，请联系管理员; the check runs before SMTP config and before any code is issued, so no mail is sent. A listed email whose entry is paused is refused with 该邮箱的授权已停用，请联系管理员. The same check runs again in `verifyLogin`, so changing the list after a code was sent still takes effect.
- **Disabled accounts** (`users.status = disabled`) are refused at both code request and login with 该邮箱已被禁用，请联系管理员, independently of the list.
- **本机使用（免登录） is unaffected** by the allowlist: the owner's local no-login entry never checks `allowed_users`.

## Sending mail

The app ships a small SMTP client: implicit TLS (the seeded QQ Mail default is `smtp.qq.com`, port 465, SSL on), STARTTLS support, `AUTH LOGIN` and a 20 s timeout. The administrator fills 管理 › 系统配置 with the sender address (`smtp.user`), the mail provider's authorization code (`smtp.pass`, not the login password) and `smtp.from`. The authorization code is stored in the local `config` table in plain text; the renderer only ever sees a fixed-width mask. Docs and examples use placeholders; real addresses and codes never belong in the repository.

## Backing up and migrating

All account state is the `account/` folder (database plus guide images). Back it up by copying that folder while the app is closed, so the SQLite file is not copied mid-write. There is no built-in export. If accounts ever move to a central store shared by several machines, the path is to export the `users` and `config` rows and import them there; see [ADR-0025](/docs/decisions/0025-local-account-system.md).

## Known limits

- Accounts and projects stay on one machine: the administrator sees only the people who signed in on this install, and nothing is shared across machines.
- There is no password login and no sign-up flow: everyone needs the administrator's mail configuration to receive a code.
- Codes live in memory, so a code is lost when the app restarts.
- The authorization code sits in the local database file in plain text; protect the data root accordingly.
- There is no 发送测试邮件 button in 管理 › 系统配置; verify the SMTP setup by sending a real login code.
