import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { redirectConsoleToStderr } from '../bootstrap.js'
import {
  getEnabledTools,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  PROMPT_DEFINITIONS,
  RESOURCE_DEFINITIONS,
  serializeBoundedResult,
  SERVER_INSTRUCTIONS,
  SierraWorkspace,
} from '../core/registry.js'

export function createMcpServer(overrideSierraDir?: string | null): { server: Server; workspace: SierraWorkspace } {
  const workspace = new SierraWorkspace(overrideSierraDir)
  const enabledTools = getEnabledTools(workspace.config)
  const enabledToolNames = new Set(enabledTools.map((t) => t.name))

  const server = new Server(
    {
      name: PACKAGE_NAME,
      version: PACKAGE_VERSION,
    },
    {
      instructions: SERVER_INSTRUCTIONS,
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
    }
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: enabledTools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: t.annotations,
      })),
    }
  })

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const toolName = req.params.name
    if (!enabledToolNames.has(toolName)) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Tool "${toolName}" is not enabled or does not exist. Enabled tools: ${Array.from(enabledToolNames).join(', ')}`,
          },
        ],
      }
    }

    try {
      const args = (req.params.arguments ?? {}) as Record<string, unknown>
      const result = await workspace.executeTool(toolName, args)
      return {
        content: [
          {
            type: 'text',
            text: serializeBoundedResult(result),
          },
        ],
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Error running ${toolName}: ${msg}`,
          },
        ],
      }
    }
  })

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    return {
      resources: RESOURCE_DEFINITIONS.map((r) => ({
        uri: r.uri,
        name: r.name,
        description: r.description,
        mimeType: r.mimeType,
      })),
    }
  })

  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    const res = await workspace.readResource(req.params.uri)
    return {
      contents: [
        {
          uri: res.uri,
          mimeType: res.mimeType,
          text: res.text,
        },
      ],
    }
  })

  server.setRequestHandler(ListPromptsRequestSchema, async () => {
    return {
      prompts: PROMPT_DEFINITIONS.map((p) => ({
        name: p.name,
        description: p.description,
        arguments: p.arguments,
      })),
    }
  })

  server.setRequestHandler(GetPromptRequestSchema, async (req) => {
    const messages = workspace.getPromptMessages(req.params.name, req.params.arguments ?? {})
    return {
      description: PROMPT_DEFINITIONS.find((p) => p.name === req.params.name)?.description,
      messages,
    }
  })

  return { server, workspace }
}

export async function runStdioServer(overrideSierraDir?: string | null): Promise<void> {
  redirectConsoleToStderr()
  const { server } = createMcpServer(overrideSierraDir)
  const transport = new StdioServerTransport()
  await server.connect(transport)
}
