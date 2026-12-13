# Security

- Never commit a real ServerChan Max SendKey (or any API key) to this
  repository. Keys are read from `SERVERCHAN_SENDKEY`, plugin config, or a
  key file (`chmod 600` recommended) at runtime only.
- Notifications and logs redact SendKey / API-key-shaped strings, but
  notification bodies still contain conversation titles, model names,
  project paths, reply excerpts, and question/approval summaries by
  default. Disable `includeContext` / `includeReplyExcerpt` if that is
  not acceptable for your deployment.
- If a SendKey leaks, disable or delete it in the ServerChan Max console
  immediately and issue a new one.
- Report vulnerabilities via GitHub issues on this repository; do not
  include real keys or private conversation content in reports.
