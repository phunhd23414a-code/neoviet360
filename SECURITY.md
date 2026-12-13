# Security Policy — NeoViet 360

## Secrets never live in this repository
- Runtime secrets (`DATABASE_URL`, `JWT_SECRET`, `PAYMENTS_ENCRYPTION_KEY`, OAuth client secrets, `GEMINI_API_KEY`) are set only in
  **Vercel → Project → Settings → Environment Variables** (production) and in a local, gitignored
  `neoviet360-backend/.env` (development). Copy `neoviet360-backend/.env.example` and fill in your own values.
- `.gitignore` excludes `.env` and `.env.*` everywhere (only `.env.example` is tracked, with placeholders).

## Automated gates
- **CI:** the `secret-scan` job in `.github/workflows/ci.yml` runs `scripts/secret_scan.py` on every push and
  pull request. It fails on API keys / tokens, database URLs with an embedded password, long literals assigned
  to `*_SECRET` / `*_PASSWORD` variables, and tracked `.env` / key files. Findings are masked in the log.
- **Pre-commit (local):** enable once per clone with `git config core.hooksPath .githooks`. The hook runs
  `python scripts/secret_scan.py --staged` and blocks the commit before a secret ever reaches Git.

## Incident log
- **2026-12-06** — `neoviet360-backend/.env` (committed in the initial commit) was removed from the **entire**
  Git history with `git filter-repo`, and the scanner + CI gate above were added. The exposed database password
  and `JWT_SECRET` are treated as compromised and must be rotated (Supabase database password reset + new
  `JWT_SECRET` in Vercel). Rewriting history does not un-leak a value that was public.

## Reporting a vulnerability
Please open a private security advisory on GitHub (Security → Advisories → Report a vulnerability) instead of a
public issue.

## Card data and PCI DSS scope
No full PAN is stored: cards retain only last4, brand, and a random opaque token.
All card responses are masked. The card metadata migration removes historical PAN
values while preserving card IDs and financial fields. The current API receives a
PAN transiently, so this change alone does not establish PCI DSS compliance or
remove the application from scope. Use provider-hosted tokenization before enabling
real card payments, and never log card request bodies or retain PAN in telemetry.
