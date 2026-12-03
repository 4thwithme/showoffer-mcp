# ShowOffer

Your GitHub pull requests, reviews and time to merge as numbers and a report you can share: for a self-review, a promotion case, 1:1 prep, a CV or a post. ShowOffer reads your own GitHub activity, read-only, and draws the report that [showoffer.tech](https://showoffer.tech) draws, as PNG pages and a PDF.

Ask Claude, for example: _"Get my GitHub numbers for my self-review, last 12 months."_

## What is inside

- **MCP server `showoffer`**: the npm package [`showoffer`](https://www.npmjs.com/package/showoffer), pinned to one version and started with `npx`. Tools: `scan_github`, `render_report`, `list_widgets`, `explain_metric`, `report_link`. Every tool is read-only.
- **Skill `github-review-stats`**: picks the period, format and preset for your goal, quotes numbers only from the tool results and ends each answer with one line linking to the report generator on showoffer.tech.

## GitHub token

The server uses the first token it finds:

1. A token saved with `npx showoffer login` (your OS keychain).
2. The **GitHub token** setting of this plugin (stored as a secret by Claude Code).
3. `gh auth token`, if the GitHub CLI is signed in.

A classic personal access token needs the scopes `repo`, `read:org` and `read:user`. The server never writes to GitHub.

## What it runs, sends and fetches

- **Runs**: `npx -y showoffer@<version>` on your computer (Node.js 22+). To draw the report it starts your local Chrome, Edge, Brave or Chromium headless, over a private pipe; without one it draws a simpler image.
- **Fetches**: the package from registry.npmjs.org (by `npx`, on first start), and your avatar image from avatars.githubusercontent.com for the report (no token).
- **Sends**: read-only GraphQL requests to api.github.com with your token: your profile, pull requests, reviews, issues, commit counts and the contribution calendar. Never file contents or code.
- **Writes**: PNG and PDF report files to a folder on your computer (the temp folder, or `SHOWOFFER_OUT`).
- Nothing is sent to ShowOffer or any other service.

## Privacy

No token, GitHub data, report or usage data reaches ShowOffer. Full policy: [showoffer.tech/privacy](https://showoffer.tech/privacy).

## Links

- Source and setup for other clients: [github.com/4thwithme/showoffer-mcp](https://github.com/4thwithme/showoffer-mcp)
- Report generator: [showoffer.tech/report-generator](https://showoffer.tech/report-generator)
- Contact: feedback@showoffer.tech

License: MIT.
