# Research deployment

Adapted from [tomboy40/ai-daily-news](https://github.com/tomboy40/ai-daily-news),
whose upstream README declares MIT. The deployment retains the Astro site and
Markdown archive. See the upstream repository for the original author attribution.

GitHub Pages uses GitHub Actions, from the `feat/ai-daily-news` default branch.
The workflow runs daily at 15:17 Beijing time and supports manual dispatch.
It keeps successfully generated Markdown reports in the branch.

The report uses public RSS feeds. With `TAVILY_API_KEY` it makes one search
if fewer than eight new items match. With `LLM_API_KEY`,
`LLM_BASE_URL=https://www.micuapi.ai/v1` and
`LLM_MODEL=deepseek-v4.1-flash` it makes one digest request. The digest
is optional. Recent report links are excluded from new reports.
