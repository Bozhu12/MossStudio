---
status: proposed
date: 2026-12-31
---

# ADR-0025: The account system is a local SQLite database with email-code login and one project per person

## Context and problem statement

The account system, built alongside the 出片 release work, was originally going to store accounts in a Feishu multi-dimensional table (Base). On 2026-12-31 the owner decided a Feishu Base as the account database was unnecessary and asked for a lightweight local database instead, so the design changed while the feature was still being built. What should back accounts and logins when there is no central service, end users must never touch Feishu, and every person gets exactly one project?

## Decision drivers

- No always-on backend: this is a desktop app with a local data root, and a central account store would need hosting (a VPS, a cloud function or a home server) that nobody maintains today.
- End users only type an email and receive a verification code; Feishu single sign-on is out, and the UI never mentions Feishu.
- The database must work offline and add no native build step: Node 22 ships `node:sqlite`.
- The machine's owner must be able to enter without configuring email first.
- The SMTP authorization code is a secret and must stay local; the admin editor only sees a mask.
- The data is small: one user row per person, a key-value config table, a few guide records.

## Considered options

1. Feishu multi-dimensional table (Base) as the account database.
2. A self-hosted central service with its own database that every install talks to.
3. A local SQLite database (`node:sqlite`) under `<data root>/account/`, with verification codes mailed over the admin's SMTP settings and one project per account.

## Decision outcome

Chosen option: 3. Option 1 makes every login depend on a cloud table, its credentials and the network, for data this app already keeps on the machine; option 2 is the real multi-machine answer, but it means hosting, uptime and security work for a feature that today serves one machine, and it can still be built later on top of the same rows.

What holds:

- **Database and paths.** Accounts live in `<data root>/account/account.db`, a single file opened through Node's built-in `node:sqlite` (`DatabaseSync`) and created on first use (`apps/desktop/src/main/services/account/db.ts`). Tables: `account_meta` (owner flag, login session keys), `users` (email, status `pending`/`active`/`disabled`, project id, machine code, activation and login times), `config` (key-value system config) and `guide` (guide records and their image metadata). Guide images sit in `<data root>/account/guide/`; nothing is synced to the repository or installer.
- **Email-code login.** `Login.tsx` has two stages: type an email, press 发送验证码, then type the code and press 登录. Main (`AccountService.startLogin` and `verifyLogin`) mails a single-use numeric code (6 digits, valid 10 minutes by default; `code.length` 4–8 and `code.ttlMinutes` 1–120 in config) through the SMTP settings in `config`, then activates the user, records this machine's code and opens the project. Codes live in main-process memory with a limited number of wrong guesses and a resend cooldown.
- **One person one project.** On verification, `ensureUserProject` derives the project id from the email (`user-<local part>-<hash>`) and creates the folder under `<data root>/projects/<id>`; the same email always maps to the same id, and re-login reuses it.
- **Owner local mode.** Every fresh database seeds `account_meta.owner = 1`, so the person who runs this install is the administrator. The login page offers the owner 本机使用（免登录） (`account:use-local`), which enters the app under the fixed `owner-local` project without any mail configuration.
- **Admin page without login.** An unauthenticated owner can open `/admin` from the login screen (`App.tsx`); administrator rights come from the local no-login session, the unauthenticated owner-machine entry, or a signed-in email listed in `admin.emails`. A signed-in ordinary email on the owner machine is not an administrator (the owner flag only controls the local no-login entry). The page shows users and their usage (image count and bytes, never image content), the masked system config and the guide records with image upload.
- **Sending mail.** The app ships its own small SMTP client (implicit TLS on port 465, STARTTLS support, `AUTH LOGIN`, 20 s timeout). The config seeds QQ Mail defaults (`smtp.qq.com`, port 465, SSL on) with placeholder values; the administrator fills `smtp.user` (sender address), `smtp.pass` (SMTP authorization code) and `smtp.from` in 管理 › 系统配置. The authorization code is stored in the local `config` table and is masked (`maskSecret`) everywhere the renderer can see it. When the sender is not configured, pressing 发送验证码 answers a Chinese message naming what to fill in under 管理 › 系统配置 instead of failing.
- **Feishu is out of the loop.** No code reads or writes a Feishu Base and the app carries no Feishu dependency; the Base remains available for other uses but is not part of the account system.

