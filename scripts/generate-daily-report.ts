import "dotenv/config";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import OpenAI from "openai";
import Parser from "rss-parser";
import { fetchCategoryNews, type TavilyArticle } from "../src/services/tavily.service.js";
import { generateDailyGlance, type SummaryLlmConfig } from "../src/services/summary.service.js";

interface Interests {
  llm: SummaryLlmConfig;
  categories: string[];
  keywords: Record<string, string>;
  feeds: string[];
  maxResultsPerCategory: number;
  tavilyQuery: string;
}

const config: Interests = JSON.parse(readFileSync(new URL("../interests.json", import.meta.url), "utf8"));
const archive = new URL("../src/content/blog/", import.meta.url);
const today = new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Shanghai", dateStyle: "short"}).format(new Date());
const target = new URL(today + "-daily-report.md", archive);

function text(source: string): string {
  return source.replace(/[\r\n]+/g, " ").replace(/[&<>]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]!))
    .replace(/[\\`*_[\]#|~]/g, "\\$&").trim();
}

function safeLink(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    url.hash = "";
    for (const name of [...url.searchParams.keys()]) {
      if (name.startsWith("utm_")) url.searchParams.delete(name);
    }
    return url.href.replace(/[()<>]/g, c => "%" + c.charCodeAt(0).toString(16));
  } catch {
    return;
  }
}

async function fetchRss(url: string): Promise<TavilyArticle[]> {
  try {
    const response = await fetch(url, {signal: AbortSignal.timeout(15_000)});
    if (!response.ok) throw new Error("RSS HTTP error");
    const feed = await new Parser().parseString(await response.text());
    return feed.items.flatMap(item => item.title && item.link ? [{
      title: item.title,
      url: item.link,
      content: item.contentSnippet?.slice(0, 280) ?? "",
      publishedDate: item.isoDate ?? "",
      score: 1,
    }] : []);
  } catch {
    console.warn("RSS unavailable:", new URL(url).hostname);
    return [];
  }
}

async function main() {
  if (existsSync(target)) {
    console.log("Report already exists for", today);
    return;
  }
  const pastReports = readdirSync(archive).filter(name => /^\d{4}-\d{2}-\d{2}-daily-report\.md$/.test(name)).sort().slice(-7);
  const seenLinks = new Set<string>();
  for (const name of pastReports) {
    const content = readFileSync(new URL(name, archive), "utf8");
    for (const [, url] of content.matchAll(/\]\(<(https?:[^>]+)>\)/g)) seenLinks.add(url);
  }
  const seenTitles = new Set<string>();
  const categorized: Record<string, TavilyArticle[]> = Object.fromEntries(config.categories.map(name => [name, []]));
  const patterns = config.categories.map(name => new RegExp(config.keywords[name], "i"));
  function collect(articles: TavilyArticle[]) {
    for (const article of articles) {
      const url = safeLink(article.url);
      const title = article.title.trim().replace(/\s+-\s+[^-]+$/, "").toLowerCase();
      const published = Date.parse(article.publishedDate);
      if (!url || !title || seenTitles.has(title) || seenLinks.has(url) ||
          !Number.isFinite(published) || Date.now() - published > 7 * 86400_000) continue;
      const match = config.categories.find((name, i) =>
        categorized[name].length < config.maxResultsPerCategory && patterns[i].test(article.title));
      if (!match) continue;
      categorized[match].push({...article, url});
      seenLinks.add(url);
      seenTitles.add(title);
    }
  }

  const articles = (await Promise.all(config.feeds.map(fetchRss))).flat();
  collect(articles.sort((a, b) => Date.parse(b.publishedDate) - Date.parse(a.publishedDate)));
  const count = () => Object.values(categorized).reduce((n, group) => n + group.length, 0);
  if (count() < 8 && process.env.TAVILY_API_KEY) {
    try {
      collect(await fetchCategoryNews(config.tavilyQuery, 6));
    } catch {
      console.warn("Tavily unavailable");
    }
  }
  if (count() === 0) {
    console.log("No qualifying new articles today");
    return;
  }

  const active = Object.entries(categorized).filter(([, group]) => group.length);
  let summary = "";
  const {LLM_API_KEY: key, LLM_BASE_URL: baseURL} = process.env;
  if (key && baseURL === "https://www.micuapi.ai/v1") {
    try {
      const notes = Object.fromEntries(active.map(([topic, group]) =>
        [topic, group.map(article => article.title + (article.content ? " — " + article.content : ""))]));
      const client = new OpenAI({apiKey: key, baseURL, timeout: 45_000, maxRetries: 0});
      summary = await generateDailyGlance(client, config.llm, notes);
    } catch {
      console.warn("Model summary unavailable");
    }
  }
  const sections = active.map(([topic, group]) =>
    "### " + topic + "\n\n" + group.map(a =>
      "- [" + text(a.title) + "](<" + a.url + ">) · " +
      new Date(a.publishedDate).toISOString().slice(0, 10)).join("\n")).join("\n\n");

  const report = (summary ? "## AI 摘要\n\n" + text(summary) + "\n\n" : "") + sections;
  const frontmatter = [
    "---", "title: 科研日报 " + today, "description: AI 与公共政策研究动态",
    "pubDate: " + JSON.stringify(new Date().toISOString()),
    "tags: " + JSON.stringify(active.map(([name]) => name)), "---", "",
  ].join("\n");
  mkdirSync(archive, {recursive: true});
  writeFileSync(fileURLToPath(target), frontmatter + "\n" + report + "\n");
  console.log("Archived", count(), "source links for", today);
}

main().catch(() => {
  console.error("Report generation failed");
  process.exitCode = 1;
});
