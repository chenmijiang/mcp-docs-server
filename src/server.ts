import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { completable } from "@modelcontextprotocol/sdk/server/completable.js";
import { z } from "zod";
import { listMarkdown, readMarkdown, searchDocs } from "./docs.js";

/**
 * 构造并配置一个「笔记检索」MCP Server，但**不**接传输层。
 *
 * 把「构造 Server」与「接上 stdio / HTTP 启动」分开，是刻意的副作用隔离：
 * - 入口文件（index.ts / http.ts）负责唯一的副作用——连接传输、监听；
 * - 这个工厂是可重复调用的纯构造，单测里可以反复 new 出来挂内存传输。
 */
export function createServer(docsDir: string): McpServer {
  // 声明 logging 能力，sendLoggingMessage 才能把结构化日志推给宿主分级展示
  const server = new McpServer(
    { name: "docs-search", version: "2.0.0" },
    { capabilities: { logging: {} } },
  );

  // ---- Tool: search_docs（结构化输出 + 只读注解 + 协议日志 + 可取消）----
  server.registerTool(
    "search_docs",
    {
      title: "搜索笔记",
      description:
        "在文档目录下按关键词搜索 Markdown 笔记，返回命中文件与上下文摘要",
      // inputSchema 用 zod 原始 shape（SDK v1 的形态；v2 改为 z.object(...)，见文档）
      inputSchema: {
        keyword: z.string().min(1).describe("要搜索的关键词"),
      },
      // outputSchema 让宿主拿到机器可读的命中列表，而不是只能解析文本
      outputSchema: {
        hits: z
          .array(
            z.object({
              file: z.string().describe("命中的文件名"),
              snippet: z.string().describe("命中位置上下文摘要"),
            }),
          )
          .describe("所有命中项"),
      },
      // 只读、无副作用、无外部世界访问——如实告诉宿主，便于它免确认放行
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async ({ keyword }, extra) => {
      // 协议级日志：比 console.error 更正规，宿主可按 level 过滤展示
      await server.sendLoggingMessage({
        level: "debug",
        data: `search_docs: keyword=${keyword}`,
      });

      // 尊重取消信号：宿主撤单时尽早退出，不白跑 IO
      if (extra.signal.aborted) {
        throw new Error("请求已被取消");
      }

      const hits = await searchDocs(docsDir, keyword);
      const text = hits.length
        ? hits.map((h) => `【${h.file}】…${h.snippet}…`).join("\n")
        : `未找到包含「${keyword}」的笔记`;

      // 有 outputSchema 时必须返回 structuredContent；同时保留 content 文本兼容旧客户端
      return {
        content: [{ type: "text", text }],
        structuredContent: { hits },
      };
    },
  );

  // ---- Tool: read_doc（显式 try/catch → isError，给模型可自纠的错误）----
  server.registerTool(
    "read_doc",
    {
      title: "读取笔记",
      description: "读取指定 Markdown 笔记的完整内容",
      inputSchema: {
        filename: z.string().describe("文件名，例如 git-rebase-guide.md"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ filename }) => {
      try {
        const text = await readMarkdown(docsDir, filename);
        return { content: [{ type: "text", text }] };
      } catch (err) {
        // 工具级错误：返回 isError:true，模型能看到原因并自纠（换个文件名重试），
        // 而不是把原始异常 throw 成它无法处理的协议错误。消息保持对模型友好。
        const reason = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `读取失败：${reason}` }],
          isError: true,
        };
      }
    },
  );

  // ---- Tool: smart_search（sampling：Server 反过来借宿主的 LLM 做相关性排序）----
  server.registerTool(
    "smart_search",
    {
      title: "智能检索",
      description:
        "先按关键词召回候选笔记，再借宿主的 LLM 判断哪几篇最相关并给出理由",
      inputSchema: {
        keyword: z.string().min(1).describe("要搜索的关键词"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ keyword }) => {
      const hits = await searchDocs(docsDir, keyword);
      if (!hits.length) {
        return { content: [{ type: "text", text: `未召回任何候选` }] };
      }

      const candidates = hits.map((h) => `- ${h.file}：${h.snippet}`).join("\n");
      try {
        // createMessage 把「生成」请求反向发给宿主：Server 不自带模型，临时借一个。
        // 依赖客户端声明 sampling 能力；不支持时会抛错，下面兜底。
        const result = await server.server.createMessage({
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `用户在找「${keyword}」。下列候选笔记中，挑出最相关的 1-3 篇并说明理由：\n${candidates}`,
              },
            },
          ],
          maxTokens: 500,
        });
        const answer =
          result.content.type === "text"
            ? result.content.text
            : "(宿主返回了非文本内容)";
        return { content: [{ type: "text", text: answer }] };
      } catch (err) {
        // 宿主不支持 sampling 时优雅降级为普通召回结果
        const reason = err instanceof Error ? err.message : String(err);
        return {
          content: [
            {
              type: "text",
              text: `宿主不支持 sampling（${reason}），回退到原始召回：\n${candidates}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  // ---- Resource: docs://list（静态只读资源，暴露笔记清单）----
  server.registerResource(
    "docs-list",
    "docs://list",
    {
      title: "笔记清单",
      description: "当前文档目录下所有 Markdown 笔记的文件名列表",
      mimeType: "text/plain",
    },
    async (uri) => {
      const files = await listMarkdown(docsDir);
      return { contents: [{ uri: uri.href, text: files.join("\n") }] };
    },
  );

  // ---- Resource: docs://{filename}（模板资源 + 文件名自动补全）----
  server.registerResource(
    "doc-content",
    new ResourceTemplate("docs://{filename}", {
      list: undefined, // 不提供枚举所有实例的能力
      // completion：用户输入到一半时，基于真实文件名给候选
      complete: {
        filename: async (value) => {
          const files = await listMarkdown(docsDir);
          return files.filter((f) => f.startsWith(value));
        },
      },
    }),
    {
      title: "笔记内容",
      description: "按文件名读取单篇笔记，作为只读资源暴露",
      mimeType: "text/markdown",
    },
    async (uri, { filename }) => {
      const text = await readMarkdown(docsDir, String(filename));
      return { contents: [{ uri: uri.href, text }] };
    },
  );

  // ---- Prompt: summarize-doc（参数同样支持 completion）----
  server.registerPrompt(
    "summarize-doc",
    {
      title: "总结笔记",
      description: "生成一段提示词，让模型用三句话总结指定笔记的要点",
      argsSchema: {
        // completable 包裹后，宿主能为该参数请求候选文件名
        filename: completable(z.string(), async (value) => {
          const files = await listMarkdown(docsDir);
          return files.filter((f) => f.startsWith(value));
        }).describe("要总结的文件名"),
      },
    },
    async ({ filename }) => {
      const text = await readMarkdown(docsDir, filename);
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `请用三句话总结下面这篇笔记的核心要点：\n\n${text}`,
            },
          },
        ],
      };
    },
  );

  return server;
}