### Planned

- Multi-machine accounts are not built. If accounts ever need to be shared across machines, replace the local database with a central store (a Feishu Base or a small self-hosted service). The migration path is to export the `users` and `config` rows from this machine and import them into the central store; no import or export tooling exists yet.

### Consequences

- Good: accounts work with no network service beyond the mail server, nothing new to host, and no Feishu credentials in the app.
- Good: the owner's first run is unblocked (免登录) and the login page reports exactly what mail configuration is missing.
- Good: the whole account state is one folder (`account.db` plus `guide/`), easy to back up by copying it while the app is closed.
- Bad: accounts and projects are per machine. The administrator sees only the people who signed in on this install, and nothing is shared with other machines.
- Bad: the SMTP authorization code sits in the local `config` table in plain text (masked only in the UI), so anyone with read access to the data root can read it.
- Bad: verification codes live in main-process memory, so they do not survive an app restart.

## More information

- Related: [ADR-0019](0019-shoot-page-and-flat-batches.md) (the release feature the account system gates).
- Reference: [reference/account.md](../reference/account.md) describes the system as built.
- Code: `apps/desktop/src/main/services/account/`, `apps/desktop/src/shared/account.ts`, `apps/desktop/src/main/ipc.ts`, `apps/desktop/src/renderer/src/pages/Login.tsx`, `apps/desktop/src/renderer/src/pages/Admin.tsx`, `apps/desktop/src/renderer/src/App.tsx`.

## Boundaries and clarifications (2026-12-31 review)

- **Administrator permission boundary.** `assertAdmin` allows a request when the local no-login session (`account_meta` key `session.local = 1`) is active, when the owner machine has no signed-in email and opens `/admin` from the login screen (本机管理设置), or when the signed-in email is listed in `admin.emails` on the current machine. A signed-in ordinary email on the owner machine is not an administrator. The owner flag seeds the local entry and admin-without-login page; it does not grant admin rights to email sessions.
- **`configError` display boundary.** The login page shows the detailed missing SMTP keys and a 去配置 button (opens 管理 › 系统配置) only to an administrator (`auth.isAdmin`). Other users see 登录暂不可用，请联系管理员, never the administrator-only keys or a link they cannot open.
- **Disabling or enabling users was out of scope for the first slice.** The original slice had no admin IPC or UI to change a user's status. A later slice added `admin:user-status` (with a guard against disabling the signed-in account) and the admin users tab's 停用/启用 action; `account:status`, code request and code login all reject a `disabled` account.
- **Allowed-email list (later slice).** A `allowed_users` table (schema version 2, migrated in place from version 1) stores the administrator-maintained email allowlist: an empty list keeps login unrestricted; a non-empty list lets only listed, enabled emails request a code or sign in, refusing others at 发送验证码 with 该邮箱未获授权. 本机使用（免登录） is unaffected. The LAN web page exposes the allowlist, user status and code-request check through the backend's `/api/admin/*` and `/api/account/*` routes; see [reference/account.md](../reference/account.md).
- **Default guide content and seed image.** On first database creation (when the `guide` table is empty) the database inserts `GUIDE_SEED` (`guide-default`, title 登录与首次出片引导). If `MOSSSTUDIO_GUIDE_SEED_IMAGE` points to a readable image, it is copied into `<data root>/account/guide/` and recorded with the seed; otherwise the record starts without an image. Guide images live under `<data root>/account/guide/`. The login page shows the latest enabled guide record read-only (title, image and description) through `account:guide`; admin editing stays in 管理 › 引导内容.
- **Session, machine binding and logout.** The session lives in `account_meta` keys `session.email`, `session.machineCode`, `session.projectId` and `session.local`. Startup (`account:status`) validates the email against the users table and the stored machine code against the current machine; an inactive, disabled or wrong-machine session is cleared and returns to the login page. `account:logout` clears all session keys and returns to the login page; the UI exposes 退出登录 in 设置 › 账号 and a 账号 entry in the Rail that shows the email or 本机使用（免登录）.
- **SMTP test mail is not adopted in this slice.** There is no `adminSmtpTest` IPC or 发送测试邮件 button; the administrator verifies mail by the real login-code send, which already returns a readable Chinese error (`E_SMTP`). This can be added later without changing the stored config.
